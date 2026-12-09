import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  Agent,
  AgentBudgetConfig,
  AgentContextUsage,
  AgentStatus,
  ApprovalRequest,
  CoordinatorMode,
  CreateAgentInput,
  ExecutionRun,
  MemoryCategory,
  MemoryEntry,
  Message,
  MessageMetadata,
  NotificationChannel,
  NotificationChannelConfig,
  NotificationLog,
  NotifyEventType,
  RuntimeKind,
  Task,
  TaskStatus,
  Team,
  TeamBudgetPolicy,
  TeamMetricsSummary,
  UpdateAgentInput,
  UpdateTeamInput,
  UpsertNotificationChannelInput,
  WaitingReason,
} from "@nexo/shared";
import { INITIAL_SCHEMA_SQL } from "./schema.js";

export interface QueueEventRow {
  id: number;
  teamId: string;
  agentId: string;
  eventType: "human_message" | "task_assigned" | "task_callback" | "escalation";
  priority: number;
  payload: Record<string, unknown>;
  status: "pending" | "processing" | "done" | "failed" | "cancelled";
  attempts: number;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

const DEFAULT_BUDGET_POLICY: TeamBudgetPolicy = {
  dailyUsdLimit: 20,
  maxHops: 10,
  maxPingPong: 3,
};

const DEFAULT_AGENT_BUDGET: AgentBudgetConfig = {
  maxTokensPerTask: 200_000,
  maxTurnsPerTask: 30,
  timeoutSeconds: 600,
};

const ALL_NOTIFY_EVENTS: NotifyEventType[] = [
  "approval_required",
  "guardrail_triggered",
  "agent_escalated",
  "task_completed",
  "agent_error",
];

type SqlRow = Record<string, unknown>;

export class NexoDatabase {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(INITIAL_SCHEMA_SQL);
    this.runMigrations();
    this.ensureDefaultNativeNotificationChannel();
  }

  private runMigrations(): void {
    const agentCols = this.db.prepare("PRAGMA table_info(agents)").all() as SqlRow[];
    if (!agentCols.some((c) => c.name === "provider_id")) {
      this.db.exec("ALTER TABLE agents ADD COLUMN provider_id TEXT NULL");
    }
    if (!agentCols.some((c) => c.name === "allow_native_subagents")) {
      this.db.exec("ALTER TABLE agents ADD COLUMN allow_native_subagents INTEGER NOT NULL DEFAULT 0");
    }
    if (!agentCols.some((c) => c.name === "context_used_tokens")) {
      this.db.exec("ALTER TABLE agents ADD COLUMN context_used_tokens INTEGER NULL");
    }
    if (!agentCols.some((c) => c.name === "context_window_tokens")) {
      this.db.exec("ALTER TABLE agents ADD COLUMN context_window_tokens INTEGER NULL");
    }
    if (!agentCols.some((c) => c.name === "context_updated_at")) {
      this.db.exec("ALTER TABLE agents ADD COLUMN context_updated_at INTEGER NULL");
    }

    const runCols = this.db.prepare("PRAGMA table_info(execution_runs)").all() as SqlRow[];
    if (!runCols.some((c) => c.name === "context_used_tokens")) {
      this.db.exec("ALTER TABLE execution_runs ADD COLUMN context_used_tokens INTEGER NULL");
    }
    if (!runCols.some((c) => c.name === "context_window_tokens")) {
      this.db.exec("ALTER TABLE execution_runs ADD COLUMN context_window_tokens INTEGER NULL");
    }
  }

  close(): void {
    this.db.close();
  }

  private ensureDefaultNativeNotificationChannel(): void {
    const existing = this.db
      .prepare("SELECT id FROM notification_channels WHERE type = 'native' LIMIT 1")
      .get() as SqlRow | undefined;
    if (!existing) {
      const now = Date.now();
      this.db
        .prepare(
          `INSERT INTO notification_channels
           (id, name, type, enabled, events_json, config_json, secret_key_ref, created_at, updated_at)
           VALUES (?, ?, 'native', 1, ?, ?, NULL, ?, ?)`
        )
        .run(
          "native-default",
          "Electron 原生桌面通知",
          JSON.stringify(ALL_NOTIFY_EVENTS),
          JSON.stringify({ onlyWhenUnfocused: true, redactBody: true }),
          now,
          now
        );
    }
  }

  /** Reset any stale running states left behind after an unclean app exit. */
  recoverFromUncleanShutdown(): void {
    const now = Date.now();
    this.db
      .prepare("UPDATE agents SET status = 'idle', updated_at = ? WHERE status = 'running'")
      .run(now);
    this.db
      .prepare("UPDATE agent_queue_events SET status = 'pending', updated_at = ? WHERE status = 'processing'")
      .run(now);
    this.db
      .prepare(
        "UPDATE execution_runs SET status = 'cancelled', error_summary = 'Interrupted by app restart', finished_at = ? WHERE status = 'running'"
      )
      .run(now);
  }

  // ==================== TEAMS ====================

  listTeams(): Team[] {
    const rows = this.db
      .prepare("SELECT * FROM teams WHERE archived_at IS NULL ORDER BY created_at DESC")
      .all() as SqlRow[];
    return rows.map(mapTeam);
  }

  getTeam(teamId: string): Team | null {
    const row = this.db.prepare("SELECT * FROM teams WHERE id = ?").get(teamId) as SqlRow | undefined;
    return row ? mapTeam(row) : null;
  }

  createTeam(input: {
    name: string;
    repoPath: string;
    defaultBranch?: string;
    coordinatorMode?: CoordinatorMode;
  }): Team {
    const now = Date.now();
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO teams
         (id, name, repo_path, default_branch, coordinator_mode, coordinator_agent_id, budget_policy_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.repoPath,
        input.defaultBranch ?? "main",
        input.coordinatorMode ?? "role_lead",
        JSON.stringify(DEFAULT_BUDGET_POLICY),
        now,
        now
      );
    return this.getTeam(id)!;
  }

