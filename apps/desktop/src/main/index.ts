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
  shell,
} from "electron";
import type {
  CreateAgentInput,
  CreateTeamInput,
  EngineStreamEvent,
  NexoNotificationEvent,
  UpdateAgentInput,
  UpdateTeamInput,
  UpsertNotificationChannelInput,
  UpsertSkillInput,
} from "@nexo/shared";
import { CcSwitchProviderReader } from "@nexo/provider-ccswitch";
import { deleteNexoSkill, upsertNexoSkill } from "@nexo/runtime-core";
import { NexoDatabase } from "@nexo/storage-sqlite";
import { GitWorktreeManager } from "@nexo/workspace-git";
import { AgentManager } from "../engine/agent-manager.js";
import { NotificationDispatcher } from "./notifications.js";
import { SecretStore } from "./secrets.js";

const DATA_DIR = process.env.NEXO_DATA_DIR || path.join(os.homedir(), ".nexo");
const DB_PATH = path.join(DATA_DIR, "nexo.db");
const SECRETS_PATH = path.join(DATA_DIR, "secrets.enc.json");
const WORKSPACES_DIR = path.join(DATA_DIR, "workspaces");

const windows = new Set<BrowserWindow>();
let mainWindow: BrowserWindow | null = null;
let db: NexoDatabase;
let secrets: SecretStore;
let ccSwitch: CcSwitchProviderReader;
let gitManager: GitWorktreeManager;
let agentManager: AgentManager;
let notifier: NotificationDispatcher;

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

function createAppWindow(initialTeamId?: string): BrowserWindow {
  const iconPath = resolveAppIconPath();
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: getWindowBackgroundColor(),
    ...(iconPath ? { icon: iconPath } : {}),
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  windows.add(win);
  win.on("closed", () => {
    windows.delete(win);
    if (mainWindow === win) {
      mainWindow = windows.values().next().value ?? null;
    }
  });

  const query = initialTeamId ? `?teamId=${encodeURIComponent(initialTeamId)}` : "";
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}${query}`);
  } else {
    void win.loadFile(path.join(__dirname, "../renderer/index.html"), {
      search: initialTeamId ? `teamId=${encodeURIComponent(initialTeamId)}` : undefined,
    });
  }

  return win;
}

function broadcastEvent(event: EngineStreamEvent): void {
  for (const win of windows) {
    if (!win.isDestroyed()) {
      win.webContents.send("nexo:stream-event", event);
    }
  }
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

  ipcMain.handle("nexo:settings:saveApiKey", (_e, provider: "openai" | "anthropic", apiKey: string) => {
    secrets.setSecret(`api_key:${provider}`, apiKey.trim());
  });

  ipcMain.handle("nexo:settings:setRuntimeMode", (_e, mode: "live" | "demo") => {
    agentManager.setRuntimeMode(mode);
  });

  ipcMain.handle("nexo:team:list", () => db.listTeams());
  ipcMain.handle("nexo:team:create", (_e, input: CreateTeamInput) => agentManager.createTeam(input));
  ipcMain.handle("nexo:team:update", (_e, teamId: string, patch: UpdateTeamInput) =>
    agentManager.updateTeam(teamId, patch)
  );
  ipcMain.handle("nexo:team:delete", (_e, teamId: string) => db.deleteTeam(teamId));
  ipcMain.handle("nexo:team:openInNewWindow", (_e, teamId: string) => {
    createAppWindow(teamId);
  });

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
    (_e, teamId: string, content: string, opts?: { clientMsgId?: string; interruptAgentId?: string }) =>
      agentManager.handleHumanMessage(teamId, content, opts)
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

  ipcMain.handle("nexo:memory:list", (_e, teamId: string) => db.listMemories(teamId));
  ipcMain.handle("nexo:memory:delete", (_e, memoryId: string) => db.deleteMemory(memoryId));
  ipcMain.handle("nexo:metrics:getSummary", (_e, teamId: string) => db.getTeamMetricsSummary(teamId));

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
}

async function bootstrap(): Promise<void> {
  // Ensure loopback MCP calls (127.0.0.1) bypass local system proxies (e.g. Clash/Mihomo)
  const noProxy = [process.env.NO_PROXY, "127.0.0.1", "localhost"].filter(Boolean).join(",");
  process.env.NO_PROXY = noProxy;
  process.env.no_proxy = noProxy;

  db = new NexoDatabase(DB_PATH);
  secrets = new SecretStore(SECRETS_PATH, safeStorage);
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
      const targetWin = mainWindow ?? windows.values().next().value ?? createAppWindow(payload.teamId);
      if (targetWin.isMinimized()) targetWin.restore();
      targetWin.show();
      targetWin.focus();
      targetWin.webContents.send("nexo:focus-message", payload);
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
  mainWindow = createAppWindow();
}

app.whenReady().then(() => {
  nativeTheme.themeSource = "system";
  nativeTheme.on("updated", () => {
    const bg = getWindowBackgroundColor();
    for (const win of windows) {
      if (!win.isDestroyed()) {
        win.setBackgroundColor(bg);
      }
    }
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
    if (windows.size === 0) {
      mainWindow = createAppWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  void agentManager?.stop();
  db?.close();
});
