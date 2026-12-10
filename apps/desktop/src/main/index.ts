import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  safeStorage,
  session,
  shell,
  systemPreferences,
} from "electron";
import type {
  ApproveMemoryRevisionEdits,
  CreateAgentInput,
  CreateMemoryInput,
  CreateTeamInput,
  EngineStreamEvent,
  MemoryListOptions,
  MemoryStatus,
  MessageAttachment,
  NexoNotificationEvent,
  UpdateAgentInput,
  UpdateMemoryInput,
  UpdateTeamInput,
  UpsertNotificationChannelInput,
  UpsertSkillInput,
  VoiceConfig,
  VoiceModelSource,
  VoiceTranscribeInput,
} from "@nexo/shared";
import { CcSwitchProviderReader } from "@nexo/provider-ccswitch";
import {
  deleteNexoSkill,
  findRuntimeSessionLogFile,
  inspectLocalFiles,
  parseRuntimeSessionLog,
  saveClipboardAttachment,
  upsertNexoSkill,
} from "@nexo/runtime-core";
import { NexoDatabase } from "@nexo/storage-sqlite";
import { GitWorktreeManager } from "@nexo/workspace-git";
import { AgentManager } from "../engine/agent-manager.js";
import { NotificationDispatcher } from "./notifications.js";
import { SecretStore } from "./secrets.js";
import { SenseVoiceService } from "./voice.js";
import {
  WindowManager,
  type CreateManagedWindowOptions,
  type ManagedWindow,
} from "./window-manager.js";

const DATA_DIR = process.env.NEXO_DATA_DIR || path.join(os.homedir(), ".nexo");
const DB_PATH = path.join(DATA_DIR, "nexo.db");
const SECRETS_PATH = path.join(DATA_DIR, "secrets.enc.json");
const WORKSPACES_DIR = path.join(DATA_DIR, "workspaces");

let windowManager: WindowManager;
let db: NexoDatabase;
let secrets: SecretStore;
let ccSwitch: CcSwitchProviderReader;
let gitManager: GitWorktreeManager;
let agentManager: AgentManager;
let notifier: NotificationDispatcher;
let voiceService: SenseVoiceService;

