import { create } from "zustand";
import type {
  Agent,
  ApprovalRequest,
  ApproveMemoryRevisionEdits,
  CcSwitchStatus,
  CreateAgentInput,
  CreateMemoryInput,
  EngineStreamEvent,
  ExecutionRun,
  MemoryEntry,
  MemoryRevision,
  MemoryStatus,
  Message,
  MessageAttachment,
  MessageToolStep,
  NotificationChannel,
  NotificationLog,
  SkillDefinition,
  SlashCommandDefinition,
  Task,
  Team,
  TeamMetricsSummary,
  UpdateAgentInput,
  UpdateMemoryInput,
  UpdateTeamInput,
  VoiceConfig,
  VoiceStatus,
} from "@nexo/shared";

export interface StreamingDraft {
  runId: string;
  agentId: string;
  thinking: string;
  text: string;
  toolSteps: MessageToolStep[];
}

interface SettingsStatus {
  hasOpenAiKey: boolean;
  hasAnthropicKey: boolean;
  ccSwitchAvailable: boolean;
  runtimeMode: "live" | "demo";
  dataDir: string;
}

interface NexoStore {
  teams: Team[];
  activeTeamId: string | null;
  windowMode: "main" | "detached";
  detachedTeamIds: string[];
  agents: Agent[];
  messages: Message[];
  tasks: Task[];
  pendingApprovals: ApprovalRequest[];
  memories: MemoryEntry[];
  pendingMemoryRevisions: MemoryRevision[];
  focusedMemoryId: string | null;
  memorySubTab: "active" | "conflicts" | "disabled";
  metrics: TeamMetricsSummary | null;
  executionRuns: ExecutionRun[];
  streamingByAgent: Record<string, StreamingDraft>;
  selectedAgentId: string | null;
  inspectorOpen: boolean;
  inspectorTab: "tasks" | "diff" | "memory" | "approvals" | "logs";
  settingsStatus: SettingsStatus | null;
  ccSwitchStatus: CcSwitchStatus | null;
  voiceStatus: VoiceStatus | null;
  skills: SkillDefinition[];
  slashCommands: SlashCommandDefinition[];
  notificationChannels: NotificationChannel[];
  notificationLogs: NotificationLog[];
  bannerNotice: string | null;

  init: (initialTeamId?: string | null, opts?: { windowMode?: "main" | "detached" }) => Promise<void>;
  selectTeam: (teamId: string) => Promise<void>;
  openTeamWindow: (teamId: string) => Promise<void>;
  dockTeamToMainWindow: (teamId: string) => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshCcSwitch: () => Promise<void>;
  refreshVoiceStatus: () => Promise<void>;
  updateVoiceConfig: (patch: Partial<VoiceConfig> & { apiKey?: string }) => Promise<VoiceStatus | null>;
  refreshSkills: (teamId?: string) => Promise<void>;
  refreshSlashCommands: (teamId?: string) => Promise<void>;
  createAgent: (teamId: string, input: CreateAgentInput) => Promise<Agent>;
  updateAgent: (agentId: string, patch: UpdateAgentInput) => Promise<Agent>;
  deleteAgent: (agentId: string) => Promise<void>;
  updateTeam: (teamId: string, patch: UpdateTeamInput) => Promise<Team>;
  updateAgentProvider: (agentId: string, providerId: string | null) => Promise<void>;
  updateAgentSubagents: (agentId: string, allowNativeSubagents: boolean) => Promise<void>;
  refreshNotifications: () => Promise<void>;
  refreshMetrics: (teamId: string) => Promise<void>;
  refreshRuns: (teamId?: string) => Promise<void>;
  sendHumanMessage: (
    content: string,
    opts?: { interruptAgentId?: string; attachments?: MessageAttachment[] }
  ) => Promise<void>;
  decideApproval: (approvalId: string, approved: boolean, note?: string) => Promise<void>;
  refreshMemories: (teamId?: string) => Promise<void>;
  createMemory: (teamId: string, input: CreateMemoryInput) => Promise<MemoryEntry>;
  updateMemory: (memoryId: string, input: UpdateMemoryInput) => Promise<MemoryEntry>;
  verifyMemory: (memoryId: string, opts?: { lock?: boolean }) => Promise<MemoryEntry>;
  setMemoryStatus: (
    memoryId: string,
    status: MemoryStatus,
    opts?: { reason?: string; resetAffectedAgentIds?: string[] }
  ) => Promise<MemoryEntry>;
  setMemoryFlags: (memoryId: string, flags: { pinned?: boolean; locked?: boolean }) => Promise<MemoryEntry>;
  rollbackMemory: (
    memoryId: string,
    targetRevisionId: string,
    opts?: { reason?: string; resetAffectedAgentIds?: string[] }
  ) => Promise<MemoryEntry>;
  approveMemoryRevision: (
    revisionId: string,
    edits?: ApproveMemoryRevisionEdits
  ) => Promise<{ entry: MemoryEntry; revision: MemoryRevision }>;
  rejectMemoryRevision: (revisionId: string, reviewNote?: string) => Promise<MemoryRevision>;
  deleteMemory: (memoryId: string) => Promise<void>;
  openMemoryInspector: (opts?: { memoryId?: string | null; subTab?: "active" | "conflicts" | "disabled" }) => void;
  setFocusedMemoryId: (memoryId: string | null) => void;
  setMemorySubTab: (subTab: "active" | "conflicts" | "disabled") => void;
  setSelectedAgentId: (agentId: string | null) => void;
  setInspectorOpen: (open: boolean) => void;
  setInspectorTab: (tab: "tasks" | "diff" | "memory" | "approvals" | "logs") => void;
  dismissBanner: () => void;
  applyStreamEvent: (event: EngineStreamEvent) => void;
}