  updateTeam(teamId: string, patch: UpdateTeamInput): Team {
    const current = this.getTeam(teamId);
    if (!current) throw new Error(`Team not found: ${teamId}`);
    const now = Date.now();
    const nextBudget: TeamBudgetPolicy = {
      ...current.budgetPolicy,
      ...(patch.budgetPolicy ?? {}),
    };
    const nextCoordId =
      patch.coordinatorAgentId !== undefined ? patch.coordinatorAgentId : current.coordinatorAgentId;
    const nextCoordMode = patch.coordinatorMode ?? current.coordinatorMode;

    this.db
      .prepare(
        `UPDATE teams
         SET name = ?, coordinator_mode = ?, coordinator_agent_id = ?, budget_policy_json = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? current.name,
        nextCoordMode,
        nextCoordId,
        JSON.stringify(nextBudget),
        now,
        teamId
      );

    if (patch.coordinatorAgentId !== undefined) {
      this.db.prepare("UPDATE agents SET is_coordinator = 0, updated_at = ? WHERE team_id = ?").run(now, teamId);
      if (patch.coordinatorAgentId) {
        this.db
          .prepare("UPDATE agents SET is_coordinator = 1, updated_at = ? WHERE id = ? AND team_id = ?")
          .run(now, patch.coordinatorAgentId, teamId);
      }
    }

    return this.getTeam(teamId)!;
  }

  deleteTeam(teamId: string): void {
    this.db.prepare("DELETE FROM teams WHERE id = ?").run(teamId);
  }

  // ==================== AGENTS ====================

  listAgents(teamId: string): Agent[] {
    const rows = this.db
      .prepare(
        `SELECT a.*,
          (SELECT COUNT(*) FROM agent_queue_events q WHERE q.agent_id = a.id AND q.status = 'pending') AS queue_depth
         FROM agents a
         WHERE a.team_id = ?
         ORDER BY a.created_at ASC`
      )
      .all(teamId) as SqlRow[];
    return rows.map(mapAgent);
  }

  getAgent(agentId: string): Agent | null {
    const row = this.db
      .prepare(
        `SELECT a.*,
          (SELECT COUNT(*) FROM agent_queue_events q WHERE q.agent_id = a.id AND q.status = 'pending') AS queue_depth
         FROM agents a WHERE a.id = ?`
      )
      .get(agentId) as SqlRow | undefined;
    return row ? mapAgent(row) : null;
  }

  createAgent(teamId: string, input: CreateAgentInput): Agent {
    const name = input.name.trim();
    const role = input.role.trim();
    if (!name) throw new Error("Agent 名称不能为空");
    if (!role) throw new Error("Agent 角色标识不能为空");

    const dup = this.db
      .prepare("SELECT id FROM agents WHERE team_id = ? AND name = ? LIMIT 1")
      .get(teamId, name) as SqlRow | undefined;
    if (dup) {
      throw new Error(`团队中已存在名为「${name}」的 Agent`);
    }

    const now = Date.now();
    const id = crypto.randomUUID();
    const isCoord = Boolean(input.isCoordinator);

    if (isCoord) {
      this.db.prepare("UPDATE agents SET is_coordinator = 0, updated_at = ? WHERE team_id = ?").run(now, teamId);
    }

    this.db
      .prepare(
        `INSERT INTO agents
         (id, team_id, name, role, is_coordinator, avatar_icon, accent_color, system_prompt, runtime, provider_id, model,
          access_mode, allow_native_subagents, skills_json, budget_config_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        teamId,
        name,
        role,
        isCoord ? 1 : 0,
        input.avatarIcon ?? "bot",
        input.accentColor ?? (input.runtime === "claude" ? "#d97706" : "#22c55e"),
        input.systemPrompt,
        input.runtime,
        input.providerId ?? "cc-switch:active",
        input.model ?? null,
        input.accessMode ?? (input.runtime === "codex" ? "read_write" : "read_only"),
        input.allowNativeSubagents !== undefined
          ? input.allowNativeSubagents
            ? 1
            : 0
          : isCoord
            ? 0
            : 1,
        JSON.stringify(input.skills ?? []),
        JSON.stringify(DEFAULT_AGENT_BUDGET),
        now,
        now
      );

    if (isCoord) {
      this.db
        .prepare("UPDATE teams SET coordinator_agent_id = ?, updated_at = ? WHERE id = ?")
        .run(id, now, teamId);
    }

    return this.getAgent(id)!;
  }

  updateAgent(agentId: string, patch: UpdateAgentInput): Agent {
    const current = this.getAgent(agentId);
    if (!current) throw new Error(`Agent not found: ${agentId}`);

    const nextName = patch.name !== undefined ? patch.name.trim() : current.name;
    const nextRole = patch.role !== undefined ? patch.role.trim() : current.role;
    if (!nextName) throw new Error("Agent 名称不能为空");
    if (!nextRole) throw new Error("Agent 角色标识不能为空");

    if (nextName !== current.name) {
      const dup = this.db
        .prepare("SELECT id FROM agents WHERE team_id = ? AND name = ? AND id != ? LIMIT 1")
        .get(current.teamId, nextName, agentId) as SqlRow | undefined;
      if (dup) {
        throw new Error(`团队中已存在名为「${nextName}」的 Agent`);
      }
    }

    const now = Date.now();

    if (patch.isCoordinator === true) {
      this.db
        .prepare("UPDATE agents SET is_coordinator = 0, updated_at = ? WHERE team_id = ?")
        .run(now, current.teamId);
      this.db
        .prepare("UPDATE teams SET coordinator_agent_id = ?, updated_at = ? WHERE id = ?")
        .run(agentId, now, current.teamId);
    } else if (patch.isCoordinator === false && current.isCoordinator) {
      this.db
        .prepare(
          "UPDATE teams SET coordinator_agent_id = NULL, updated_at = ? WHERE id = ? AND coordinator_agent_id = ?"
        )
        .run(now, current.teamId, agentId);
    }

    const runtimeChanged = patch.runtime !== undefined && patch.runtime !== current.runtime;

    this.db
      .prepare(
        `UPDATE agents
         SET name = ?, role = ?, is_coordinator = ?, avatar_icon = ?, accent_color = ?, system_prompt = ?,
             runtime = ?, provider_id = ?, model = ?, session_id = ?, access_mode = ?,
             allow_native_subagents = ?, skills_json = ?,
             context_used_tokens = CASE WHEN ? THEN NULL ELSE context_used_tokens END,
             context_window_tokens = CASE WHEN ? THEN NULL ELSE context_window_tokens END,
             context_updated_at = CASE WHEN ? THEN NULL ELSE context_updated_at END,
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextName,
        nextRole,
        patch.isCoordinator !== undefined ? (patch.isCoordinator ? 1 : 0) : current.isCoordinator ? 1 : 0,
        patch.avatarIcon ?? current.avatarIcon,
        patch.accentColor ?? current.accentColor,
        patch.systemPrompt ?? current.systemPrompt,
        patch.runtime ?? current.runtime,
        patch.providerId !== undefined ? patch.providerId : current.providerId,
        patch.model !== undefined ? patch.model : current.model,
        runtimeChanged ? null : current.sessionId,
        patch.accessMode ?? current.accessMode,
        patch.allowNativeSubagents !== undefined
          ? patch.allowNativeSubagents
            ? 1
            : 0
          : current.allowNativeSubagents
            ? 1
            : 0,
        JSON.stringify(patch.skills ?? current.skills),
        runtimeChanged ? 1 : 0,
        runtimeChanged ? 1 : 0,
        runtimeChanged ? 1 : 0,
        now,
        agentId
      );

    return this.getAgent(agentId)!;
  }

  deleteAgent(agentId: string): Agent {
    const current = this.getAgent(agentId);
    if (!current) throw new Error(`Agent not found: ${agentId}`);
    const now = Date.now();

    // Unblock any peer agents waiting on tasks owned by the agent being deleted
    this.db
      .prepare(
        `UPDATE agents
         SET status = 'idle', waiting_reason = NULL, waiting_task_id = NULL, updated_at = ?
         WHERE team_id = ?
           AND id != ?
           AND waiting_task_id IN (SELECT id FROM tasks WHERE assignee_agent_id = ?)`
      )
      .run(now, current.teamId, agentId, agentId);

    // Clear team coordinator reference if this agent was the coordinator
    this.db
      .prepare(
        "UPDATE teams SET coordinator_agent_id = NULL, updated_at = ? WHERE id = ? AND coordinator_agent_id = ?"
      )
      .run(now, current.teamId, agentId);

    this.db.prepare("DELETE FROM agents WHERE id = ?").run(agentId);
    return current;
  }

  updateAgentState(
    agentId: string,
    status: AgentStatus,
    waitingReason: WaitingReason | null = null,
    waitingTaskId: string | null = null
  ): Agent {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE agents
         SET status = ?, waiting_reason = ?, waiting_task_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(status, waitingReason, waitingTaskId, now, agentId);
    return this.getAgent(agentId)!;
  }

  updateAgentSession(agentId: string, sessionId: string | null): Agent {
    const now = Date.now();
    if (sessionId === null) {
      this.db
        .prepare(
          `UPDATE agents
           SET session_id = NULL, context_used_tokens = NULL, context_window_tokens = NULL, context_updated_at = NULL, updated_at = ?
           WHERE id = ?`
        )
        .run(now, agentId);
    } else {
      this.db
        .prepare("UPDATE agents SET session_id = ?, updated_at = ? WHERE id = ?")
        .run(sessionId, now, agentId);
    }
    return this.getAgent(agentId)!;
  }

  updateAgentContextUsage(agentId: string, usage: AgentContextUsage | null): Agent {
    const now = Date.now();
    if (usage === null) {
      this.db
        .prepare(
          `UPDATE agents
           SET context_used_tokens = NULL, context_window_tokens = NULL, context_updated_at = NULL, updated_at = ?
           WHERE id = ?`
        )
        .run(now, agentId);
    } else {
      this.db
        .prepare(
          `UPDATE agents
           SET context_used_tokens = ?, context_window_tokens = ?, context_updated_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(usage.usedTokens, usage.windowTokens, usage.updatedAt, now, agentId);
    }
    return this.getAgent(agentId)!;
  }

  updateAgentLastReadSeq(agentId: string, seq: number): void {
    this.db
      .prepare("UPDATE agents SET last_read_seq = MAX(last_read_seq, ?), updated_at = ? WHERE id = ?")
      .run(seq, Date.now(), agentId);
  }

  updateAgentWorktree(agentId: string, worktreePath: string, worktreeBranch: string): Agent {
    this.db
      .prepare("UPDATE agents SET worktree_path = ?, worktree_branch = ?, updated_at = ? WHERE id = ?")
      .run(worktreePath, worktreeBranch, Date.now(), agentId);
    return this.getAgent(agentId)!;
  }

  // ==================== MESSAGES ====================

  listMessages(teamId: string, opts?: { afterSeq?: number; limit?: number }): Message[] {
    if (opts?.afterSeq !== undefined) {
      const rows = this.db
        .prepare(
          "SELECT * FROM messages WHERE team_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?"
        )
        .all(teamId, opts.afterSeq, opts.limit ?? 200) as SqlRow[];
      return rows.map(mapMessage);
    }
    const rows = this.db
      .prepare("SELECT * FROM messages WHERE team_id = ? ORDER BY seq ASC LIMIT ?")
      .all(teamId, opts?.limit ?? 200) as SqlRow[];
    return rows.map(mapMessage);
  }

  appendMessage(input: {
    teamId: string;
    clientMsgId?: string | null;
    senderType: "human" | "agent" | "system";
    senderAgentId?: string | null;
    content: string;
    mentions?: string[];
    taskId?: string | null;
    metadata?: MessageMetadata;
  }): Message {
    if (input.clientMsgId) {
      const dup = this.db
        .prepare("SELECT * FROM messages WHERE team_id = ? AND client_msg_id = ?")
        .get(input.teamId, input.clientMsgId) as SqlRow | undefined;
      if (dup) return mapMessage(dup);
    }

    const row = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE team_id = ?")
      .get(input.teamId) as SqlRow;
    const nextSeq = Number(row.max_seq ?? 0) + 1;
    const id = crypto.randomUUID();
    const now = Date.now();

    this.db
      .prepare(
        `INSERT INTO messages
         (id, team_id, seq, client_msg_id, sender_type, sender_agent_id, content, mentions_json, task_id, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.teamId,
        nextSeq,
        input.clientMsgId ?? null,
        input.senderType,
        input.senderAgentId ?? null,
        input.content,
        JSON.stringify(input.mentions ?? []),
        input.taskId ?? null,
        JSON.stringify(input.metadata ?? {}),
        now
      );

    const created = this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as SqlRow;
    return mapMessage(created);
  }

  // ==================== TASKS ====================

  listTasks(teamId: string): Task[] {
    const rows = this.db
      .prepare("SELECT * FROM tasks WHERE team_id = ? ORDER BY created_at DESC LIMIT 200")
      .all(teamId) as SqlRow[];
    return rows.map(mapTask);
  }

  getTask(taskId: string): Task | null {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as SqlRow | undefined;
    return row ? mapTask(row) : null;
  }

  countPingPong(rootRequestId: string, agentA: string, agentB: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM tasks
         WHERE root_request_id = ?
           AND ((creator_agent_id = ? AND assignee_agent_id = ?)
             OR (creator_agent_id = ? AND assignee_agent_id = ?))`
      )
      .get(rootRequestId, agentA, agentB, agentB, agentA) as SqlRow;
    return Number(row.cnt ?? 0);
  }

  createTask(input: {
    teamId: string;
    rootRequestId: string;
    parentTaskId?: string | null;
    creatorType: "human" | "agent";
    creatorAgentId?: string | null;
    assigneeAgentId: string;
    title: string;
    description: string;
    acceptanceCriteria?: string | null;
    blocksCreator?: boolean;
    hopCount?: number;
    pingPongCount?: number;
    sourceBranch?: string | null;
  }): Task {
    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO tasks
         (id, team_id, root_request_id, parent_task_id, creator_type, creator_agent_id, assignee_agent_id,
          title, description, acceptance_criteria, status, blocks_creator, hop_count, ping_pong_count,
          source_branch, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.teamId,
        input.rootRequestId,
        input.parentTaskId ?? null,
        input.creatorType,
        input.creatorAgentId ?? null,
        input.assigneeAgentId,
        input.title,
        input.description,
        input.acceptanceCriteria ?? null,
        input.blocksCreator ? 1 : 0,
        input.hopCount ?? 0,
        input.pingPongCount ?? 0,
        input.sourceBranch ?? null,
        now,
        now
      );
    return this.getTask(id)!;
  }

  updateTask(
    taskId: string,
    patch: {
      status?: TaskStatus;
      outputBranch?: string | null;
      outputCommitSha?: string | null;
      resultSummary?: string | null;
    }
  ): Task {
    const current = this.getTask(taskId);
    if (!current) throw new Error(`Task not found: ${taskId}`);
    this.db
      .prepare(
        `UPDATE tasks
         SET status = ?, output_branch = ?, output_commit_sha = ?, result_summary = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.status ?? current.status,
        patch.outputBranch !== undefined ? patch.outputBranch : current.outputBranch,
        patch.outputCommitSha !== undefined ? patch.outputCommitSha : current.outputCommitSha,
        patch.resultSummary !== undefined ? patch.resultSummary : current.resultSummary,
        Date.now(),
        taskId
      );
    return this.getTask(taskId)!;
  }

  // ==================== PERSISTENT QUEUE ====================

  enqueueAgentEvent(input: {
    teamId: string;
    agentId: string;
    eventType: QueueEventRow["eventType"];
    priority?: number;
    payload: Record<string, unknown>;
  }): QueueEventRow {
    const now = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO agent_queue_events
         (team_id, agent_id, event_type, priority, payload_json, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)`
      )
      .run(
        input.teamId,
        input.agentId,
        input.eventType,
        input.priority ?? 10,
        JSON.stringify(input.payload),
        now,
        now
      );
    const row = this.db
      .prepare("SELECT * FROM agent_queue_events WHERE id = ?")
      .get(Number(res.lastInsertRowid)) as SqlRow;
    return mapQueueEvent(row);
  }

  claimNextQueueEvent(agentId: string): QueueEventRow | null {
    const row = this.db
      .prepare(
        `SELECT * FROM agent_queue_events
         WHERE agent_id = ? AND status = 'pending'
         ORDER BY priority DESC, id ASC
         LIMIT 1`
      )
      .get(agentId) as SqlRow | undefined;
    if (!row) return null;

    const now = Date.now();
    this.db
      .prepare(
        "UPDATE agent_queue_events SET status = 'processing', attempts = attempts + 1, updated_at = ? WHERE id = ?"
      )
      .run(now, Number(row.id));

    const updated = this.db
      .prepare("SELECT * FROM agent_queue_events WHERE id = ?")
      .get(Number(row.id)) as SqlRow;
    return mapQueueEvent(updated);
  }

  completeQueueEvent(
    eventId: number,
    status: "done" | "failed" | "cancelled",
    errorMessage?: string
  ): void {
    this.db
      .prepare("UPDATE agent_queue_events SET status = ?, error_message = ?, updated_at = ? WHERE id = ?")
      .run(status, errorMessage ?? null, Date.now(), eventId);
  }

  getQueueDepth(agentId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM agent_queue_events WHERE agent_id = ? AND status = 'pending'")
      .get(agentId) as SqlRow;
    return Number(row.cnt ?? 0);
  }

  // ==================== EXECUTION RUNS & METRICS ====================

  createExecutionRun(input: {
    id?: string;
    teamId: string;
    agentId: string;
    taskId?: string | null;
    runtime: RuntimeKind;
    runtimeSessionId?: string | null;
  }): ExecutionRun {
    const id = input.id ?? crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO execution_runs
         (id, team_id, agent_id, task_id, runtime, runtime_session_id, status, started_at)
         VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`
      )
      .run(id, input.teamId, input.agentId, input.taskId ?? null, input.runtime, input.runtimeSessionId ?? null, now);
    const row = this.db.prepare("SELECT * FROM execution_runs WHERE id = ?").get(id) as SqlRow;
    return mapRun(row);
  }

  finishExecutionRun(
    runId: string,
    patch: {
      status: ExecutionRun["status"];
      runtimeSessionId?: string | null;
      inputTokens?: number;
      outputTokens?: number;
      contextUsedTokens?: number | null;
      contextWindowTokens?: number | null;
      costUsd?: number;
      errorSummary?: string | null;
    }
  ): void {
    const current = this.db.prepare("SELECT started_at FROM execution_runs WHERE id = ?").get(runId) as
      | SqlRow
      | undefined;
    const now = Date.now();
    const durationMs = current ? now - Number(current.started_at) : null;
    this.db
      .prepare(
        `UPDATE execution_runs
         SET status = ?, runtime_session_id = COALESCE(?, runtime_session_id),
             input_tokens = COALESCE(?, input_tokens), output_tokens = COALESCE(?, output_tokens),
             context_used_tokens = COALESCE(?, context_used_tokens),
             context_window_tokens = COALESCE(?, context_window_tokens),
             cost_usd = COALESCE(?, cost_usd), error_summary = ?, duration_ms = ?, finished_at = ?
         WHERE id = ?`
      )
      .run(
        patch.status,
        patch.runtimeSessionId ?? null,
        patch.inputTokens ?? null,
        patch.outputTokens ?? null,
        patch.contextUsedTokens ?? null,
        patch.contextWindowTokens ?? null,
        patch.costUsd ?? null,
        patch.errorSummary ?? null,
        durationMs,
        now,
        runId
      );
  }

  getTeamDailySpentUsd(teamId: string): number {
    const dayStart = Date.now() - 24 * 60 * 60 * 1000;
    const row = this.db
      .prepare("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM execution_runs WHERE team_id = ? AND started_at >= ?")
      .get(teamId, dayStart) as SqlRow;
    return Number(row.total ?? 0);
  }

  getExecutionRun(runId: string): ExecutionRun | null {
    const row = this.db.prepare("SELECT * FROM execution_runs WHERE id = ?").get(runId) as SqlRow | undefined;
    return row ? mapRun(row) : null;
  }

  listExecutionRuns(teamId: string, opts?: { agentId?: string; limit?: number }): ExecutionRun[] {
    const limit = opts?.limit ?? 50;
    if (opts?.agentId) {
      const rows = this.db
        .prepare(
          "SELECT * FROM execution_runs WHERE team_id = ? AND agent_id = ? ORDER BY started_at DESC LIMIT ?"
        )
        .all(teamId, opts.agentId, limit) as SqlRow[];
      return rows.map(mapRun);
    }
    const rows = this.db
      .prepare("SELECT * FROM execution_runs WHERE team_id = ? ORDER BY started_at DESC LIMIT ?")
      .all(teamId, limit) as SqlRow[];
    return rows.map(mapRun);
  }

  getTeamMetricsSummary(teamId: string): TeamMetricsSummary {
    const agg = this.db
      .prepare(
        `SELECT COUNT(*) AS runs,
                COALESCE(SUM(input_tokens), 0) AS in_tok,
                COALESCE(SUM(output_tokens), 0) AS out_tok,
                COALESCE(SUM(cost_usd), 0) AS cost
         FROM execution_runs WHERE team_id = ?`
      )
      .get(teamId) as SqlRow;

    const byAgentRows = this.db
      .prepare(
        `SELECT a.id AS agent_id, a.name AS agent_name, a.runtime AS runtime,
                COUNT(r.id) AS runs,
                COALESCE(SUM(r.input_tokens), 0) AS in_tok,
                COALESCE(SUM(r.output_tokens), 0) AS out_tok,
                COALESCE(SUM(r.cost_usd), 0) AS cost
         FROM agents a
         LEFT JOIN execution_runs r ON r.agent_id = a.id
         WHERE a.team_id = ?
         GROUP BY a.id
         ORDER BY a.created_at ASC`
      )
      .all(teamId) as SqlRow[];

    return {
      totalRuns: Number(agg.runs ?? 0),
      totalInputTokens: Number(agg.in_tok ?? 0),
      totalOutputTokens: Number(agg.out_tok ?? 0),
      totalCostUsd: Number(agg.cost ?? 0),
      byAgent: byAgentRows.map((r) => ({
        agentId: String(r.agent_id),
        agentName: String(r.agent_name),
        runtime: String(r.runtime) as RuntimeKind,
        runs: Number(r.runs ?? 0),
        inputTokens: Number(r.in_tok ?? 0),
        outputTokens: Number(r.out_tok ?? 0),
        costUsd: Number(r.cost ?? 0),
      })),
    };
  }

  // ==================== SHARED MEMORY ====================

  listMemories(teamId: string): MemoryEntry[] {
    const rows = this.db
      .prepare("SELECT * FROM memory_entries WHERE team_id = ? ORDER BY updated_at DESC LIMIT 100")
      .all(teamId) as SqlRow[];
    return rows.map(mapMemory);
  }

  writeMemory(input: {
    teamId: string;
    category: MemoryCategory;
    title: string;
    content: string;
    authorAgentId?: string | null;
  }): MemoryEntry {
    const now = Date.now();
    const existing = this.db
      .prepare("SELECT * FROM memory_entries WHERE team_id = ? AND title = ? LIMIT 1")
      .get(input.teamId, input.title) as SqlRow | undefined;

    if (existing) {
      const id = String(existing.id);
      const nextVersion = Number(existing.version) + 1;
      this.db
        .prepare(
          `UPDATE memory_entries
           SET category = ?, content = ?, author_agent_id = ?, version = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(input.category, input.content, input.authorAgentId ?? null, nextVersion, now, id);
      this.db.prepare("DELETE FROM memory_entries_fts WHERE memory_id = ?").run(id);
      this.db
        .prepare("INSERT INTO memory_entries_fts (memory_id, team_id, title, content) VALUES (?, ?, ?, ?)")
        .run(id, input.teamId, input.title, input.content);
      const row = this.db.prepare("SELECT * FROM memory_entries WHERE id = ?").get(id) as SqlRow;
      return mapMemory(row);
    }

    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO memory_entries
         (id, team_id, category, title, content, author_agent_id, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, input.teamId, input.category, input.title, input.content, input.authorAgentId ?? null, now, now);
    this.db
      .prepare("INSERT INTO memory_entries_fts (memory_id, team_id, title, content) VALUES (?, ?, ?, ?)")
      .run(id, input.teamId, input.title, input.content);

    const row = this.db.prepare("SELECT * FROM memory_entries WHERE id = ?").get(id) as SqlRow;
    return mapMemory(row);
  }

