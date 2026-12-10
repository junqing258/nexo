export type RuntimeKind = "codex" | "claude";

export type CoordinatorMode = "role_lead" | "dedicated_chief" | "manual_only";

export type AgentStatus = "idle" | "running" | "waiting" | "paused" | "error";

export type WaitingReason =
  | "waiting_for_fix"
  | "waiting_for_approval"
  | "waiting_for_dependency";

export type AccessMode = "read_only" | "read_write";

export type TaskStatus =
  | "queued"
  | "in_progress"
  | "waiting"
  | "completed"
  | "blocked"
  | "cancelled";

export type MemoryCategory =
  | "architecture_decision"
  | "api_contract"
  | "bug_postmortem"
  | "coding_standard"
  | "general";

export type MemoryStatus = "active" | "disabled" | "archived";

export type MemoryTrustLevel = "human_authored" | "human_verified" | "ai_unverified";

export type MemoryProposalKind =
  | "ai_create"
  | "ai_update"
  | "session_compaction"
  | "human_create"
  | "human_edit"
  | "rollback";

export type MemoryRevisionStatus =
  | "applied"
  | "pending"
  | "approved"
  | "approved_with_edits"
  | "rejected"
  | "superseded";

export type MemoryReviewMode = "auto_apply" | "review_required";

export interface TeamMemoryPolicy {
  reviewMode: MemoryReviewMode;
  lockHumanEdits: boolean;
  injectCorrectionNotice: boolean;
}

export type NotifyEventType =
  | "approval_required"
  | "guardrail_triggered"
  | "agent_escalated"
  | "task_completed"
  | "agent_error";

export interface ProviderProfile {
  id: string;                 // e.g. "cc-switch:<rawId>"
  rawId: string;
  source: "cc-switch" | "manual";
  runtime: RuntimeKind;
  name: string;
  category: string | null;
  isCurrent: boolean;
  baseUrl: string | null;
  defaultModel: string | null;
  hasCredentials: boolean;
}

export type SkillSource = "project" | "nexo" | "user";

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  filePath: string;
  dirPath: string;
  body?: string;
}

export type SlashCommandKind = "builtin" | "command" | "skill";

export type SlashCommandSource = "builtin" | "project" | "nexo" | "user";

export interface SlashCommandDefinition {
  name: string;
  description: string;
  kind: SlashCommandKind;
  source: SlashCommandSource;
  argumentHint?: string;
  filePath?: string;
  dirPath?: string;
  skillId?: string;
  body?: string;
}

export interface CcSwitchStatus {
  available: boolean;
  dbPath: string;
  providers: ProviderProfile[];
  error?: string;
}

export interface TeamBudgetPolicy {
  dailyUsdLimit: number;
  maxHops: number;
  maxPingPong: number;
}

export interface AgentBudgetConfig {
  maxTokensPerTask: number;
  maxTurnsPerTask: number;
  timeoutSeconds: number;
}

