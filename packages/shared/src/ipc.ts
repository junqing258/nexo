import type {
  AccessMode,
  Agent,
  AgentContextUsage,
  AgentStatus,
  ApprovalRequest,
  CcSwitchStatus,
  CoordinatorMode,
  ExecutionRun,
  MemoryCategory,
  MemoryEntry,
  MemoryHistoryDetail,
  MemoryRevision,
  MemoryStatus,
  MemoryTrustLevel,
  Message,
  MessageAttachment,
  NotificationChannel,
  NotificationChannelConfig,
  NotificationLog,
  NotifyEventType,
  RunLogDetail,
  RuntimeKind,
  SkillDefinition,
  SlashCommandDefinition,
  Task,
  Team,
  TeamBudgetPolicy,
  TeamMemoryPolicy,
  TeamMetricsSummary,
  VoiceConfig,
  VoiceModelDownloadProgress,
  VoiceModelSource,
  VoiceStatus,
  VoiceTranscribeInput,
  VoiceTranscribeResult,
  WaitingReason,
} from "./types.js";

export interface CreateTeamInput {
  name: string;
  repoPath: string;
  defaultBranch?: string;
  templateId?: string;
  coordinatorMode?: CoordinatorMode;
}

export interface UpdateTeamInput {
  name?: string;
  coordinatorMode?: CoordinatorMode;
  coordinatorAgentId?: string | null;
  budgetPolicy?: Partial<TeamBudgetPolicy>;
  memoryPolicy?: Partial<TeamMemoryPolicy>;
}

export interface CreateAgentInput {
  name: string;
  role: string;
  isCoordinator?: boolean;
  avatarIcon?: string;
  accentColor?: string;
  systemPrompt: string;
  runtime: RuntimeKind;
  providerId?: string | null;
  model?: string | null;
  accessMode?: AccessMode;
  allowNativeSubagents?: boolean;
  skills?: string[];
}

export interface UpdateAgentInput {
  name?: string;
  role?: string;
  isCoordinator?: boolean;
  avatarIcon?: string;
  accentColor?: string;
  systemPrompt?: string;
  runtime?: RuntimeKind;
  providerId?: string | null;
  model?: string | null;
  accessMode?: AccessMode;
  allowNativeSubagents?: boolean;
  skills?: string[];
}

export interface UpsertNotificationChannelInput {
  id?: string;
  name: string;
  type: "native" | "ntfy" | "webhook";
  enabled: boolean;
  events: NotifyEventType[];
  config: NotificationChannelConfig;
  secretValue?: string;
}

export interface UpsertSkillInput {
  id?: string;
  name: string;
  description: string;
  body: string;
}

export interface CreateMemoryInput {
  category: MemoryCategory;
  title: string;
  content: string;
  pinned?: boolean;
  locked?: boolean;
  reason?: string;
}

export interface UpdateMemoryInput {
  category?: MemoryCategory;
  title?: string;
  content?: string;
  reason?: string;
  lockAfterEdit?: boolean;
  resetAffectedAgentIds?: string[];
}

export interface MemoryListOptions {
  status?: MemoryStatus | "all";
  trustLevel?: MemoryTrustLevel | "all";
  category?: MemoryCategory | "all";
  query?: string;
}

export interface ApproveMemoryRevisionEdits {
  category?: MemoryCategory;
  title?: string;
  content?: string;
  pinned?: boolean;
  locked?: boolean;
  reviewNote?: string;
}

export interface TeamSnapshot {
  team: Team;
  agents: Agent[];
  messages: Message[];
  tasks: Task[];
  pendingApprovals: ApprovalRequest[];
  memories: MemoryEntry[];
  pendingMemoryRevisions: MemoryRevision[];
}

export type EngineStreamEvent =
  | { type: "message.created"; teamId: string; message: Message }
  | {
      type: "run.stream.delta";
      teamId: string;
      runId: string;
      agentId: string;
      kind: "thinking" | "text" | "tool_start" | "tool_end";
      text?: string;
      callId?: string;
      toolName?: string;
      argsSummary?: string;
      outputSummary?: string;
      ok?: boolean;
    }
  | {
      type: "agent.status.updated";
      teamId: string;
      agentId: string;
      status: AgentStatus;
      waitingReason: WaitingReason | null;
      queueDepth: number;
      activeTaskId: string | null;
    }
  | {
      type: "agent.context.updated";
      teamId: string;
      agentId: string;
      contextUsage: AgentContextUsage | null;
    }
  | { type: "task.updated"; teamId: string; task: Task }
  | { type: "approval.requested"; teamId: string; approval: ApprovalRequest }
  | { type: "approval.resolved"; teamId: string; approval: ApprovalRequest }
  | {
      type: "guardrail.triggered";
      teamId: string;
      guardrailType: "max_hops" | "max_ping_pong" | "budget_warn" | "budget_cap" | "timeout";
      detail: string;
    }
  | {
      type: "team.agents.synced";
      teamId: string;
      team: Team;
      agents: Agent[];
      deletedAgentId?: string;
    }
  | {
      type: "teams.changed";
      teams: Team[];
      deletedTeamId?: string;
    }
  | {
      type: "window.detached.changed";
      detachedTeamIds: string[];
    }
  | {
      type: "memory.changed";
      teamId: string;
      unverifiedCount: number;
      pendingConflictCount: number;
      action:
        | "entry_created"
        | "entry_updated"
        | "entry_verified"
        | "entry_status_changed"
        | "entry_deleted"
        | "conflict_created"
        | "conflict_resolved";
      memoryId?: string;
      revisionId?: string;
    }
  | {
      type: "voice.download.progress";
      progress: VoiceModelDownloadProgress;
    };