  searchMemories(teamId: string, query: string, opts?: { category?: MemoryCategory; topK?: number }): MemoryEntry[] {
    const topK = opts?.topK ?? 5;
    const trimmed = query.trim();
    if (!trimmed) {
      return this.listMemories(teamId).slice(0, topK);
    }

    // 1. Try FTS5 query first (sanitized)
    const tokens = trimmed
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter(Boolean);

    const collected = new Map<string, MemoryEntry>();
    if (tokens.length > 0) {
      const ftsQuery = tokens.map((t) => `"${t}"`).join(" OR ");
      try {
        const ftsRows = this.db
          .prepare(
            `SELECT m.* FROM memory_entries m
             JOIN memory_entries_fts f ON f.memory_id = m.id
             WHERE m.team_id = ? AND memory_entries_fts MATCH ?
             ${opts?.category ? "AND m.category = ?" : ""}
             ORDER BY bm25(memory_entries_fts) ASC
             LIMIT ?`
          )
          .all(...(opts?.category ? [teamId, ftsQuery, opts.category, topK] : [teamId, ftsQuery, topK])) as SqlRow[];
        for (const r of ftsRows) {
          const item = mapMemory(r);
          collected.set(item.id, item);
        }
      } catch {
        // Fallback to LIKE below
      }
    }

    // 2. Fallback substring match (especially reliable for CJK queries)
    if (collected.size < topK) {
      const terms = tokens.length > 0 ? tokens.slice(0, 4) : [trimmed];
      for (const term of terms) {
        const pattern = `%${term}%`;
        const likeRows = this.db
          .prepare(
            `SELECT * FROM memory_entries
             WHERE team_id = ? AND (title LIKE ? OR content LIKE ?)
             ${opts?.category ? "AND category = ?" : ""}
             ORDER BY updated_at DESC LIMIT ?`
          )
          .all(
            ...(opts?.category ? [teamId, pattern, pattern, opts.category, topK] : [teamId, pattern, pattern, topK])
          ) as SqlRow[];
        for (const r of likeRows) {
          const item = mapMemory(r);
          collected.set(item.id, item);
          if (collected.size >= topK) break;
        }
        if (collected.size >= topK) break;
      }
    }

    return Array.from(collected.values()).slice(0, topK);
  }

