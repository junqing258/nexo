import { create } from "zustand";
import type {
  Agent,
  ApprovalRequest,
  CcSwitchStatus,
  EngineStreamEvent,
  MemoryEntry,
  Message,
  MessageToolStep,
  NotificationChannel,
  NotificationLog,
  Task,
  Team,
  TeamMetricsSummary,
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
  agents: Agent[];
  messages: Message[];
  tasks: Task[];
  pendingApprovals: ApprovalRequest[];
  memories: MemoryEntry[];
  metrics: TeamMetricsSummary | null;
  streamingByAgent: Record<string, StreamingDraft>;
  selectedAgentId: string | null;
  inspectorOpen: boolean;
  inspectorTab: "tasks" | "diff" | "memory" | "approvals";
  settingsStatus: SettingsStatus | null;
  ccSwitchStatus: CcSwitchStatus | null;
  notificationChannels: NotificationChannel[];
  notificationLogs: NotificationLog[];
  bannerNotice: string | null;

  init: (initialTeamId?: string | null) => Promise<void>;
  selectTeam: (teamId: string) => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshCcSwitch: () => Promise<void>;
  updateAgentProvider: (agentId: string, providerId: string | null) => Promise<void>;
  updateAgentSubagents: (agentId: string, allowNativeSubagents: boolean) => Promise<void>;
  refreshNotifications: () => Promise<void>;
  refreshMetrics: (teamId: string) => Promise<void>;
  sendHumanMessage: (content: string, interruptAgentId?: string) => Promise<void>;
  decideApproval: (approvalId: string, approved: boolean, note?: string) => Promise<void>;
  setSelectedAgentId: (agentId: string | null) => void;
  setInspectorOpen: (open: boolean) => void;
  setInspectorTab: (tab: "tasks" | "diff" | "memory" | "approvals") => void;
  dismissBanner: () => void;
  applyStreamEvent: (event: EngineStreamEvent) => void;
}

export const useNexoStore = create<NexoStore>((set, get) => ({
  teams: [],
  activeTeamId: null,
  agents: [],
  messages: [],
  tasks: [],
  pendingApprovals: [],
  memories: [],
  metrics: null,
  streamingByAgent: {},
  selectedAgentId: null,
  inspectorOpen: false,
  inspectorTab: "tasks",
  settingsStatus: null,
  ccSwitchStatus: null,
  notificationChannels: [],
  notificationLogs: [],
  bannerNotice: null,

  init: async (initialTeamId) => {
    const [teams, settingsStatus, ccSwitchStatus, notificationChannels, notificationLogs] = await Promise.all([
      window.nexo.team.list(),
      window.nexo.settings.getStatus(),
      window.nexo.providers.getCcSwitchStatus(),
      window.nexo.notifications.listChannels(),
      window.nexo.notifications.listLogs(30),
    ]);
    set({ teams, settingsStatus, ccSwitchStatus, notificationChannels, notificationLogs });

    const targetTeamId =
      (initialTeamId && teams.some((t) => t.id === initialTeamId) ? initialTeamId : teams[0]?.id) ?? null;
    if (targetTeamId) {
      await get().selectTeam(targetTeamId);
    }
  },

  selectTeam: async (teamId) => {
    const [snapshot, metrics] = await Promise.all([
      window.nexo.chat.getSnapshot(teamId),
      window.nexo.metrics.getSummary(teamId),
    ]);
    set({
      activeTeamId: teamId,
      agents: snapshot.agents,
      messages: snapshot.messages,
      tasks: snapshot.tasks,
      pendingApprovals: snapshot.pendingApprovals,
      memories: snapshot.memories,
      metrics,
      streamingByAgent: {},
      selectedAgentId: snapshot.agents[0]?.id ?? null,
    });
  },

  refreshSettings: async () => {
    const [settingsStatus, ccSwitchStatus] = await Promise.all([
      window.nexo.settings.getStatus(),
      window.nexo.providers.getCcSwitchStatus(),
    ]);
    set({ settingsStatus, ccSwitchStatus });
  },

  refreshCcSwitch: async () => {
    const ccSwitchStatus = await window.nexo.providers.getCcSwitchStatus();
    set({ ccSwitchStatus });
  },

  updateAgentProvider: async (agentId, providerId) => {
    const updated = await window.nexo.agent.update(agentId, { providerId });
    set((state) => ({
      agents: state.agents.map((a) => (a.id === agentId ? updated : a)),
    }));
  },

  updateAgentSubagents: async (agentId, allowNativeSubagents) => {
    const updated = await window.nexo.agent.update(agentId, { allowNativeSubagents });
    set((state) => ({
      agents: state.agents.map((a) => (a.id === agentId ? updated : a)),
    }));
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

  sendHumanMessage: async (content, interruptAgentId) => {
    const teamId = get().activeTeamId;
    if (!teamId || !content.trim()) return;
    await window.nexo.chat.sendMessage(teamId, content.trim(), {
      clientMsgId: crypto.randomUUID(),
      interruptAgentId,
    });
  },

  decideApproval: async (approvalId, approved, note) => {
    await window.nexo.approval.decide(approvalId, approved, note);
  },

  setSelectedAgentId: (agentId) => set({ selectedAgentId: agentId }),
  setInspectorOpen: (open) => set({ inspectorOpen: open }),
  setInspectorTab: (tab) => set({ inspectorTab: tab, inspectorOpen: true }),
  dismissBanner: () => set({ bannerNotice: null }),

  applyStreamEvent: (event) => {
    const state = get();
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
      void window.nexo.memory.list(event.teamId).then((memories) => set({ memories }));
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