export const useNexoStore = create<NexoStore>((set, get) => ({
  teams: [],
  activeTeamId: null,
  windowMode: "main",
  detachedTeamIds: [],
  agents: [],
  messages: [],
  tasks: [],
  pendingApprovals: [],
  memories: [],
  pendingMemoryRevisions: [],
  focusedMemoryId: null,
  memorySubTab: "active",
  metrics: null,
  executionRuns: [],
  streamingByAgent: {},
  selectedAgentId: null,
  inspectorOpen: false,
  inspectorTab: "tasks",
  settingsStatus: null,
  ccSwitchStatus: null,
  voiceStatus: null,
  skills: [],
  slashCommands: [],
  notificationChannels: [],
  notificationLogs: [],
  bannerNotice: null,

  init: async (initialTeamId, opts) => {
    if (opts?.windowMode) {
      set({ windowMode: opts.windowMode });
    }
    const [
      teams,
      settingsStatus,
      ccSwitchStatus,
      voiceStatus,
      notificationChannels,
      notificationLogs,
      detachedTeamIds,
    ] = await Promise.all([
      window.nexo.team.list(),
      window.nexo.settings.getStatus(),
      window.nexo.providers.getCcSwitchStatus(),
      window.nexo.voice?.getStatus ? window.nexo.voice.getStatus() : Promise.resolve(null),
      window.nexo.notifications.listChannels(),
      window.nexo.notifications.listLogs(30),
      window.nexo.team?.listDetachedWindows ? window.nexo.team.listDetachedWindows() : Promise.resolve([]),
    ]);
    set({
      teams,
      settingsStatus,
      ccSwitchStatus,
      voiceStatus,
      notificationChannels,
      notificationLogs,
      detachedTeamIds,
    });

    const targetTeamId =
      (initialTeamId && teams.some((t) => t.id === initialTeamId) ? initialTeamId : teams[0]?.id) ?? null;
    if (targetTeamId) {
      await get().selectTeam(targetTeamId);
    }
  },

  openTeamWindow: async (teamId) => {
    await window.nexo.team.openInNewWindow(teamId);
  },

  dockTeamToMainWindow: async (teamId) => {
    await window.nexo.team.dockToMainWindow(teamId);
  },

  selectTeam: async (teamId) => {
    const [snapshot, metrics, skills, slashCommands, executionRuns] = await Promise.all([
      window.nexo.chat.getSnapshot(teamId),
      window.nexo.metrics.getSummary(teamId),
      window.nexo.skills?.list ? window.nexo.skills.list(teamId) : Promise.resolve([]),
      window.nexo.commands?.list ? window.nexo.commands.list(teamId) : Promise.resolve([]),
      window.nexo.logs?.listRuns ? window.nexo.logs.listRuns(teamId, { limit: 50 }) : Promise.resolve([]),
    ]);
    set({
      activeTeamId: teamId,
      agents: snapshot.agents,
      messages: snapshot.messages,
      tasks: snapshot.tasks,
      pendingApprovals: snapshot.pendingApprovals,
      memories: snapshot.memories,
      pendingMemoryRevisions: snapshot.pendingMemoryRevisions ?? [],
      focusedMemoryId: null,
      metrics,
      skills,
      slashCommands,
      executionRuns,
      streamingByAgent: {},
      selectedAgentId: snapshot.agents[0]?.id ?? null,
    });
  },

  refreshSettings: async () => {
    const [settingsStatus, ccSwitchStatus, voiceStatus] = await Promise.all([
      window.nexo.settings.getStatus(),
      window.nexo.providers.getCcSwitchStatus(),
      window.nexo.voice?.getStatus ? window.nexo.voice.getStatus() : Promise.resolve(get().voiceStatus),
    ]);
    set({ settingsStatus, ccSwitchStatus, voiceStatus });
  },

  refreshCcSwitch: async () => {
    const ccSwitchStatus = await window.nexo.providers.getCcSwitchStatus();
    set({ ccSwitchStatus });
  },

  refreshVoiceStatus: async () => {
    if (!window.nexo.voice?.getStatus) return;
    const voiceStatus = await window.nexo.voice.getStatus();
    set({ voiceStatus });
  },

  updateVoiceConfig: async (patch) => {
    if (!window.nexo.voice?.updateConfig) return null;
    const voiceStatus = await window.nexo.voice.updateConfig(patch);
    set({ voiceStatus });
    return voiceStatus;
  },

  refreshSkills: async (teamId) => {
    const resolvedTeamId = teamId ?? get().activeTeamId ?? undefined;
    const [skills, slashCommands] = await Promise.all([
      window.nexo.skills?.list ? window.nexo.skills.list(resolvedTeamId) : Promise.resolve([]),
      window.nexo.commands?.list ? window.nexo.commands.list(resolvedTeamId) : Promise.resolve([]),
    ]);
    set({ skills, slashCommands });
  },

  refreshSlashCommands: async (teamId) => {
    const resolvedTeamId = teamId ?? get().activeTeamId ?? undefined;
    const slashCommands = window.nexo.commands?.list
      ? await window.nexo.commands.list(resolvedTeamId)
      : [];
    set({ slashCommands });
  },

  createAgent: async (teamId, input) => {
    const created = await window.nexo.agent.create(teamId, input);
    set((state) => {
      if (state.activeTeamId !== teamId) return state;
      const exists = state.agents.some((a) => a.id === created.id);
      const baseAgents = created.isCoordinator
        ? state.agents.map((a) => (a.id === created.id ? created : { ...a, isCoordinator: false }))
        : state.agents;
      const nextAgents = exists ? baseAgents : [...baseAgents, created];
      const nextTeams = created.isCoordinator
        ? state.teams.map((t) => (t.id === teamId ? { ...t, coordinatorAgentId: created.id } : t))
        : state.teams;
      return {
        agents: nextAgents,
        teams: nextTeams,
        selectedAgentId: state.selectedAgentId ?? created.id,
      };
    });
    return created;
  },

  updateAgent: async (agentId, patch) => {
    const updated = await window.nexo.agent.update(agentId, patch);
    set((state) => {
      if (state.activeTeamId !== updated.teamId) return state;
      const nextAgents = state.agents.map((a) => {
        if (a.id === agentId) return updated;
        if (patch.isCoordinator === true) return { ...a, isCoordinator: false };
        return a;
      });
      const nextTeams =
        patch.isCoordinator === true
          ? state.teams.map((t) => (t.id === updated.teamId ? { ...t, coordinatorAgentId: updated.id } : t))
          : patch.isCoordinator === false
            ? state.teams.map((t) =>
                t.id === updated.teamId && t.coordinatorAgentId === updated.id
                  ? { ...t, coordinatorAgentId: null }
                  : t
              )
            : state.teams;
      return {
        agents: nextAgents,
        teams: nextTeams,
      };
    });
    return updated;
  },

  deleteAgent: async (agentId) => {
    await window.nexo.agent.delete(agentId);
    set((state) => {
      const target = state.agents.find((a) => a.id === agentId);
      const nextAgents = state.agents.filter((a) => a.id !== agentId);
      const nextStreaming = { ...state.streamingByAgent };
      delete nextStreaming[agentId];
      const nextSelected =
        state.selectedAgentId === agentId ? (nextAgents[0]?.id ?? null) : state.selectedAgentId;
      const nextTeams = target
        ? state.teams.map((t) =>
            t.id === target.teamId && t.coordinatorAgentId === agentId
              ? { ...t, coordinatorAgentId: null }
              : t
          )
        : state.teams;
      return {
        agents: nextAgents,
        teams: nextTeams,
        tasks: state.tasks.filter((t) => t.assigneeAgentId !== agentId),
        pendingApprovals: state.pendingApprovals.filter((a) => a.agentId !== agentId),
        streamingByAgent: nextStreaming,
        selectedAgentId: nextSelected,
      };
    });
  },

  updateTeam: async (teamId, patch) => {
    const updated = await window.nexo.team.update(teamId, patch);
    set((state) => {
      const nextTeams = state.teams.map((t) => (t.id === teamId ? updated : t));
      const nextAgents =
        state.activeTeamId === teamId && patch.coordinatorAgentId !== undefined
          ? state.agents.map((a) => ({
              ...a,
              isCoordinator: a.id === patch.coordinatorAgentId,
            }))
          : state.agents;
      return { teams: nextTeams, agents: nextAgents };
    });
    return updated;
  },

  updateAgentProvider: async (agentId, providerId) => {
    await get().updateAgent(agentId, { providerId });
  },

  updateAgentSubagents: async (agentId, allowNativeSubagents) => {
    await get().updateAgent(agentId, { allowNativeSubagents });
  },

  refreshNotifications: async () => {
    const [notificationChannels, notificationLogs] = await Promise.all([
      window.nexo.notifications.listChannels(),
      window.nexo.notifications.listLogs(30),
    ]);
    set({ notificationChannels, notificationLogs });
  },

  refreshMetrics: async (teamId) => {
    const metrics = await window.nexo.metrics.getSummary(teamId);
    set({ metrics });
  },

  refreshRuns: async (teamId) => {
    const resolvedTeamId = teamId ?? get().activeTeamId;
    if (!resolvedTeamId || !window.nexo.logs?.listRuns) return;
    const executionRuns = await window.nexo.logs.listRuns(resolvedTeamId, { limit: 50 });
    set({ executionRuns });
  },

  sendHumanMessage: async (content, opts) => {
    const teamId = get().activeTeamId;
    const attachments = opts?.attachments ?? [];
    if (!teamId || (!content.trim() && attachments.length === 0)) return;
    await window.nexo.chat.sendMessage(teamId, content.trim(), {
      clientMsgId: crypto.randomUUID(),
      interruptAgentId: opts?.interruptAgentId,
      ...(attachments.length > 0 ? { attachments } : {}),
    });
  },

  decideApproval: async (approvalId, approved, note) => {
    await window.nexo.approval.decide(approvalId, approved, note);
  },

  refreshMemories: async (teamId) => {
    const resolvedTeamId = teamId ?? get().activeTeamId;
    if (!resolvedTeamId || !window.nexo.memory) return;
    const [memories, pendingMemoryRevisions] = await Promise.all([
      window.nexo.memory.list(resolvedTeamId),
      window.nexo.memory.listPendingRevisions
        ? window.nexo.memory.listPendingRevisions(resolvedTeamId)
        : Promise.resolve([]),
    ]);
    if (get().activeTeamId === resolvedTeamId) {
      set({ memories, pendingMemoryRevisions });
    }
  },

  createMemory: async (teamId, input) => {
    const created = await window.nexo.memory.create(teamId, input);
    await get().refreshMemories(teamId);
    return created;
  },

  updateMemory: async (memoryId, input) => {
    const updated = await window.nexo.memory.update(memoryId, input);
    await get().refreshMemories(updated.teamId);
    return updated;
  },

  verifyMemory: async (memoryId, opts) => {
    const updated = await window.nexo.memory.verify(memoryId, opts);
    await get().refreshMemories(updated.teamId);
    return updated;
  },

  setMemoryStatus: async (memoryId, status, opts) => {
    const updated = await window.nexo.memory.setStatus(memoryId, status, opts);
    await get().refreshMemories(updated.teamId);
    return updated;
  },

  setMemoryFlags: async (memoryId, flags) => {
    const updated = await window.nexo.memory.setFlags(memoryId, flags);
    await get().refreshMemories(updated.teamId);
    return updated;
  },

  rollbackMemory: async (memoryId, targetRevisionId, opts) => {
    const updated = await window.nexo.memory.rollback(memoryId, targetRevisionId, opts);
    await get().refreshMemories(updated.teamId);
    return updated;
  },

  approveMemoryRevision: async (revisionId, edits) => {
    const result = await window.nexo.memory.approveRevision(revisionId, edits);
    await get().refreshMemories(result.entry.teamId);
    return result;
  },

  rejectMemoryRevision: async (revisionId, reviewNote) => {
    const rev = await window.nexo.memory.rejectRevision(revisionId, reviewNote);
    await get().refreshMemories(rev.teamId);
    return rev;
  },

  deleteMemory: async (memoryId) => {
    await window.nexo.memory.delete(memoryId);
    await get().refreshMemories();
  },

  openMemoryInspector: (opts) =>
    set((state) => ({
      inspectorOpen: true,
      inspectorTab: "memory",
      focusedMemoryId: opts?.memoryId !== undefined ? opts.memoryId : state.focusedMemoryId,
      memorySubTab: opts?.subTab ?? state.memorySubTab,
    })),

  setFocusedMemoryId: (memoryId) => set({ focusedMemoryId: memoryId }),
  setMemorySubTab: (subTab) => set({ memorySubTab: subTab }),

  setSelectedAgentId: (agentId) => set({ selectedAgentId: agentId }),
  setInspectorOpen: (open) => set({ inspectorOpen: open }),
  setInspectorTab: (tab) => set({ inspectorTab: tab, inspectorOpen: true }),
  dismissBanner: () => set({ bannerNotice: null }),

  applyStreamEvent: (event) => {
    const state = get();

    if (event.type === "window.detached.changed") {
      set({ detachedTeamIds: event.detachedTeamIds });
      return;
    }

    if (event.type === "voice.download.progress") {
      const prev = state.voiceStatus;
      if (prev) {
        set({
          voiceStatus: {
            ...prev,
            download: event.progress,
          },
        });
      }
      if (event.progress.status === "completed") {
        void get().refreshVoiceStatus();
      }
      return;
    }

    if (event.type === "teams.changed") {
      set({ teams: event.teams });
      if (state.windowMode === "main" && event.deletedTeamId && state.activeTeamId === event.deletedTeamId) {
        const fallbackId = event.teams[0]?.id ?? null;
        if (fallbackId) {
          void get().selectTeam(fallbackId);
        } else {
          set({
            activeTeamId: null,
            agents: [],
            messages: [],
            tasks: [],
            pendingApprovals: [],
            memories: [],
            pendingMemoryRevisions: [],
            focusedMemoryId: null,
            metrics: null,
            executionRuns: [],
            streamingByAgent: {},
            selectedAgentId: null,
          });
        }
      }
      return;
    }

    if (event.type === "team.agents.synced") {
      const nextTeams = state.teams.map((t) => (t.id === event.team.id ? event.team : t));
      if (event.teamId !== state.activeTeamId) {
        set({ teams: nextTeams });
        return;
      }

      const nextStreaming = { ...state.streamingByAgent };
      if (event.deletedAgentId) {
        delete nextStreaming[event.deletedAgentId];
      }
      const selectedStillExists = state.selectedAgentId
        ? event.agents.some((a) => a.id === state.selectedAgentId)
        : false;
      const nextSelected = selectedStillExists ? state.selectedAgentId : (event.agents[0]?.id ?? null);

      set({
        teams: nextTeams,
        agents: event.agents,
        streamingByAgent: nextStreaming,
        selectedAgentId: nextSelected,
        ...(event.deletedAgentId
          ? {
              tasks: state.tasks.filter((t) => t.assigneeAgentId !== event.deletedAgentId),
              pendingApprovals: state.pendingApprovals.filter((a) => a.agentId !== event.deletedAgentId),
            }
          : {}),
      });
      if (event.deletedAgentId) {
        void get().refreshMetrics(event.teamId);
      }
      return;
    }

    if (event.teamId !== state.activeTeamId) return;

    if (event.type === "message.created") {
      const exists = state.messages.some((m) => m.id === event.message.id);
      const nextStreaming = { ...state.streamingByAgent };
      if (event.message.senderAgentId) {
        delete nextStreaming[event.message.senderAgentId];
      }
      set({
        messages: exists ? state.messages : [...state.messages, event.message],
        streamingByAgent: nextStreaming,
      });
      void get().refreshMetrics(event.teamId);
      void get().refreshRuns(event.teamId);
      void get().refreshMemories(event.teamId);
      return;
    }

    if (event.type === "memory.changed") {
      void get().refreshMemories(event.teamId);
      return;
    }

    if (event.type === "run.stream.delta") {
      const prev = state.streamingByAgent[event.agentId] ?? {
        runId: event.runId,
        agentId: event.agentId,
        thinking: "",
        text: "",
        toolSteps: [],
      };
      const next: StreamingDraft = {
        ...prev,
        runId: event.runId,
        toolSteps: [...prev.toolSteps],
      };
      if (event.kind === "thinking" && event.text) {
        next.thinking += event.text;
      } else if (event.kind === "text" && event.text) {
        next.text += event.text;
      } else if (event.kind === "tool_start" && event.callId) {
        next.toolSteps.push({
          callId: event.callId,
          toolName: event.toolName ?? "tool",
          argsSummary: event.argsSummary ?? "",
        });
      } else if (event.kind === "tool_end" && event.callId) {
        const idx = next.toolSteps.findIndex((s) => s.callId === event.callId);
        if (idx >= 0) {
          next.toolSteps[idx] = {
            ...next.toolSteps[idx]!,
            ok: event.ok,
            outputSummary: event.outputSummary,
          };
        }
      }
      set({
        streamingByAgent: {
          ...state.streamingByAgent,
          [event.agentId]: next,
        },
      });
      return;
    }

    if (event.type === "agent.status.updated") {
      const nextStreaming = { ...state.streamingByAgent };
      if (event.status !== "running") {
        delete nextStreaming[event.agentId];
      }
      set({
        agents: state.agents.map((a) =>
          a.id === event.agentId
            ? {
                ...a,
                status: event.status,
                waitingReason: event.waitingReason,
                queueDepth: event.queueDepth,
              }
            : a
        ),
        streamingByAgent: nextStreaming,
      });
      return;
    }

    if (event.type === "agent.context.updated") {
      set({
        agents: state.agents.map((a) =>
          a.id === event.agentId
            ? {
                ...a,
                contextUsage: event.contextUsage,
              }
            : a
        ),
      });
      return;
    }

    if (event.type === "task.updated") {
      const idx = state.tasks.findIndex((t) => t.id === event.task.id);
      const nextTasks =
        idx >= 0
          ? state.tasks.map((t) => (t.id === event.task.id ? event.task : t))
          : [event.task, ...state.tasks];
      set({ tasks: nextTasks });
      return;
    }

    if (event.type === "approval.requested") {
      set({
        pendingApprovals: [...state.pendingApprovals, event.approval],
        inspectorTab: "approvals",
        inspectorOpen: true,
      });
      return;
    }

    if (event.type === "approval.resolved") {
      set({
        pendingApprovals: state.pendingApprovals.filter((a) => a.id !== event.approval.id),
      });
      return;
    }

    if (event.type === "guardrail.triggered") {
      set({ bannerNotice: event.detail });
    }
  },
}));