  deleteMemory(memoryId: string): void {
    this.db.prepare("DELETE FROM memory_entries_fts WHERE memory_id = ?").run(memoryId);
    this.db.prepare("DELETE FROM memory_entries WHERE id = ?").run(memoryId);
  }

  // ==================== APPROVALS ====================

  listPendingApprovals(teamId: string): ApprovalRequest[] {
    const rows = this.db
      .prepare("SELECT * FROM approval_requests WHERE team_id = ? AND status = 'pending' ORDER BY created_at ASC")
      .all(teamId) as SqlRow[];
    return rows.map(mapApproval);
  }

  getApproval(approvalId: string): ApprovalRequest | null {
    const row = this.db.prepare("SELECT * FROM approval_requests WHERE id = ?").get(approvalId) as SqlRow | undefined;
    return row ? mapApproval(row) : null;
  }

  createApproval(input: {
    id?: string;
    teamId: string;
    agentId: string;
    taskId?: string | null;
    runId: string;
    actionType: ApprovalRequest["actionType"];
    title: string;
    payload: Record<string, unknown>;
  }): ApprovalRequest {
    const id = input.id ?? crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO approval_requests
         (id, team_id, agent_id, task_id, run_id, action_type, title, payload_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        id,
        input.teamId,
        input.agentId,
        input.taskId ?? null,
        input.runId,
        input.actionType,
        input.title,
        JSON.stringify(input.payload),
        now
      );
    return this.getApproval(id)!;
  }