function resolveAppIconPath(): string | undefined {
  const candidates = [
    path.join(app.getAppPath(), "resources/icon.png"),
    path.join(__dirname, "../../resources/icon.png"),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function getWindowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? "#0d0d0d" : "#ffffff";
}

function createBrowserWindow(opts: CreateManagedWindowOptions): ManagedWindow {
  const iconPath = resolveAppIconPath();
  const isDetached = opts.mode === "detached";

  // Cascade detached windows slightly relative to the currently focused window so they visibly pop out
  let position: { x: number; y: number } | undefined;
  if (isDetached) {
    const anchor = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (anchor && !anchor.isDestroyed() && !anchor.isMaximized() && !anchor.isFullScreen()) {
      const [ax, ay] = anchor.getPosition();
      if (ax !== undefined && ay !== undefined) {
        position = { x: ax + 40, y: ay + 36 };
      }
    }
  }

  const win = new BrowserWindow({
    width: isDetached ? 1120 : 1360,
    height: isDetached ? 820 : 880,
    minWidth: isDetached ? 760 : 960,
    minHeight: isDetached ? 580 : 640,
    ...(position ? position : {}),
    title: opts.title,
    backgroundColor: getWindowBackgroundColor(),
    ...(iconPath ? { icon: iconPath } : {}),
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 16, y: 20 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const openIfExternalUrl = (rawUrl: string): boolean => {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
        void shell.openExternal(rawUrl);
        return true;
      }
    } catch {
      // Ignore malformed URLs
    }
    return false;
  };

  win.webContents.setWindowOpenHandler(({ url }) => {
    openIfExternalUrl(url);
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    const currentUrl = win.webContents.getURL();
    try {
      const target = new URL(url);
      const current = currentUrl ? new URL(currentUrl) : null;
      if (current && (current.protocol === "http:" || current.protocol === "https:") && target.origin === current.origin) {
        return;
      }
    } catch {
      return;
    }
    if (openIfExternalUrl(url)) {
      event.preventDefault();
    }
  });

  const params = new URLSearchParams();
  if (isDetached) {
    params.set("mode", "detached");
  }
  if (opts.teamId) {
    params.set("teamId", opts.teamId);
  }
  const search = params.toString();

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}${search ? `?${search}` : ""}`);
  } else {
    void win.loadFile(path.join(__dirname, "../renderer/index.html"), {
      search: search || undefined,
    });
  }

  return {
    isDestroyed: () => win.isDestroyed(),
    isMinimized: () => win.isMinimized(),
    restore: () => win.restore(),
    show: () => win.show(),
    focus: () => win.focus(),
    close: () => win.close(),
    setTitle: (title) => {
      if (!win.isDestroyed()) win.setTitle(title);
    },
    setBackgroundColor: (color) => {
      if (!win.isDestroyed()) win.setBackgroundColor(color);
    },
    send: (channel, payload) => {
      if (win.isDestroyed()) return;
      if (win.webContents.isLoading()) {
        win.webContents.once("did-finish-load", () => {
          if (!win.isDestroyed()) {
            win.webContents.send(channel, payload);
          }
        });
      } else {
        win.webContents.send(channel, payload);
      }
    },
    onClosed: (cb) => {
      win.on("closed", cb);
    },
  };
}

function broadcastEvent(event: EngineStreamEvent): void {
  windowManager?.broadcast("nexo:stream-event", event);
}

function registerIpcHandlers(): void {
  ipcMain.handle("nexo:os:pickRepoFolder", async () => {
    const res = await dialog.showOpenDialog({
      properties: ["openDirectory", "createDirectory"],
      title: "选择项目 Git 仓库目录",
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const repoPath = res.filePaths[0]!;
    const inspected = await gitManager.inspectRepository(repoPath);
    return { path: repoPath, ...inspected };
  });

  ipcMain.handle("nexo:os:pickFiles", async () => {
    const res = await dialog.showOpenDialog({
      properties: ["openFile", "multiSelections"],
      title: "选择要发送的文件",
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    return inspectLocalFiles(res.filePaths);
  });

  ipcMain.handle("nexo:os:inspectFiles", (_e, filePaths: string[]) => inspectLocalFiles(filePaths));

  ipcMain.handle(
    "nexo:os:saveClipboardAttachment",
    (_e, input: { name: string; mimeType: string; base64: string }) =>
      saveClipboardAttachment(DATA_DIR, input)
  );

  ipcMain.handle(
    "nexo:os:openExternal",
    async (_e, target: "vscode" | "cursor" | "terminal" | "finder", targetPath: string) => {
      if (target === "finder") {
        shell.showItemInFolder(targetPath);
        return;
      }
      if (target === "vscode") {
        execFile("code", [targetPath], () => undefined);
        return;
      }
      if (target === "cursor") {
        execFile("cursor", [targetPath], () => undefined);
        return;
      }
      if (target === "terminal" && process.platform === "darwin") {
        execFile("open", ["-a", "Terminal", targetPath], () => undefined);
      }
    }
  );

  ipcMain.handle("nexo:settings:getStatus", () => ({
    hasOpenAiKey: Boolean(secrets.getApiKey("openai")),
    hasAnthropicKey: Boolean(secrets.getApiKey("anthropic")),
    ccSwitchAvailable: ccSwitch.isAvailable(),
    runtimeMode: agentManager.getRuntimeMode(),
    dataDir: DATA_DIR,
  }));

  ipcMain.handle("nexo:providers:getCcSwitchStatus", () => ccSwitch.getStatus());

  ipcMain.handle("nexo:skills:list", (_e, teamId?: string) => agentManager.listSkills(teamId));
  ipcMain.handle("nexo:skills:upsert", (_e, input: UpsertSkillInput) => upsertNexoSkill(DATA_DIR, input));
  ipcMain.handle("nexo:skills:delete", (_e, skillId: string) => deleteNexoSkill(DATA_DIR, skillId));
  ipcMain.handle("nexo:commands:list", (_e, teamId?: string) => agentManager.listSlashCommands(teamId));

  ipcMain.handle("nexo:settings:saveApiKey", (_e, provider: "openai" | "anthropic", apiKey: string) => {
    secrets.setSecret(`api_key:${provider}`, apiKey.trim());
  });

  ipcMain.handle("nexo:settings:setRuntimeMode", (_e, mode: "live" | "demo") => {
    agentManager.setRuntimeMode(mode);
  });

  ipcMain.handle("nexo:team:list", () => db.listTeams());
  ipcMain.handle("nexo:team:create", async (_e, input: CreateTeamInput) => {
    const snap = await agentManager.createTeam(input);
    broadcastEvent({ type: "teams.changed", teams: db.listTeams() });
    return snap;
  });
  ipcMain.handle("nexo:team:update", (_e, teamId: string, patch: UpdateTeamInput) => {
    const updated = agentManager.updateTeam(teamId, patch);
    windowManager.updateTeamWindowTitle(teamId, updated.name);
    return updated;
  });
  ipcMain.handle("nexo:team:delete", (_e, teamId: string) => {
    windowManager.closeTeamWindow(teamId);
    db.deleteTeam(teamId);
    broadcastEvent({ type: "teams.changed", teams: db.listTeams(), deletedTeamId: teamId });
  });
  ipcMain.handle("nexo:team:openInNewWindow", (_e, teamId: string) => {
    if (!db.getTeam(teamId)) return;
    windowManager.openTeamWindow(teamId);
  });
  ipcMain.handle("nexo:team:dockToMainWindow", (_e, teamId: string) => {
    windowManager.dockTeamToMainWindow(teamId);
  });
  ipcMain.handle("nexo:team:listDetachedWindows", () => windowManager.getDetachedTeamIds());

  ipcMain.handle("nexo:agent:create", (_e, teamId: string, input: CreateAgentInput) =>
    agentManager.createAgent(teamId, input)
  );
  ipcMain.handle("nexo:agent:update", (_e, agentId: string, patch: UpdateAgentInput) =>
    agentManager.updateAgent(agentId, patch)
  );
  ipcMain.handle("nexo:agent:delete", (_e, agentId: string) => agentManager.deleteAgent(agentId));
  ipcMain.handle("nexo:agent:pause", (_e, agentId: string) => agentManager.pauseAgent(agentId));
  ipcMain.handle("nexo:agent:resume", (_e, agentId: string) => agentManager.resumeAgent(agentId));
  ipcMain.handle("nexo:agent:cancel", (_e, agentId: string) => agentManager.cancelAgent(agentId));
  ipcMain.handle("nexo:agent:resetSession", (_e, agentId: string) => agentManager.resetAgentSession(agentId));

  ipcMain.handle("nexo:chat:getSnapshot", (_e, teamId: string) => agentManager.getTeamSnapshot(teamId));
  ipcMain.handle(
    "nexo:chat:sendMessage",
    (
      _e,
      teamId: string,
      content: string,
      opts?: { clientMsgId?: string; interruptAgentId?: string; attachments?: MessageAttachment[] }
    ) => agentManager.handleHumanMessage(teamId, content, opts)
  );

  ipcMain.handle("nexo:workspace:getDiff", async (_e, agentId: string) => {
    const agent = db.getAgent(agentId);
    if (!agent) return { branch: null, diff: "", changedFiles: [] };
    const team = db.getTeam(agent.teamId);
    if (!team) return { branch: null, diff: "", changedFiles: [] };
    return gitManager.getDiff(agent.worktreePath ?? team.repoPath, team.defaultBranch);
  });

  ipcMain.handle("nexo:approval:decide", (_e, approvalId: string, approved: boolean, note?: string) =>
    agentManager.decideApproval(approvalId, approved, note)
  );

  ipcMain.handle("nexo:memory:list", (_e, teamId: string, opts?: MemoryListOptions) =>
    agentManager.listMemories(teamId, opts)
  );
  ipcMain.handle("nexo:memory:listPendingRevisions", (_e, teamId: string) =>
    agentManager.listPendingMemoryRevisions(teamId)
  );
  ipcMain.handle("nexo:memory:getHistory", (_e, memoryId: string) => agentManager.getMemoryHistory(memoryId));
  ipcMain.handle("nexo:memory:create", (_e, teamId: string, input: CreateMemoryInput) =>
    agentManager.createHumanMemory(teamId, input)
  );
  ipcMain.handle("nexo:memory:update", (_e, memoryId: string, input: UpdateMemoryInput) =>
    agentManager.updateHumanMemory(memoryId, input)
  );
  ipcMain.handle("nexo:memory:verify", (_e, memoryId: string, opts?: { lock?: boolean }) =>
    agentManager.verifyMemory(memoryId, opts)
  );
  ipcMain.handle(
    "nexo:memory:setStatus",
    (_e, memoryId: string, status: MemoryStatus, opts?: { reason?: string; resetAffectedAgentIds?: string[] }) =>
      agentManager.setMemoryStatus(memoryId, status, opts)
  );
  ipcMain.handle("nexo:memory:setFlags", (_e, memoryId: string, flags: { pinned?: boolean; locked?: boolean }) =>
    agentManager.setMemoryFlags(memoryId, flags)
  );
  ipcMain.handle(
    "nexo:memory:rollback",
    (_e, memoryId: string, targetRevisionId: string, opts?: { reason?: string; resetAffectedAgentIds?: string[] }) =>
      agentManager.rollbackMemory(memoryId, targetRevisionId, opts)
  );
  ipcMain.handle("nexo:memory:approveRevision", (_e, revisionId: string, edits?: ApproveMemoryRevisionEdits) =>
    agentManager.approveMemoryRevision(revisionId, edits)
  );
  ipcMain.handle("nexo:memory:rejectRevision", (_e, revisionId: string, reviewNote?: string) =>
    agentManager.rejectMemoryRevision(revisionId, reviewNote)
  );
  ipcMain.handle("nexo:memory:delete", (_e, memoryId: string) => agentManager.deleteMemory(memoryId));
  ipcMain.handle("nexo:metrics:getSummary", (_e, teamId: string) => db.getTeamMetricsSummary(teamId));

  ipcMain.handle(
    "nexo:logs:listRuns",
    (_e, teamId: string, opts?: { agentId?: string; limit?: number }) => db.listExecutionRuns(teamId, opts)
  );
  ipcMain.handle("nexo:logs:getRunDetail", (_e, runId: string) => {
    const run = db.getExecutionRun(runId);
    if (!run) return null;
    const agent = db.getAgent(run.agentId);
    const messages = db.listMessages(run.teamId, { limit: 500 });
    const windowEnd = (run.finishedAt ?? Date.now()) + 10_000;
    const matchedMsg = [...messages]
      .reverse()
      .find(
        (m) =>
          m.senderType === "agent" &&
          m.senderAgentId === run.agentId &&
          m.createdAt >= run.startedAt - 2000 &&
          m.createdAt <= windowEnd &&
          (!run.taskId || !m.taskId || m.taskId === run.taskId)
      );
    const logFilePath = findRuntimeSessionLogFile(run.runtime, run.runtimeSessionId);
    const entries = logFilePath ? parseRuntimeSessionLog(logFilePath, run.runtime) : [];
    return {
      run,
      agentName: agent?.name ?? run.agentId,
      logFilePath,
      entries,
      messageToolSteps: matchedMsg?.metadata.toolSteps ?? [],
    };
  });

  ipcMain.handle("nexo:notifications:listChannels", () => db.listNotificationChannels());
  ipcMain.handle("nexo:notifications:upsertChannel", (_e, input: UpsertNotificationChannelInput) => {
    let secretRef: string | undefined;
    if (input.secretValue && input.secretValue.trim().length > 0) {
      secretRef = `notify_secret:${input.id ?? Date.now()}`;
      secrets.setSecret(secretRef, input.secretValue.trim());
    }
    return db.upsertNotificationChannel(input, secretRef);
  });
  ipcMain.handle("nexo:notifications:deleteChannel", (_e, channelId: string) =>
    db.deleteNotificationChannel(channelId)
  );
  ipcMain.handle("nexo:notifications:testChannel", (_e, channelId: string) => notifier.testChannel(channelId));
  ipcMain.handle("nexo:notifications:listLogs", (_e, limit?: number) => db.listNotificationLogs(limit));

  ipcMain.handle("nexo:voice:getStatus", () => voiceService.getStatus());
  ipcMain.handle("nexo:voice:updateConfig", (_e, patch: Partial<VoiceConfig> & { apiKey?: string }) =>
    voiceService.updateConfig(patch)
  );
  ipcMain.handle("nexo:voice:pickModelDir", async () => {
    const res = await dialog.showOpenDialog({
      properties: ["openDirectory"],
      title: "选择 SenseVoice ONNX 模型目录（需包含 model.int8.onnx 或 model.onnx 及 tokens.txt）",
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0] ?? null;
  });
  ipcMain.handle("nexo:voice:downloadModel", (_e, opts?: { source?: VoiceModelSource }) =>
    voiceService.downloadModel(opts)
  );
  ipcMain.handle("nexo:voice:cancelDownload", () => {
    voiceService.cancelDownload();
  });
  ipcMain.handle("nexo:voice:transcribe", (_e, input: VoiceTranscribeInput) =>
    voiceService.transcribe(input)
  );
  ipcMain.handle("nexo:voice:testConnection", () => voiceService.testConnection());
  ipcMain.handle("nexo:voice:requestMicPermission", async () => {
    if (process.platform === "darwin") {
      const current = systemPreferences.getMediaAccessStatus("microphone");
      if (current === "granted") {
        return { granted: true, status: current };
      }
      const granted = await systemPreferences.askForMediaAccess("microphone");
      const nextStatus = systemPreferences.getMediaAccessStatus("microphone");
      return { granted, status: nextStatus };
    }
    return { granted: true, status: "granted" };
  });
}

async function bootstrap(): Promise<void> {
  // Ensure loopback MCP calls (127.0.0.1) bypass local system proxies (e.g. Clash/Mihomo)
  const noProxy = [process.env.NO_PROXY, "127.0.0.1", "localhost"].filter(Boolean).join(",");
  process.env.NO_PROXY = noProxy;
  process.env.no_proxy = noProxy;

  db = new NexoDatabase(DB_PATH);
  secrets = new SecretStore(SECRETS_PATH, safeStorage);
  voiceService = new SenseVoiceService({
    dataDir: DATA_DIR,
    secrets,
    onDownloadProgress: (progress) => {
      broadcastEvent({ type: "voice.download.progress", progress });
    },
  });
  ccSwitch = new CcSwitchProviderReader();
  gitManager = new GitWorktreeManager(WORKSPACES_DIR);

  const forcedMode =
    process.env.NEXO_RUNTIME_MODE === "demo" || process.env.NEXO_RUNTIME_MODE === "live"
      ? process.env.NEXO_RUNTIME_MODE
      : null;

  const hasLiveCreds =
    Boolean(secrets.getApiKey("openai") && secrets.getApiKey("anthropic")) ||
    Boolean(
      ccSwitch.resolveCredentials("claude", "cc-switch:active") &&
        ccSwitch.resolveCredentials("codex", "cc-switch:active")
    );
  agentManager = new AgentManager({
    db,
    git: gitManager,
    secrets,
    ccSwitch,
    dataDir: DATA_DIR,
    runtimeMode: forcedMode ?? (hasLiveCreds ? "live" : "demo"),
  });

  windowManager = new WindowManager({
    createWindow: createBrowserWindow,
    getTeamName: (teamId) => db.getTeam(teamId)?.name,
    onDetachedChanged: (detachedTeamIds) => {
      broadcastEvent({ type: "window.detached.changed", detachedTeamIds });
    },
  });

  notifier = new NotificationDispatcher(db, secrets, {
    isAppFocused: () => Boolean(BrowserWindow.getFocusedWindow()),
    getSystemIdleSeconds: () => powerMonitor.getSystemIdleTime(),
    showNativeNotification: ({ title, body, urgency, onClick }) => {
      if (!Notification.isSupported()) return;
      const n = new Notification({
        title,
        body,
        urgency,
      });
      n.on("click", onClick);
      n.show();
    },
    focusTeamTarget: (payload) => {
      windowManager.focusTeamTarget(payload);
    },
  });

  agentManager.on("stream", (ev: EngineStreamEvent) => broadcastEvent(ev));
  agentManager.on("notify", (ev: NexoNotificationEvent) => {
    void notifier.dispatch(ev);
  });

  await agentManager.start();

  // Seed default AI Software Dev Team on first launch
  if (db.listTeams().length === 0) {
    await agentManager.createTeam({
      name: "AI 软件开发团队",
      repoPath: process.cwd(),
      templateId: "software-dev-team",
    });
  }

  registerIpcHandlers();
  windowManager.ensureMainWindow();
}

app.whenReady().then(() => {
  const allowedPermissions = new Set([
    "media",
    "notifications",
    "clipboard-read",
    "clipboard-sanitized-write",
  ]);
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) =>
    allowedPermissions.has(permission)
  );
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(allowedPermissions.has(permission));
  });

  nativeTheme.themeSource = "system";
  nativeTheme.on("updated", () => {
    const bg = getWindowBackgroundColor();
    windowManager?.setBackgroundColorAll(bg);
  });

  const iconPath = resolveAppIconPath();
  if (process.platform === "darwin" && iconPath) {
    const dockIcon = nativeImage.createFromPath(iconPath);
    if (!dockIcon.isEmpty()) {
      app.dock?.setIcon(dockIcon);
    }
  }

  void bootstrap();

  app.on("activate", () => {
    if (windowManager && !windowManager.hasAnyWindow()) {
      windowManager.ensureMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  voiceService?.cancelDownload();
  void agentManager?.stop();
  db?.close();
});