export interface Team {
  id: string;
  name: string;
  repoPath: string;
  defaultBranch: string;
  coordinatorMode: CoordinatorMode;
  coordinatorAgentId: string | null;
  budgetPolicy: TeamBudgetPolicy;
  memoryPolicy: TeamMemoryPolicy;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface AgentContextUsage {
  usedTokens: number;
  windowTokens: number;
  updatedAt: number;
}

export interface Agent {
  id: string;
  teamId: string;
  name: string;
  role: string;
  isCoordinator: boolean;
  avatarIcon: string;
  accentColor: string;
  systemPrompt: string;
  runtime: RuntimeKind;
  providerId: string | null;  // null | "cc-switch:active" | "cc-switch:<id>" | "nexo:manual"
  model: string | null;
  sessionId: string | null;
  lastReadSeq: number;
  status: AgentStatus;
  waitingReason: WaitingReason | null;
  waitingTaskId: string | null;
  worktreePath: string | null;
  worktreeBranch: string | null;
  accessMode: AccessMode;
  allowNativeSubagents: boolean;
  skills: string[];
  budgetConfig: AgentBudgetConfig;
  contextUsage?: AgentContextUsage | null;
  queueDepth?: number;
  createdAt: number;
  updatedAt: number;
}

export interface MessageToolStep {
  callId: string;
  toolName: string;
  argsSummary: string;
  outputSummary?: string;
  ok?: boolean;
}

export type AttachmentKind = "image" | "text" | "binary";

export interface MessageAttachment {
  id: string;
  name: string;
  path: string;
  size: number;
  mimeType: string;
  kind: AttachmentKind;
}

export interface MessageMemoryEvent {
  action: "applied" | "pending_review";
  memoryId: string | null;
  revisionId: string;
  title: string;
  category: MemoryCategory;
  version?: number;
}

export interface MessageRecalledMemory {
  memoryId: string;
  title: string;
  category: MemoryCategory;
  version: number;
  trustLevel: MemoryTrustLevel;
}

export interface MessageMetadata {
  thinking?: string;
  toolSteps?: MessageToolStep[];
  attachments?: MessageAttachment[];
  branch?: string;
  commitSha?: string;
  approvalId?: string;
  guardrailType?: string;
  escalateOptions?: string[];
  memoryEvents?: MessageMemoryEvent[];
  recalledMemories?: MessageRecalledMemory[];
  slashCommand?: {
    name: string;
    kind: SlashCommandKind;
    args?: string;
  };
}

export interface Message {
  id: string;
  teamId: string;
  seq: number;
  clientMsgId: string | null;
  senderType: "human" | "agent" | "system";
  senderAgentId: string | null;
  content: string;
  mentions: string[];
  taskId: string | null;
  metadata: MessageMetadata;
  createdAt: number;
}

export interface Task {
  id: string;
  teamId: string;
  rootRequestId: string;
  parentTaskId: string | null;
  creatorType: "human" | "agent";
  creatorAgentId: string | null;
  assigneeAgentId: string;
  title: string;
  description: string;
  acceptanceCriteria: string | null;
  status: TaskStatus;
  blocksCreator: boolean;
  hopCount: number;
  pingPongCount: number;
  sourceBranch: string | null;
  outputBranch: string | null;
  outputCommitSha: string | null;
  resultSummary: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ExecutionRun {
  id: string;
  teamId: string;
  agentId: string;
  taskId: string | null;
  runtime: RuntimeKind;
  runtimeSessionId: string | null;
  status: "running" | "completed" | "failed" | "cancelled" | "timeout";
  inputTokens: number;
  outputTokens: number;
  contextUsedTokens?: number | null;
  contextWindowTokens?: number | null;
  costUsd: number;
  durationMs: number | null;
  errorSummary: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface SessionLogEntry {
  lineNumber: number;
  timestamp: string | null;
  kind: "meta" | "message" | "tool_call" | "tool_result" | "error" | "event";
  title: string;
  detail: string;
  ok?: boolean;
}

export interface RunLogDetail {
  run: ExecutionRun;
  agentName: string;
  logFilePath: string | null;
  entries: SessionLogEntry[];
  messageToolSteps: MessageToolStep[];
}

export interface MemoryEntry {
  id: string;
  teamId: string;
  category: MemoryCategory;
  title: string;
  content: string;
  status: MemoryStatus;
  trustLevel: MemoryTrustLevel;
  pinned: boolean;
  locked: boolean;
  authorType: "human" | "agent";
  authorAgentId: string | null;
  activeRevisionId: string | null;
  version: number;
  lastVerifiedAt: number | null;
  hitCount: number;
  lastRecalledAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryRevision {
  id: string;
  teamId: string;
  memoryId: string | null;
  revisionNo: number | null;
  proposalKind: MemoryProposalKind;
  status: MemoryRevisionStatus;
  baseVersion: number | null;
  category: MemoryCategory;
  title: string;
  content: string;
  changeSummary: string | null;
  proposerType: "human" | "agent" | "system";
  proposerAgentId: string | null;
  sourceRunId: string | null;
  sourceTaskId: string | null;
  sourceMessageId: string | null;
  reviewNote: string | null;
  reviewedAt: number | null;
  createdAt: number;
}

export interface MemoryRecallSummary {
  id: number;
  memoryId: string;
  memoryVersion: number;
  agentId: string;
  runId: string;
  channel: "context_builder" | "mcp_read";
  createdAt: number;
}

export interface MemoryHistoryDetail {
  entry: MemoryEntry;
  revisions: MemoryRevision[];
  recentRecalls: MemoryRecallSummary[];
  affectedAgentIds: string[];
}

export interface MemoryWriteResult {
  applied: boolean;
  status: "applied" | "pending_review";
  entry: MemoryEntry | null;
  revision: MemoryRevision;
}

export interface ApprovalRequest {
  id: string;
  teamId: string;
  agentId: string;
  taskId: string | null;
  runId: string;
  actionType: "shell_exec" | "file_write" | "git_push" | "external_api" | "custom";
  title: string;
  payload: Record<string, unknown>;
  status: "pending" | "approved" | "rejected" | "expired";
  decisionNote: string | null;
  createdAt: number;
  decidedAt: number | null;
}

export interface NotificationChannelConfig {
  url?: string;
  method?: "POST" | "PUT";
  customHeaders?: Record<string, string>;
  onlyWhenUnfocused?: boolean;
  onlyWhenIdleSeconds?: number;
  redactBody?: boolean;
  ntfyTags?: Partial<Record<NotifyEventType, string>>;
  hmacSecretRef?: string;
}

export interface NotificationChannel {
  id: string;
  name: string;
  type: "native" | "ntfy" | "webhook";
  enabled: boolean;
  events: NotifyEventType[];
  config: NotificationChannelConfig;
  secretKeyRef: string | null;
  lastStatus: "ok" | "failed" | null;
  lastError: string | null;
  lastSentAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface NotificationLog {
  id: number;
  channelId: string;
  eventType: NotifyEventType;
  teamId: string | null;
  title: string;
  ok: boolean;
  httpStatus: number | null;
  errorMessage: string | null;
  createdAt: number;
}

export interface NexoNotificationEvent {
  eventType: NotifyEventType;
  severity: "high" | "normal";
  teamId: string;
  teamName: string;
  agentId?: string;
  agentName?: string;
  title: string;
  body: string;
  targetMessageId?: string;
  approvalId?: string;
  timestamp: string;
}

export interface TeamMetricsSummary {
  totalRuns: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  byAgent: Array<{
    agentId: string;
    agentName: string;
    runtime: RuntimeKind;
    runs: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
  }>;
}

export type VoiceEngineMode = "local" | "api";

export type VoiceLanguage = "auto" | "zh" | "en" | "ja" | "ko" | "yue";

export type VoiceApiPreset = "siliconflow" | "funasr_fastapi" | "openai_compatible";

export type VoiceModelSource = "github" | "hf_mirror";

export interface VoiceConfig {
  mode: VoiceEngineMode;
  language: VoiceLanguage;
  useItn: boolean;
  inputDeviceId: string | null;
  localModelDir: string | null;
  localThreads: number;
  modelSource: VoiceModelSource;
  apiPreset: VoiceApiPreset;
  apiEndpoint: string;
  apiModel: string;
}

export interface VoiceModelDownloadProgress {
  status: "idle" | "downloading" | "extracting" | "completed" | "error" | "cancelled";
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  message?: string;
}

export interface VoiceStatus {
  config: VoiceConfig;
  defaultModelDir: string;
  resolvedModelDir: string;
  localModelReady: boolean;
  localModelFile: string | null;
  localRuntimeAvailable: boolean;
  localRuntimeError?: string | null;
  hasApiKey: boolean;
  ready: boolean;
  download: VoiceModelDownloadProgress;
}

export interface VoiceTranscribeInput {
  wavBase64: string;
  sampleRate?: number;
  language?: VoiceLanguage;
}

export interface VoiceTranscribeResult {
  text: string;
  rawText?: string;
  language?: string;
  emotion?: string;
  event?: string;
  durationMs: number;
  mode: VoiceEngineMode;
}

export const STATUS_LABEL_MAP: Record<AgentStatus, string> = {
  idle: "候命",
  running: "执行中",
  waiting: "等待中",
  paused: "已暂停",
  error: "异常",
};

export const WAITING_REASON_LABEL_MAP: Record<WaitingReason, string> = {
  waiting_for_fix: "等待修复",
  waiting_for_approval: "等待审批",
  waiting_for_dependency: "等待依赖",
};

export function getAgentStatusLabel(agent: Pick<Agent, "status" | "waitingReason">): string {
  if (agent.status === "waiting" && agent.waitingReason) {
    return WAITING_REASON_LABEL_MAP[agent.waitingReason];
  }
  return STATUS_LABEL_MAP[agent.status];
}

/**
 * Fallback context window size (in tokens) when the runtime does not report an exact limit.
 */
export function estimateModelContextWindow(runtime: RuntimeKind, model?: string | null): number {
  const m = (model ?? "").trim().toLowerCase();
  if (m) {
    if (/\[1m\]|\b1m\b|1000k/.test(m)) return 1_000_000;
    if (m.includes("gpt-4.1")) return 1_047_576;
    if (m.includes("gpt-5") || m.includes("codex")) return 258_400;
    if (m.includes("gpt-4o")) return 128_000;
    if (m.includes("o1") || m.includes("o3") || m.includes("o4")) return 200_000;
    if (m.includes("claude")) return 200_000;
  }
  return runtime === "codex" ? 258_400 : 200_000;
}

export function getContextUsagePercent(usage: Pick<AgentContextUsage, "usedTokens" | "windowTokens"> | null | undefined): number | null {
  if (!usage || !Number.isFinite(usage.usedTokens) || !Number.isFinite(usage.windowTokens) || usage.windowTokens <= 0) {
    return null;
  }
  return Math.max(0, Math.min(100, Math.round((usage.usedTokens / usage.windowTokens) * 100)));
}

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) {
    const val = tokens / 1_000_000;
    return `${val >= 10 ? val.toFixed(0) : val.toFixed(val % 1 === 0 ? 0 : 1)}M`;
  }
  if (tokens >= 1_000) {
    const val = tokens / 1_000;
    return `${val >= 100 ? Math.round(val) : val.toFixed(val % 1 === 0 ? 0 : 1)}k`;
  }
  return String(Math.round(tokens));
}
