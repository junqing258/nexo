import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { EngineStreamEvent, NexoDesktopApi } from "@nexo/shared";

const api: NexoDesktopApi = {
  os: {
    pickRepoFolder: () => ipcRenderer.invoke("nexo:os:pickRepoFolder"),
    pickFiles: () => ipcRenderer.invoke("nexo:os:pickFiles"),
    inspectFiles: (filePaths) => ipcRenderer.invoke("nexo:os:inspectFiles", filePaths),
    saveClipboardAttachment: (input) => ipcRenderer.invoke("nexo:os:saveClipboardAttachment", input),
    getPathForFile: (file) => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return (file as File & { path?: string }).path ?? "";
      }
    },
    openExternal: (target, targetPath) => ipcRenderer.invoke("nexo:os:openExternal", target, targetPath),
  },
  settings: {
    getStatus: () => ipcRenderer.invoke("nexo:settings:getStatus"),
    saveApiKey: (provider, apiKey) => ipcRenderer.invoke("nexo:settings:saveApiKey", provider, apiKey),
    setRuntimeMode: (mode) => ipcRenderer.invoke("nexo:settings:setRuntimeMode", mode),
  },
  providers: {
    getCcSwitchStatus: () => ipcRenderer.invoke("nexo:providers:getCcSwitchStatus"),
  },
  skills: {
    list: (teamId) => ipcRenderer.invoke("nexo:skills:list", teamId),
    upsert: (input) => ipcRenderer.invoke("nexo:skills:upsert", input),
    delete: (skillId) => ipcRenderer.invoke("nexo:skills:delete", skillId),
  },
  commands: {
    list: (teamId) => ipcRenderer.invoke("nexo:commands:list", teamId),
  },
  team: {
    list: () => ipcRenderer.invoke("nexo:team:list"),
    create: (input) => ipcRenderer.invoke("nexo:team:create", input),
    update: (teamId, patch) => ipcRenderer.invoke("nexo:team:update", teamId, patch),
    delete: (teamId) => ipcRenderer.invoke("nexo:team:delete", teamId),
    openInNewWindow: (teamId) => ipcRenderer.invoke("nexo:team:openInNewWindow", teamId),
    dockToMainWindow: (teamId) => ipcRenderer.invoke("nexo:team:dockToMainWindow", teamId),
    listDetachedWindows: () => ipcRenderer.invoke("nexo:team:listDetachedWindows"),
  },
  agent: {
    create: (teamId, input) => ipcRenderer.invoke("nexo:agent:create", teamId, input),
    update: (agentId, patch) => ipcRenderer.invoke("nexo:agent:update", agentId, patch),
    delete: (agentId) => ipcRenderer.invoke("nexo:agent:delete", agentId),
    pause: (agentId) => ipcRenderer.invoke("nexo:agent:pause", agentId),
    resume: (agentId) => ipcRenderer.invoke("nexo:agent:resume", agentId),
    cancel: (agentId) => ipcRenderer.invoke("nexo:agent:cancel", agentId),
    resetSession: (agentId) => ipcRenderer.invoke("nexo:agent:resetSession", agentId),
  },
  chat: {
    getSnapshot: (teamId) => ipcRenderer.invoke("nexo:chat:getSnapshot", teamId),
    sendMessage: (teamId, content, opts) => ipcRenderer.invoke("nexo:chat:sendMessage", teamId, content, opts),
  },
  workspace: {
    getDiff: (agentId) => ipcRenderer.invoke("nexo:workspace:getDiff", agentId),
  },
  approval: {
    decide: (approvalId, approved, note) => ipcRenderer.invoke("nexo:approval:decide", approvalId, approved, note),
  },
  memory: {
    list: (teamId, opts) => ipcRenderer.invoke("nexo:memory:list", teamId, opts),
    listPendingRevisions: (teamId) => ipcRenderer.invoke("nexo:memory:listPendingRevisions", teamId),
    getHistory: (memoryId) => ipcRenderer.invoke("nexo:memory:getHistory", memoryId),
    create: (teamId, input) => ipcRenderer.invoke("nexo:memory:create", teamId, input),
    update: (memoryId, input) => ipcRenderer.invoke("nexo:memory:update", memoryId, input),
    verify: (memoryId, opts) => ipcRenderer.invoke("nexo:memory:verify", memoryId, opts),
    setStatus: (memoryId, status, opts) => ipcRenderer.invoke("nexo:memory:setStatus", memoryId, status, opts),
    setFlags: (memoryId, flags) => ipcRenderer.invoke("nexo:memory:setFlags", memoryId, flags),
    rollback: (memoryId, targetRevisionId, opts) =>
      ipcRenderer.invoke("nexo:memory:rollback", memoryId, targetRevisionId, opts),
    approveRevision: (revisionId, edits) => ipcRenderer.invoke("nexo:memory:approveRevision", revisionId, edits),
    rejectRevision: (revisionId, reviewNote) => ipcRenderer.invoke("nexo:memory:rejectRevision", revisionId, reviewNote),
    delete: (memoryId) => ipcRenderer.invoke("nexo:memory:delete", memoryId),
  },
  metrics: {
    getSummary: (teamId) => ipcRenderer.invoke("nexo:metrics:getSummary", teamId),
  },
  logs: {
    listRuns: (teamId, opts) => ipcRenderer.invoke("nexo:logs:listRuns", teamId, opts),
    getRunDetail: (runId) => ipcRenderer.invoke("nexo:logs:getRunDetail", runId),
  },
  notifications: {
    listChannels: () => ipcRenderer.invoke("nexo:notifications:listChannels"),
    upsertChannel: (input) => ipcRenderer.invoke("nexo:notifications:upsertChannel", input),
    deleteChannel: (channelId) => ipcRenderer.invoke("nexo:notifications:deleteChannel", channelId),
    testChannel: (channelId) => ipcRenderer.invoke("nexo:notifications:testChannel", channelId),
    listLogs: (limit) => ipcRenderer.invoke("nexo:notifications:listLogs", limit),
  },
  voice: {
    getStatus: () => ipcRenderer.invoke("nexo:voice:getStatus"),
    updateConfig: (patch) => ipcRenderer.invoke("nexo:voice:updateConfig", patch),
    pickModelDir: () => ipcRenderer.invoke("nexo:voice:pickModelDir"),
    downloadModel: (opts) => ipcRenderer.invoke("nexo:voice:downloadModel", opts),
    cancelDownload: () => ipcRenderer.invoke("nexo:voice:cancelDownload"),
    transcribe: (input) => ipcRenderer.invoke("nexo:voice:transcribe", input),
    testConnection: () => ipcRenderer.invoke("nexo:voice:testConnection"),
    requestMicPermission: () => ipcRenderer.invoke("nexo:voice:requestMicPermission"),
  },
  events: {
    subscribe: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: EngineStreamEvent) => listener(payload);
      ipcRenderer.on("nexo:stream-event", handler);
      return () => ipcRenderer.off("nexo:stream-event", handler);
    },
    onFocusMessage: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        payload: { teamId: string; messageId?: string; approvalId?: string }
      ) => listener(payload);
      ipcRenderer.on("nexo:focus-message", handler);
      return () => ipcRenderer.off("nexo:focus-message", handler);
    },
  },
};

contextBridge.exposeInMainWorld("nexo", api);