  resolveApproval(approvalId: string, approved: boolean, note?: string): ApprovalRequest {
    const now = Date.now();
    this.db
      .prepare("UPDATE approval_requests SET status = ?, decision_note = ?, decided_at = ? WHERE id = ?")
      .run(approved ? "approved" : "rejected", note ?? null, now, approvalId);
    const updated = this.getApproval(approvalId);
    if (!updated) throw new Error(`Approval not found: ${approvalId}`);
    return updated;
  }

  // ==================== NOTIFICATION CHANNELS & LOGS ====================

  listNotificationChannels(): NotificationChannel[] {
    const rows = this.db
      .prepare("SELECT * FROM notification_channels ORDER BY CASE type WHEN 'native' THEN 0 ELSE 1 END, created_at ASC")
      .all() as SqlRow[];
    return rows.map(mapNotificationChannel);
  }

  getNotificationChannel(channelId: string): NotificationChannel | null {
    const row = this.db
      .prepare("SELECT * FROM notification_channels WHERE id = ?")
      .get(channelId) as SqlRow | undefined;
    return row ? mapNotificationChannel(row) : null;
  }

  upsertNotificationChannel(
    input: UpsertNotificationChannelInput,
    secretKeyRef?: string | null
  ): NotificationChannel {
    const now = Date.now();
    const id = input.id ?? crypto.randomUUID();
    const existing = this.getNotificationChannel(id);
    const effectiveSecretRef = secretKeyRef !== undefined ? secretKeyRef : existing?.secretKeyRef ?? null;

    if (existing) {
      this.db
        .prepare(
          `UPDATE notification_channels
           SET name = ?, type = ?, enabled = ?, events_json = ?, config_json = ?, secret_key_ref = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.name,
          input.type,
          input.enabled ? 1 : 0,
          JSON.stringify(input.events),
          JSON.stringify(input.config),
          effectiveSecretRef,
          now,
          id
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO notification_channels
           (id, name, type, enabled, events_json, config_json, secret_key_ref, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.name,
          input.type,
          input.enabled ? 1 : 0,
          JSON.stringify(input.events),
          JSON.stringify(input.config),
          effectiveSecretRef,
          now,
          now
        );
    }
    return this.getNotificationChannel(id)!;
  }

  deleteNotificationChannel(channelId: string): void {
    const channel = this.getNotificationChannel(channelId);
    if (channel?.type === "native") {
      throw new Error("Default native notification channel cannot be deleted; disable it instead.");
    }
    this.db.prepare("DELETE FROM notification_channels WHERE id = ?").run(channelId);
  }

  recordNotificationLog(input: {
    channelId: string;
    eventType: NotifyEventType;
    teamId?: string | null;
    title: string;
    ok: boolean;
    httpStatus?: number | null;
    errorMessage?: string | null;
  }): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO notification_logs
         (channel_id, event_type, team_id, title, ok, http_status, error_message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.channelId,
        input.eventType,
        input.teamId ?? null,
        input.title,
        input.ok ? 1 : 0,
        input.httpStatus ?? null,
        input.errorMessage ?? null,
        now
      );
    this.db
      .prepare(
        "UPDATE notification_channels SET last_status = ?, last_error = ?, last_sent_at = ?, updated_at = ? WHERE id = ?"
      )
      .run(input.ok ? "ok" : "failed", input.errorMessage ?? null, now, now, input.channelId);
  }

  listNotificationLogs(limit = 50): NotificationLog[] {
    const rows = this.db
      .prepare("SELECT * FROM notification_logs ORDER BY id DESC LIMIT ?")
      .all(limit) as SqlRow[];
    return rows.map((r) => ({
      id: Number(r.id),
      channelId: String(r.channel_id),
      eventType: String(r.event_type) as NotifyEventType,
      teamId: r.team_id ? String(r.team_id) : null,
      title: String(r.title),
      ok: Boolean(r.ok),
      httpStatus: r.http_status !== null ? Number(r.http_status) : null,
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: Number(r.created_at),
    }));
  }
}

// ==================== MAPPERS ====================

function safeJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapTeam(r: SqlRow): Team {
  return {
    id: String(r.id),
    name: String(r.name),
    repoPath: String(r.repo_path),
    defaultBranch: String(r.default_branch),
    coordinatorMode: String(r.coordinator_mode) as CoordinatorMode,
    coordinatorAgentId: r.coordinator_agent_id ? String(r.coordinator_agent_id) : null,
    budgetPolicy: safeJson<TeamBudgetPolicy>(r.budget_policy_json, DEFAULT_BUDGET_POLICY),
    archivedAt: r.archived_at !== null ? Number(r.archived_at) : null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapAgent(r: SqlRow): Agent {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    name: String(r.name),
    role: String(r.role),
    isCoordinator: Boolean(r.is_coordinator),
    avatarIcon: String(r.avatar_icon),
    accentColor: String(r.accent_color),
    systemPrompt: String(r.system_prompt),
    runtime: String(r.runtime) as RuntimeKind,
    providerId: r.provider_id ? String(r.provider_id) : null,
    model: r.model ? String(r.model) : null,
    sessionId: r.session_id ? String(r.session_id) : null,
    lastReadSeq: Number(r.last_read_seq ?? 0),
    status: String(r.status) as AgentStatus,
    waitingReason: r.waiting_reason ? (String(r.waiting_reason) as WaitingReason) : null,
    waitingTaskId: r.waiting_task_id ? String(r.waiting_task_id) : null,
    worktreePath: r.worktree_path ? String(r.worktree_path) : null,
    worktreeBranch: r.worktree_branch ? String(r.worktree_branch) : null,
    accessMode: String(r.access_mode) as Agent["accessMode"],
    allowNativeSubagents: Boolean(r.allow_native_subagents),
    skills: safeJson<string[]>(r.skills_json, []),
    budgetConfig: safeJson<AgentBudgetConfig>(r.budget_config_json, DEFAULT_AGENT_BUDGET),
    contextUsage:
      r.context_used_tokens !== null &&
      r.context_used_tokens !== undefined &&
      r.context_window_tokens !== null &&
      r.context_window_tokens !== undefined &&
      Number(r.context_window_tokens) > 0
        ? {
            usedTokens: Number(r.context_used_tokens),
            windowTokens: Number(r.context_window_tokens),
            updatedAt: Number(r.context_updated_at ?? r.updated_at ?? 0),
          }
        : null,
    queueDepth: r.queue_depth !== undefined ? Number(r.queue_depth) : 0,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapMessage(r: SqlRow): Message {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    seq: Number(r.seq),
    clientMsgId: r.client_msg_id ? String(r.client_msg_id) : null,
    senderType: String(r.sender_type) as Message["senderType"],
    senderAgentId: r.sender_agent_id ? String(r.sender_agent_id) : null,
    content: String(r.content),
    mentions: safeJson<string[]>(r.mentions_json, []),
    taskId: r.task_id ? String(r.task_id) : null,
    metadata: safeJson<MessageMetadata>(r.metadata_json, {}),
    createdAt: Number(r.created_at),
  };
}

function mapTask(r: SqlRow): Task {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    rootRequestId: String(r.root_request_id),
    parentTaskId: r.parent_task_id ? String(r.parent_task_id) : null,
    creatorType: String(r.creator_type) as Task["creatorType"],
    creatorAgentId: r.creator_agent_id ? String(r.creator_agent_id) : null,
    assigneeAgentId: String(r.assignee_agent_id),
    title: String(r.title),
    description: String(r.description),
    acceptanceCriteria: r.acceptance_criteria ? String(r.acceptance_criteria) : null,
    status: String(r.status) as TaskStatus,
    blocksCreator: Boolean(r.blocks_creator),
    hopCount: Number(r.hop_count ?? 0),
    pingPongCount: Number(r.ping_pong_count ?? 0),
    sourceBranch: r.source_branch ? String(r.source_branch) : null,
    outputBranch: r.output_branch ? String(r.output_branch) : null,
    outputCommitSha: r.output_commit_sha ? String(r.output_commit_sha) : null,
    resultSummary: r.result_summary ? String(r.result_summary) : null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapQueueEvent(r: SqlRow): QueueEventRow {
  return {
    id: Number(r.id),
    teamId: String(r.team_id),
    agentId: String(r.agent_id),
    eventType: String(r.event_type) as QueueEventRow["eventType"],
    priority: Number(r.priority),
    payload: safeJson<Record<string, unknown>>(r.payload_json, {}),
    status: String(r.status) as QueueEventRow["status"],
    attempts: Number(r.attempts),
    errorMessage: r.error_message ? String(r.error_message) : null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapRun(r: SqlRow): ExecutionRun {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    agentId: String(r.agent_id),
    taskId: r.task_id ? String(r.task_id) : null,
    runtime: String(r.runtime) as RuntimeKind,
    runtimeSessionId: r.runtime_session_id ? String(r.runtime_session_id) : null,
    status: String(r.status) as ExecutionRun["status"],
    inputTokens: Number(r.input_tokens ?? 0),
    outputTokens: Number(r.output_tokens ?? 0),
    contextUsedTokens:
      r.context_used_tokens !== null && r.context_used_tokens !== undefined
        ? Number(r.context_used_tokens)
        : null,
    contextWindowTokens:
      r.context_window_tokens !== null && r.context_window_tokens !== undefined
        ? Number(r.context_window_tokens)
        : null,
    costUsd: Number(r.cost_usd ?? 0),
    durationMs: r.duration_ms !== null ? Number(r.duration_ms) : null,
    errorSummary: r.error_summary ? String(r.error_summary) : null,
    startedAt: Number(r.started_at),
    finishedAt: r.finished_at !== null ? Number(r.finished_at) : null,
  };
}

function mapMemory(r: SqlRow): MemoryEntry {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    category: String(r.category) as MemoryCategory,
    title: String(r.title),
    content: String(r.content),
    authorAgentId: r.author_agent_id ? String(r.author_agent_id) : null,
    version: Number(r.version ?? 1),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapApproval(r: SqlRow): ApprovalRequest {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    agentId: String(r.agent_id),
    taskId: r.task_id ? String(r.task_id) : null,
    runId: String(r.run_id),
    actionType: String(r.action_type) as ApprovalRequest["actionType"],
    title: String(r.title),
    payload: safeJson<Record<string, unknown>>(r.payload_json, {}),
    status: String(r.status) as ApprovalRequest["status"],
    decisionNote: r.decision_note ? String(r.decision_note) : null,
    createdAt: Number(r.created_at),
    decidedAt: r.decided_at !== null ? Number(r.decided_at) : null,
  };
}

function mapNotificationChannel(r: SqlRow): NotificationChannel {
  return {
    id: String(r.id),
    name: String(r.name),
    type: String(r.type) as NotificationChannel["type"],
    enabled: Boolean(r.enabled),
    events: safeJson<NotifyEventType[]>(r.events_json, ALL_NOTIFY_EVENTS),
    config: safeJson<NotificationChannelConfig>(r.config_json, {}),
    secretKeyRef: r.secret_key_ref ? String(r.secret_key_ref) : null,
    lastStatus: r.last_status ? (String(r.last_status) as "ok" | "failed") : null,
    lastError: r.last_error ? String(r.last_error) : null,
    lastSentAt: r.last_sent_at !== null ? Number(r.last_sent_at) : null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}