export interface NexoDesktopApi {
  os: {
    pickRepoFolder(): Promise<{ path: string; defaultBranch: string; isGitRepo: boolean } | null>;
    pickFiles(): Promise<MessageAttachment[]>;
    inspectFiles(filePaths: string[]): Promise<MessageAttachment[]>;
    saveClipboardAttachment(input: {
      name: string;
      mimeType: string;
      base64: string;
    }): Promise<MessageAttachment>;
    getPathForFile(file: File): string;
    openExternal(target: "vscode" | "cursor" | "terminal" | "finder", targetPath: string): Promise<void>;
  };
  settings: {
    getStatus(): Promise<{
      hasOpenAiKey: boolean;
      hasAnthropicKey: boolean;
      ccSwitchAvailable: boolean;
      runtimeMode: "live" | "demo";
      dataDir: string;
    }>;
    saveApiKey(provider: "openai" | "anthropic", apiKey: string): Promise<void>;
    setRuntimeMode(mode: "live" | "demo"): Promise<void>;
  };
  providers: {
    getCcSwitchStatus(): Promise<CcSwitchStatus>;
  };
  skills: {
    list(teamId?: string): Promise<SkillDefinition[]>;
    upsert(input: UpsertSkillInput): Promise<SkillDefinition>;
    delete(skillId: string): Promise<void>;
  };
  commands: {
    list(teamId?: string): Promise<SlashCommandDefinition[]>;
  };
  team: {
    list(): Promise<Team[]>;
    create(input: CreateTeamInput): Promise<TeamSnapshot>;
    update(teamId: string, patch: UpdateTeamInput): Promise<Team>;
    delete(teamId: string): Promise<void>;
    openInNewWindow(teamId: string): Promise<void>;
    dockToMainWindow(teamId: string): Promise<void>;
    listDetachedWindows(): Promise<string[]>;
  };
  agent: {
    create(teamId: string, input: CreateAgentInput): Promise<Agent>;
    update(agentId: string, patch: UpdateAgentInput): Promise<Agent>;
    delete(agentId: string): Promise<void>;
    pause(agentId: string): Promise<Agent>;
    resume(agentId: string): Promise<Agent>;
    cancel(agentId: string): Promise<void>;
    resetSession(agentId: string): Promise<Agent>;
  };
  chat: {
    getSnapshot(teamId: string): Promise<TeamSnapshot>;
    sendMessage(
      teamId: string,
      content: string,
      opts?: { clientMsgId?: string; interruptAgentId?: string; attachments?: MessageAttachment[] }
    ): Promise<Message>;
  };
  workspace: {
    getDiff(agentId: string): Promise<{ branch: string | null; diff: string; changedFiles: string[] }>;
  };
  approval: {
    decide(approvalId: string, approved: boolean, note?: string): Promise<ApprovalRequest>;
  };
  memory: {
    list(teamId: string, opts?: MemoryListOptions): Promise<MemoryEntry[]>;
    listPendingRevisions(teamId: string): Promise<MemoryRevision[]>;
    getHistory(memoryId: string): Promise<MemoryHistoryDetail | null>;
    create(teamId: string, input: CreateMemoryInput): Promise<MemoryEntry>;
    update(memoryId: string, input: UpdateMemoryInput): Promise<MemoryEntry>;
    verify(memoryId: string, opts?: { lock?: boolean }): Promise<MemoryEntry>;
    setStatus(
      memoryId: string,
      status: MemoryStatus,
      opts?: { reason?: string; resetAffectedAgentIds?: string[] }
    ): Promise<MemoryEntry>;
    setFlags(memoryId: string, flags: { pinned?: boolean; locked?: boolean }): Promise<MemoryEntry>;
    rollback(
      memoryId: string,
      targetRevisionId: string,
      opts?: { reason?: string; resetAffectedAgentIds?: string[] }
    ): Promise<MemoryEntry>;
    approveRevision(
      revisionId: string,
      edits?: ApproveMemoryRevisionEdits
    ): Promise<{ entry: MemoryEntry; revision: MemoryRevision }>;
    rejectRevision(revisionId: string, reviewNote?: string): Promise<MemoryRevision>;
    delete(memoryId: string): Promise<void>;
  };
  metrics: {
    getSummary(teamId: string): Promise<TeamMetricsSummary>;
  };
  logs: {
    listRuns(teamId: string, opts?: { agentId?: string; limit?: number }): Promise<ExecutionRun[]>;
    getRunDetail(runId: string): Promise<RunLogDetail | null>;
  };
  notifications: {
    listChannels(): Promise<NotificationChannel[]>;
    upsertChannel(input: UpsertNotificationChannelInput): Promise<NotificationChannel>;
    deleteChannel(channelId: string): Promise<void>;
    testChannel(channelId: string): Promise<{ ok: boolean; error?: string }>;
    listLogs(limit?: number): Promise<NotificationLog[]>;
  };
  voice: {
    getStatus(): Promise<VoiceStatus>;
    updateConfig(patch: Partial<VoiceConfig> & { apiKey?: string }): Promise<VoiceStatus>;
    pickModelDir(): Promise<string | null>;
    downloadModel(opts?: { source?: VoiceModelSource }): Promise<VoiceStatus>;
    cancelDownload(): Promise<void>;
    transcribe(input: VoiceTranscribeInput): Promise<VoiceTranscribeResult>;
    testConnection(): Promise<{ ok: boolean; message: string }>;
    requestMicPermission(): Promise<{ granted: boolean; status: string }>;
  };
  events: {
    subscribe(listener: (event: EngineStreamEvent) => void): () => void;
    onFocusMessage(listener: (payload: { teamId: string; messageId?: string; approvalId?: string }) => void): () => void;
  };
}
