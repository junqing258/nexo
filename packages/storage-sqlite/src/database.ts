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
  ApproveMemoryRevisionEdits,
  CoordinatorMode,
  CreateAgentInput,
  CreateMemoryInput,
  ExecutionRun,
  MemoryCategory,
  MemoryEntry,
  MemoryHistoryDetail,
  MemoryListOptions,
  MemoryProposalKind,
  MemoryRecallSummary,
  MemoryRevision,
  MemoryRevisionStatus,
  MemoryStatus,
  MemoryTrustLevel,
  MemoryWriteResult,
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
  TeamMemoryPolicy,
  TeamMetricsSummary,
  UpdateAgentInput,
  UpdateMemoryInput,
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

const DEFAULT_MEMORY_POLICY: TeamMemoryPolicy = {
  reviewMode: "auto_apply",
  lockHumanEdits: true,
  injectCorrectionNotice: true,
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

    const teamCols = this.db.prepare("PRAGMA table_info(teams)").all() as SqlRow[];
    if (!teamCols.some((c) => c.name === "memory_policy_json")) {
      this.db.exec(
        `ALTER TABLE teams ADD COLUMN memory_policy_json TEXT NOT NULL DEFAULT '${JSON.stringify(DEFAULT_MEMORY_POLICY)}'`
      );
    }

    const memCols = this.db.prepare("PRAGMA table_info(memory_entries)").all() as SqlRow[];
    if (!memCols.some((c) => c.name === "status")) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
    }
    if (!memCols.some((c) => c.name === "trust_level")) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN trust_level TEXT NOT NULL DEFAULT 'ai_unverified'");
    }
    if (!memCols.some((c) => c.name === "pinned")) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
    }
    if (!memCols.some((c) => c.name === "locked")) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN locked INTEGER NOT NULL DEFAULT 0");
    }
    if (!memCols.some((c) => c.name === "author_type")) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN author_type TEXT NOT NULL DEFAULT 'agent'");
    }
    if (!memCols.some((c) => c.name === "active_revision_id")) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN active_revision_id TEXT NULL");
    }
    if (!memCols.some((c) => c.name === "last_verified_at")) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN last_verified_at INTEGER NULL");
    }
    if (!memCols.some((c) => c.name === "hit_count")) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN hit_count INTEGER NOT NULL DEFAULT 0");
    }
    if (!memCols.some((c) => c.name === "last_recalled_at")) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN last_recalled_at INTEGER NULL");
    }

    // Indexes referencing newly migrated columns
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_memory_entries_team_status ON memory_entries(team_id, status, pinned DESC, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memory_revisions_team_pending ON memory_revisions(team_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memory_revisions_memory ON memory_revisions(memory_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memory_recall_run ON memory_recall_logs(run_id);
      CREATE INDEX IF NOT EXISTS idx_memory_recall_agent_mem ON memory_recall_logs(agent_id, memory_id, created_at DESC);
    `);

    // Backfill baseline revisions for any legacy memory_entries lacking active_revision_id
    const unlinked = this.db
      .prepare("SELECT * FROM memory_entries WHERE active_revision_id IS NULL")
      .all() as SqlRow[];
    for (const row of unlinked) {
      const revId = crypto.randomUUID();
      const authorType = row.author_type === "human" ? "human" : "agent";
      this.db
        .prepare(
          `INSERT INTO memory_revisions
           (id, team_id, memory_id, revision_no, proposal_kind, status, base_version,
            category, title, content, change_summary, proposer_type, proposer_agent_id,
            source_run_id, source_task_id, source_message_id, review_note, reviewed_at, created_at)
           VALUES (?, ?, ?, ?, ?, 'applied', NULL, ?, ?, ?, NULL, ?, ?, NULL, NULL, NULL, NULL, NULL, ?)`
        )
        .run(
          revId,
          String(row.team_id),
          String(row.id),
          Number(row.version ?? 1),
          authorType === "human" ? "human_create" : "ai_create",
          String(row.category),
          String(row.title),
          String(row.content),
          authorType,
          row.author_agent_id ? String(row.author_agent_id) : null,
          Number(row.updated_at ?? row.created_at ?? Date.now())
        );
      this.db
        .prepare("UPDATE memory_entries SET active_revision_id = ? WHERE id = ?")
        .run(revId, String(row.id));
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
         (id, name, repo_path, default_branch, coordinator_mode, coordinator_agent_id, budget_policy_json, memory_policy_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.repoPath,
        input.defaultBranch ?? "main",
        input.coordinatorMode ?? "role_lead",
        JSON.stringify(DEFAULT_BUDGET_POLICY),
        JSON.stringify(DEFAULT_MEMORY_POLICY),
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
    const nextMemoryPolicy: TeamMemoryPolicy = {
      ...current.memoryPolicy,
      ...(patch.memoryPolicy ?? {}),
    };
    const nextCoordId =
      patch.coordinatorAgentId !== undefined ? patch.coordinatorAgentId : current.coordinatorAgentId;
    const nextCoordMode = patch.coordinatorMode ?? current.coordinatorMode;

    this.db
      .prepare(
        `UPDATE teams
         SET name = ?, coordinator_mode = ?, coordinator_agent_id = ?, budget_policy_json = ?, memory_policy_json = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? current.name,
        nextCoordMode,
        nextCoordId,
        JSON.stringify(nextBudget),
        JSON.stringify(nextMemoryPolicy),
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

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  private syncMemoryFts(entry: {
    id: string;
    teamId: string;
    title: string;
    content: string;
    status: MemoryStatus;
  }): void {
    this.db.prepare("DELETE FROM memory_entries_fts WHERE memory_id = ?").run(entry.id);
    if (entry.status === "active") {
      this.db
        .prepare("INSERT INTO memory_entries_fts (memory_id, team_id, title, content) VALUES (?, ?, ?, ?)")
        .run(entry.id, entry.teamId, entry.title, entry.content);
    }
  }

  getMemory(memoryId: string): MemoryEntry | null {
    const row = this.db.prepare("SELECT * FROM memory_entries WHERE id = ?").get(memoryId) as SqlRow | undefined;
    return row ? mapMemory(row) : null;
  }

  listMemories(teamId: string, opts?: MemoryListOptions): MemoryEntry[] {
    const clauses: string[] = ["team_id = ?"];
    const params: Array<string | number> = [teamId];

    if (opts?.status && opts.status !== "all") {
      clauses.push("status = ?");
      params.push(opts.status);
    }
    if (opts?.trustLevel && opts.trustLevel !== "all") {
      clauses.push("trust_level = ?");
      params.push(opts.trustLevel);
    }
    if (opts?.category && opts.category !== "all") {
      clauses.push("category = ?");
      params.push(opts.category);
    }
    const q = opts?.query?.trim();
    if (q) {
      clauses.push("(title LIKE ? OR content LIKE ?)");
      const pat = `%${q}%`;
      params.push(pat, pat);
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM memory_entries
         WHERE ${clauses.join(" AND ")}
         ORDER BY pinned DESC, updated_at DESC
         LIMIT 200`
      )
      .all(...params) as SqlRow[];
    return rows.map(mapMemory);
  }

  getMemoryCounts(teamId: string): { unverifiedCount: number; pendingConflictCount: number } {
    const unv = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM memory_entries WHERE team_id = ? AND status = 'active' AND trust_level = 'ai_unverified'"
      )
      .get(teamId) as SqlRow;
    const pend = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM memory_revisions WHERE team_id = ? AND status = 'pending'")
      .get(teamId) as SqlRow;
    return {
      unverifiedCount: Number(unv.cnt ?? 0),
      pendingConflictCount: Number(pend.cnt ?? 0),
    };
  }

  listPendingMemoryRevisions(teamId: string): MemoryRevision[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_revisions
         WHERE team_id = ? AND status = 'pending'
         ORDER BY created_at DESC
         LIMIT 100`
      )
      .all(teamId) as SqlRow[];
    return rows.map(mapMemoryRevision);
  }

  getMemoryRevision(revisionId: string): MemoryRevision | null {
    const row = this.db.prepare("SELECT * FROM memory_revisions WHERE id = ?").get(revisionId) as SqlRow | undefined;
    return row ? mapMemoryRevision(row) : null;
  }

  getMemoryHistory(memoryId: string): MemoryHistoryDetail | null {
    const entry = this.getMemory(memoryId);
    if (!entry) return null;

    const revRows = this.db
      .prepare(
        `SELECT * FROM memory_revisions
         WHERE memory_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 100`
      )
      .all(memoryId) as SqlRow[];

    const recallRows = this.db
      .prepare(
        `SELECT * FROM memory_recall_logs
         WHERE memory_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 30`
      )
      .all(memoryId) as SqlRow[];

    const recentRecalls = recallRows.map(mapMemoryRecall);
    const affectedAgentIds = Array.from(new Set(recentRecalls.map((r) => r.agentId)));

    return {
      entry,
      revisions: revRows.map(mapMemoryRevision),
      recentRecalls,
      affectedAgentIds,
    };
  }

  /**
   * Direct write helper (backward-compatible). Creates or updates an active memory entry
   * and records an applied revision snapshot. For agent MCP writes that respect human locks
   * and team review policy, use proposeOrApplyMemory().
   */
  writeMemory(input: {
    teamId: string;
    category: MemoryCategory;
    title: string;
    content: string;
    authorAgentId?: string | null;
    reason?: string | null;
    sourceRunId?: string | null;
    sourceTaskId?: string | null;
    sourceMessageId?: string | null;
  }): MemoryEntry {
    const now = Date.now();
    const title = input.title.trim();
    const content = input.content.trim();
    if (!title) throw new Error("记忆标题不能为空");
    if (!content) throw new Error("记忆内容不能为空");

    return this.runInTransaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM memory_entries WHERE team_id = ? AND title = ? AND status != 'archived' LIMIT 1")
        .get(input.teamId, title) as SqlRow | undefined;

      if (existing) {
        const id = String(existing.id);
        const prevVersion = Number(existing.version ?? 1);
        const nextVersion = prevVersion + 1;
        const revId = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO memory_revisions
             (id, team_id, memory_id, revision_no, proposal_kind, status, base_version,
              category, title, content, change_summary, proposer_type, proposer_agent_id,
              source_run_id, source_task_id, source_message_id, review_note, reviewed_at, created_at)
             VALUES (?, ?, ?, ?, 'ai_update', 'applied', ?, ?, ?, ?, ?, 'agent', ?, ?, ?, ?, NULL, NULL, ?)`
          )
          .run(
            revId,
            input.teamId,
            id,
            nextVersion,
            prevVersion,
            input.category,
            title,
            content,
            input.reason ?? null,
            input.authorAgentId ?? null,
            input.sourceRunId ?? null,
            input.sourceTaskId ?? null,
            input.sourceMessageId ?? null,
            now
          );
        this.db
          .prepare(
            `UPDATE memory_entries
             SET category = ?, title = ?, content = ?, status = 'active', trust_level = 'ai_unverified',
                 author_type = 'agent', author_agent_id = ?, active_revision_id = ?, version = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(input.category, title, content, input.authorAgentId ?? null, revId, nextVersion, now, id);
        const updated = this.getMemory(id)!;
        this.syncMemoryFts(updated);
        return updated;
      }

      const id = crypto.randomUUID();
      const revId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO memory_entries
           (id, team_id, category, title, content, status, trust_level, pinned, locked,
            author_type, author_agent_id, active_revision_id, version, last_verified_at,
            hit_count, last_recalled_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', 'ai_unverified', 0, 0, 'agent', ?, ?, 1, NULL, 0, NULL, ?, ?)`
        )
        .run(id, input.teamId, input.category, title, content, input.authorAgentId ?? null, revId, now, now);

      this.db
        .prepare(
          `INSERT INTO memory_revisions
           (id, team_id, memory_id, revision_no, proposal_kind, status, base_version,
            category, title, content, change_summary, proposer_type, proposer_agent_id,
            source_run_id, source_task_id, source_message_id, review_note, reviewed_at, created_at)
           VALUES (?, ?, ?, 1, 'ai_create', 'applied', NULL, ?, ?, ?, ?, 'agent', ?, ?, ?, ?, NULL, NULL, ?)`
        )
        .run(
          revId,
          input.teamId,
          id,
          input.category,
          title,
          content,
          input.reason ?? null,
          input.authorAgentId ?? null,
          input.sourceRunId ?? null,
          input.sourceTaskId ?? null,
          input.sourceMessageId ?? null,
          now
        );

      const created = this.getMemory(id)!;
      this.syncMemoryFts(created);
      return created;
    });
  }

  /**
   * Policy-aware agent memory write:
   * - Default (auto_apply) + unlocked target => applies immediately (status='active', trustLevel='ai_unverified') and records an applied revision.
   * - Locked target OR team reviewMode='review_required' => keeps current entry untouched and creates a pending revision for human diff review.
   */
  proposeOrApplyMemory(input: {
    teamId: string;
    memoryId?: string | null;
    category: MemoryCategory;
    title: string;
    content: string;
    authorAgentId?: string | null;
    reason?: string | null;
    proposalKind?: MemoryProposalKind;
    sourceRunId?: string | null;
    sourceTaskId?: string | null;
    sourceMessageId?: string | null;
  }): MemoryWriteResult {
    const title = input.title.trim();
    const content = input.content.trim();
    if (!title) throw new Error("记忆标题不能为空");
    if (!content) throw new Error("记忆内容不能为空");

    const team = this.getTeam(input.teamId);
    const reviewMode = team?.memoryPolicy.reviewMode ?? "auto_apply";
    const now = Date.now();

    return this.runInTransaction(() => {
      let existing: MemoryEntry | null = null;
      if (input.memoryId) {
        const candidate = this.getMemory(input.memoryId);
        if (candidate && candidate.teamId === input.teamId && candidate.status !== "archived") {
          existing = candidate;
        }
      }
      if (!existing) {
        const byTitle = this.db
          .prepare("SELECT * FROM memory_entries WHERE team_id = ? AND title = ? AND status != 'archived' LIMIT 1")
          .get(input.teamId, title) as SqlRow | undefined;
        if (byTitle) {
          existing = mapMemory(byTitle);
        }
      }

      const mustQueuePending = reviewMode === "review_required" || Boolean(existing?.locked);

      if (mustQueuePending) {
        // Supersede prior pending revision by the same agent targeting the same memory/title
        if (existing) {
          this.db
            .prepare(
              `UPDATE memory_revisions
               SET status = 'superseded', reviewed_at = ?
               WHERE team_id = ? AND status = 'pending' AND memory_id = ?
                 AND COALESCE(proposer_agent_id, '') = COALESCE(?, '')`
            )
            .run(now, input.teamId, existing.id, input.authorAgentId ?? null);
        } else {
          this.db
            .prepare(
              `UPDATE memory_revisions
               SET status = 'superseded', reviewed_at = ?
               WHERE team_id = ? AND status = 'pending' AND memory_id IS NULL AND title = ?
                 AND COALESCE(proposer_agent_id, '') = COALESCE(?, '')`
            )
            .run(now, input.teamId, title, input.authorAgentId ?? null);
        }

        const revId = crypto.randomUUID();
        const kind: MemoryProposalKind = input.proposalKind ?? (existing ? "ai_update" : "ai_create");
        this.db
          .prepare(
            `INSERT INTO memory_revisions
             (id, team_id, memory_id, revision_no, proposal_kind, status, base_version,
              category, title, content, change_summary, proposer_type, proposer_agent_id,
              source_run_id, source_task_id, source_message_id, review_note, reviewed_at, created_at)
             VALUES (?, ?, ?, NULL, ?, 'pending', ?, ?, ?, ?, ?, 'agent', ?, ?, ?, ?, NULL, NULL, ?)`
          )
          .run(
            revId,
            input.teamId,
            existing?.id ?? null,
            kind,
            existing?.version ?? null,
            input.category,
            title,
            content,
            input.reason ?? null,
            input.authorAgentId ?? null,
            input.sourceRunId ?? null,
            input.sourceTaskId ?? null,
            input.sourceMessageId ?? null,
            now
          );
        const revision = this.getMemoryRevision(revId)!;
        return {
          applied: false,
          status: "pending_review",
          entry: existing,
          revision,
        };
      }

      // Default auto-apply path (unlocked or new)
      if (existing) {
        const nextVersion = existing.version + 1;
        const revId = crypto.randomUUID();
        const kind: MemoryProposalKind = input.proposalKind ?? "ai_update";
        this.db
          .prepare(
            `INSERT INTO memory_revisions
             (id, team_id, memory_id, revision_no, proposal_kind, status, base_version,
              category, title, content, change_summary, proposer_type, proposer_agent_id,
              source_run_id, source_task_id, source_message_id, review_note, reviewed_at, created_at)
             VALUES (?, ?, ?, ?, ?, 'applied', ?, ?, ?, ?, ?, 'agent', ?, ?, ?, ?, NULL, NULL, ?)`
          )
          .run(
            revId,
            input.teamId,
            existing.id,
            nextVersion,
            kind,
            existing.version,
            input.category,
            title,
            content,
            input.reason ?? null,
            input.authorAgentId ?? null,
            input.sourceRunId ?? null,
            input.sourceTaskId ?? null,
            input.sourceMessageId ?? null,
            now
          );
        this.db
          .prepare(
            `UPDATE memory_entries
             SET category = ?, title = ?, content = ?, status = 'active', trust_level = 'ai_unverified',
                 author_type = 'agent', author_agent_id = ?, active_revision_id = ?, version = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(input.category, title, content, input.authorAgentId ?? null, revId, nextVersion, now, existing.id);
        const updated = this.getMemory(existing.id)!;
        this.syncMemoryFts(updated);
        const revision = this.getMemoryRevision(revId)!;
        return { applied: true, status: "applied", entry: updated, revision };
      }

      const id = crypto.randomUUID();
      const revId = crypto.randomUUID();
      const kind: MemoryProposalKind = input.proposalKind ?? "ai_create";
      this.db
        .prepare(
          `INSERT INTO memory_entries
           (id, team_id, category, title, content, status, trust_level, pinned, locked,
            author_type, author_agent_id, active_revision_id, version, last_verified_at,
            hit_count, last_recalled_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', 'ai_unverified', 0, 0, 'agent', ?, ?, 1, NULL, 0, NULL, ?, ?)`
        )
        .run(id, input.teamId, input.category, title, content, input.authorAgentId ?? null, revId, now, now);

      this.db
        .prepare(
          `INSERT INTO memory_revisions
           (id, team_id, memory_id, revision_no, proposal_kind, status, base_version,
            category, title, content, change_summary, proposer_type, proposer_agent_id,
            source_run_id, source_task_id, source_message_id, review_note, reviewed_at, created_at)
           VALUES (?, ?, ?, 1, ?, 'applied', NULL, ?, ?, ?, ?, 'agent', ?, ?, ?, ?, NULL, NULL, ?)`
        )
        .run(
          revId,
          input.teamId,
          id,
          kind,
          input.category,
          title,
          content,
          input.reason ?? null,
          input.authorAgentId ?? null,
          input.sourceRunId ?? null,
          input.sourceTaskId ?? null,
          input.sourceMessageId ?? null,
          now
        );

      const created = this.getMemory(id)!;
      this.syncMemoryFts(created);
      const revision = this.getMemoryRevision(revId)!;
      return { applied: true, status: "applied", entry: created, revision };
    });
  }

  createHumanMemory(teamId: string, input: CreateMemoryInput): MemoryEntry {
    const title = input.title.trim();
    const content = input.content.trim();
    if (!title) throw new Error("记忆标题不能为空");
    if (!content) throw new Error("记忆内容不能为空");

    const team = this.getTeam(teamId);
    const defaultLock = team?.memoryPolicy.lockHumanEdits ?? true;
    const locked = input.locked !== undefined ? input.locked : defaultLock;
    const pinned = Boolean(input.pinned);
    const now = Date.now();

    return this.runInTransaction(() => {
      const id = crypto.randomUUID();
      const revId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO memory_entries
           (id, team_id, category, title, content, status, trust_level, pinned, locked,
            author_type, author_agent_id, active_revision_id, version, last_verified_at,
            hit_count, last_recalled_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', 'human_authored', ?, ?, 'human', NULL, ?, 1, ?, 0, NULL, ?, ?)`
        )
        .run(id, teamId, input.category, title, content, pinned ? 1 : 0, locked ? 1 : 0, revId, now, now, now);

      this.db
        .prepare(
          `INSERT INTO memory_revisions
           (id, team_id, memory_id, revision_no, proposal_kind, status, base_version,
            category, title, content, change_summary, proposer_type, proposer_agent_id,
            source_run_id, source_task_id, source_message_id, review_note, reviewed_at, created_at)
           VALUES (?, ?, ?, 1, 'human_create', 'applied', NULL, ?, ?, ?, ?, 'human', NULL, NULL, NULL, NULL, NULL, ?, ?)`
        )
        .run(revId, teamId, id, input.category, title, content, input.reason?.trim() || null, now, now);

      const created = this.getMemory(id)!;
      this.syncMemoryFts(created);
      return created;
    });
  }

  updateHumanMemory(memoryId: string, input: UpdateMemoryInput): MemoryEntry {
    const current = this.getMemory(memoryId);
    if (!current) throw new Error(`Memory not found: ${memoryId}`);

    const nextCategory = input.category ?? current.category;
    const nextTitle = input.title !== undefined ? input.title.trim() : current.title;
    const nextContent = input.content !== undefined ? input.content.trim() : current.content;
    if (!nextTitle) throw new Error("记忆标题不能为空");
    if (!nextContent) throw new Error("记忆内容不能为空");

    const team = this.getTeam(current.teamId);
    const defaultLock = team?.memoryPolicy.lockHumanEdits ?? true;
    const nextLocked = input.lockAfterEdit !== undefined ? input.lockAfterEdit : current.locked || defaultLock;
    const nextTrust: MemoryTrustLevel =
      current.trustLevel === "human_authored" ? "human_authored" : "human_verified";
    const now = Date.now();

    return this.runInTransaction(() => {
      const nextVersion = current.version + 1;
      const revId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO memory_revisions
           (id, team_id, memory_id, revision_no, proposal_kind, status, base_version,
            category, title, content, change_summary, proposer_type, proposer_agent_id,
            source_run_id, source_task_id, source_message_id, review_note, reviewed_at, created_at)
           VALUES (?, ?, ?, ?, 'human_edit', 'applied', ?, ?, ?, ?, ?, 'human', NULL, NULL, NULL, NULL, NULL, ?, ?)`
        )
        .run(
          revId,
          current.teamId,
          current.id,
          nextVersion,
          current.version,
          nextCategory,
          nextTitle,
          nextContent,
          input.reason?.trim() || null,
          now,
          now
        );

      this.db
        .prepare(
          `UPDATE memory_entries
           SET category = ?, title = ?, content = ?, trust_level = ?, locked = ?,
               active_revision_id = ?, version = ?, last_verified_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(nextCategory, nextTitle, nextContent, nextTrust, nextLocked ? 1 : 0, revId, nextVersion, now, now, current.id);

      const updated = this.getMemory(current.id)!;
      this.syncMemoryFts(updated);
      return updated;
    });
  }

  verifyMemory(memoryId: string, opts?: { lock?: boolean }): MemoryEntry {
    const current = this.getMemory(memoryId);
    if (!current) throw new Error(`Memory not found: ${memoryId}`);
    const now = Date.now();
    const nextTrust: MemoryTrustLevel =
      current.trustLevel === "human_authored" ? "human_authored" : "human_verified";
    const nextLocked = opts?.lock !== undefined ? opts.lock : current.locked;
    this.db
      .prepare(
        `UPDATE memory_entries
         SET trust_level = ?, locked = ?, last_verified_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(nextTrust, nextLocked ? 1 : 0, now, now, memoryId);
    return this.getMemory(memoryId)!;
  }

  setMemoryStatus(memoryId: string, status: MemoryStatus): MemoryEntry {
    const current = this.getMemory(memoryId);
    if (!current) throw new Error(`Memory not found: ${memoryId}`);
    const now = Date.now();
    return this.runInTransaction(() => {
      this.db
        .prepare("UPDATE memory_entries SET status = ?, updated_at = ? WHERE id = ?")
        .run(status, now, memoryId);
      const updated = this.getMemory(memoryId)!;
      this.syncMemoryFts(updated);
      return updated;
    });
  }

  setMemoryFlags(memoryId: string, flags: { pinned?: boolean; locked?: boolean }): MemoryEntry {
    const current = this.getMemory(memoryId);
    if (!current) throw new Error(`Memory not found: ${memoryId}`);
    const nextPinned = flags.pinned !== undefined ? flags.pinned : current.pinned;
    const nextLocked = flags.locked !== undefined ? flags.locked : current.locked;
    this.db
      .prepare("UPDATE memory_entries SET pinned = ?, locked = ?, updated_at = ? WHERE id = ?")
      .run(nextPinned ? 1 : 0, nextLocked ? 1 : 0, Date.now(), memoryId);
    return this.getMemory(memoryId)!;
  }

  rollbackMemory(memoryId: string, targetRevisionId: string, opts?: { reason?: string }): MemoryEntry {
    const current = this.getMemory(memoryId);
    if (!current) throw new Error(`Memory not found: ${memoryId}`);
    const target = this.getMemoryRevision(targetRevisionId);
    if (!target || target.memoryId !== memoryId) {
      throw new Error(`Target revision not found for memory: ${targetRevisionId}`);
    }

    const team = this.getTeam(current.teamId);
    const defaultLock = team?.memoryPolicy.lockHumanEdits ?? true;
    const now = Date.now();

    return this.runInTransaction(() => {
      const nextVersion = current.version + 1;
      const revId = crypto.randomUUID();
      const summary =
        opts?.reason?.trim() ||
        `回滚至 ${target.revisionNo ? `v${target.revisionNo}` : "历史版本"}`;
      this.db
        .prepare(
          `INSERT INTO memory_revisions
           (id, team_id, memory_id, revision_no, proposal_kind, status, base_version,
            category, title, content, change_summary, proposer_type, proposer_agent_id,
            source_run_id, source_task_id, source_message_id, review_note, reviewed_at, created_at)
           VALUES (?, ?, ?, ?, 'rollback', 'applied', ?, ?, ?, ?, ?, 'human', NULL, NULL, NULL, NULL, NULL, ?, ?)`
        )
        .run(
          revId,
          current.teamId,
          current.id,
          nextVersion,
          current.version,
          target.category,
          target.title,
          target.content,
          summary,
          now,
          now
        );

      this.db
        .prepare(
          `UPDATE memory_entries
           SET category = ?, title = ?, content = ?, status = 'active', trust_level = 'human_verified',
               locked = ?, active_revision_id = ?, version = ?, last_verified_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          target.category,
          target.title,
          target.content,
          current.locked || defaultLock ? 1 : 0,
          revId,
          nextVersion,
          now,
          now,
          current.id
        );

      const updated = this.getMemory(current.id)!;
      this.syncMemoryFts(updated);
      return updated;
    });
  }

  approveMemoryRevision(
    revisionId: string,
    edits?: ApproveMemoryRevisionEdits
  ): { entry: MemoryEntry; revision: MemoryRevision } {
    const rev = this.getMemoryRevision(revisionId);
    if (!rev) throw new Error(`Memory revision not found: ${revisionId}`);
    if (rev.status !== "pending") {
      throw new Error(`Memory revision is already ${rev.status}`);
    }

    const finalCategory = edits?.category ?? rev.category;
    const finalTitle = edits?.title !== undefined ? edits.title.trim() : rev.title;
    const finalContent = edits?.content !== undefined ? edits.content.trim() : rev.content;
    if (!finalTitle) throw new Error("记忆标题不能为空");
    if (!finalContent) throw new Error("记忆内容不能为空");

    const hasEdits =
      finalCategory !== rev.category || finalTitle !== rev.title || finalContent !== rev.content;
    const nextRevStatus: MemoryRevisionStatus = hasEdits ? "approved_with_edits" : "approved";
    const now = Date.now();

    return this.runInTransaction(() => {
      const existing = rev.memoryId ? this.getMemory(rev.memoryId) : null;
      let entry: MemoryEntry;

      if (existing) {
        const nextVersion = existing.version + 1;
        const nextLocked = edits?.locked !== undefined ? edits.locked : hasEdits ? true : existing.locked;
        const nextPinned = edits?.pinned !== undefined ? edits.pinned : existing.pinned;
        this.db
          .prepare(
            `UPDATE memory_entries
             SET category = ?, title = ?, content = ?, status = 'active', trust_level = 'human_verified',
                 pinned = ?, locked = ?, active_revision_id = ?, version = ?, last_verified_at = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(
            finalCategory,
            finalTitle,
            finalContent,
            nextPinned ? 1 : 0,
            nextLocked ? 1 : 0,
            rev.id,
            nextVersion,
            now,
            now,
            existing.id
          );
        entry = this.getMemory(existing.id)!;
      } else {
        const id = crypto.randomUUID();
        const nextLocked = edits?.locked !== undefined ? edits.locked : hasEdits;
        const nextPinned = Boolean(edits?.pinned);
        this.db
          .prepare(
            `INSERT INTO memory_entries
             (id, team_id, category, title, content, status, trust_level, pinned, locked,
              author_type, author_agent_id, active_revision_id, version, last_verified_at,
              hit_count, last_recalled_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'active', 'human_verified', ?, ?, ?, ?, ?, 1, ?, 0, NULL, ?, ?)`
          )
          .run(
            id,
            rev.teamId,
            finalCategory,
            finalTitle,
            finalContent,
            nextPinned ? 1 : 0,
            nextLocked ? 1 : 0,
            rev.proposerType === "human" ? "human" : "agent",
            rev.proposerAgentId,
            rev.id,
            now,
            now,
            now
          );
        entry = this.getMemory(id)!;
      }

      this.db
        .prepare(
          `UPDATE memory_revisions
           SET memory_id = ?, revision_no = ?, status = ?, category = ?, title = ?, content = ?,
               review_note = ?, reviewed_at = ?
           WHERE id = ?`
        )
        .run(
          entry.id,
          entry.version,
          nextRevStatus,
          finalCategory,
          finalTitle,
          finalContent,
          edits?.reviewNote?.trim() || null,
          now,
          rev.id
        );

      this.syncMemoryFts(entry);
      const updatedRev = this.getMemoryRevision(rev.id)!;
      return { entry, revision: updatedRev };
    });
  }

  rejectMemoryRevision(revisionId: string, reviewNote?: string): MemoryRevision {
    const rev = this.getMemoryRevision(revisionId);
    if (!rev) throw new Error(`Memory revision not found: ${revisionId}`);
    if (rev.status !== "pending") {
      throw new Error(`Memory revision is already ${rev.status}`);
    }
    const now = Date.now();
    this.db
      .prepare("UPDATE memory_revisions SET status = 'rejected', review_note = ?, reviewed_at = ? WHERE id = ?")
      .run(reviewNote?.trim() || null, now, revisionId);
    return this.getMemoryRevision(revisionId)!;
  }

  recordMemoryRecalls(input: {
    teamId: string;
    agentId: string;
    runId: string;
    channel: "context_builder" | "mcp_read";
    entries: MemoryEntry[];
  }): void {
    if (input.entries.length === 0) return;
    const now = Date.now();
    this.runInTransaction(() => {
      const insertStmt = this.db.prepare(
        `INSERT INTO memory_recall_logs
         (team_id, memory_id, memory_version, agent_id, run_id, channel, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      const bumpStmt = this.db.prepare(
        "UPDATE memory_entries SET hit_count = hit_count + 1, last_recalled_at = ? WHERE id = ?"
      );
      for (const entry of input.entries) {
        insertStmt.run(input.teamId, entry.id, entry.version, input.agentId, input.runId, input.channel, now);
        bumpStmt.run(now, entry.id);
      }
    });
  }

  /**
   * Find memories previously recalled by this agent that have since been corrected or disabled by a human.
   */
  listMemoryCorrectionsForAgent(
    teamId: string,
    agentId: string
  ): Array<{
    entry: MemoryEntry;
    recalledVersion: number;
    latestChangeSummary: string | null;
  }> {
    // Last completed run timestamp for this agent to avoid repeating disabled-memory notices forever
    const lastRunRow = this.db
      .prepare(
        `SELECT MAX(COALESCE(finished_at, started_at)) AS ts
         FROM execution_runs
         WHERE team_id = ? AND agent_id = ? AND status IN ('completed', 'failed', 'cancelled', 'timeout')`
      )
      .get(teamId, agentId) as SqlRow | undefined;
    const lastRunTs = lastRunRow?.ts ? Number(lastRunRow.ts) : 0;

    const rows = this.db
      .prepare(
        `SELECT m.*, latest.recalled_version, latest.recalled_at,
                (SELECT r.change_summary FROM memory_revisions r WHERE r.id = m.active_revision_id) AS latest_change_summary
         FROM memory_entries m
         JOIN (
           SELECT memory_id,
                  MAX(memory_version) AS recalled_version,
                  MAX(created_at) AS recalled_at
           FROM memory_recall_logs
           WHERE team_id = ? AND agent_id = ?
           GROUP BY memory_id
         ) latest ON latest.memory_id = m.id
         WHERE m.team_id = ?
           AND (
             (m.status = 'active' AND m.version > latest.recalled_version AND m.trust_level IN ('human_authored', 'human_verified'))
             OR (m.status != 'active' AND m.updated_at > latest.recalled_at AND m.updated_at > ?)
           )
         ORDER BY m.updated_at DESC
         LIMIT 5`
      )
      .all(teamId, agentId, teamId, lastRunTs) as SqlRow[];

    return rows.map((r) => ({
      entry: mapMemory(r),
      recalledVersion: Number(r.recalled_version ?? 1),
      latestChangeSummary: r.latest_change_summary ? String(r.latest_change_summary) : null,
    }));
  }

  searchMemories(
    teamId: string,
    query: string,
    opts?: { category?: MemoryCategory; topK?: number; includePinnedFirst?: boolean }
  ): MemoryEntry[] {
    const topK = opts?.topK ?? 5;
    const collected = new Map<string, MemoryEntry>();

    // Optional: include up to 2 pinned active memories first so critical rules are never crowded out
    if (opts?.includePinnedFirst) {
      const pinnedLimit = Math.min(2, topK);
      const pinnedRows = this.db
        .prepare(
          `SELECT * FROM memory_entries
           WHERE team_id = ? AND status = 'active' AND pinned = 1
           ${opts.category ? "AND category = ?" : ""}
           ORDER BY updated_at DESC
           LIMIT ?`
        )
        .all(...(opts.category ? [teamId, opts.category, pinnedLimit] : [teamId, pinnedLimit])) as SqlRow[];
      for (const r of pinnedRows) {
        const item = mapMemory(r);
        collected.set(item.id, item);
      }
    }

    const trimmed = query.trim();
    if (!trimmed) {
      const active = this.listMemories(teamId, { status: "active", category: opts?.category ?? "all" });
      for (const item of active) {
        if (collected.size >= topK) break;
        collected.set(item.id, item);
      }
      return Array.from(collected.values()).slice(0, topK);
    }

    // 1. Try FTS5 query first (sanitized, strictly active)
    const tokens = trimmed
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter(Boolean);

    if (tokens.length > 0 && collected.size < topK) {
      const ftsQuery = tokens.map((t) => `"${t}"`).join(" OR ");
      try {
        const ftsRows = this.db
          .prepare(
            `SELECT m.* FROM memory_entries m
             JOIN memory_entries_fts f ON f.memory_id = m.id
             WHERE m.team_id = ? AND m.status = 'active' AND memory_entries_fts MATCH ?
             ${opts?.category ? "AND m.category = ?" : ""}
             ORDER BY m.pinned DESC, bm25(memory_entries_fts) ASC
             LIMIT ?`
          )
          .all(...(opts?.category ? [teamId, ftsQuery, opts.category, topK] : [teamId, ftsQuery, topK])) as SqlRow[];
        for (const r of ftsRows) {
          const item = mapMemory(r);
          collected.set(item.id, item);
          if (collected.size >= topK) break;
        }
      } catch {
        // Fallback to LIKE below
      }
    }

    // 2. Fallback substring match (especially reliable for CJK queries, strictly active)
    if (collected.size < topK) {
      const terms = tokens.length > 0 ? tokens.slice(0, 4) : [trimmed];
      for (const term of terms) {
        const pattern = `%${term}%`;
        const likeRows = this.db
          .prepare(
            `SELECT * FROM memory_entries
             WHERE team_id = ? AND status = 'active' AND (title LIKE ? OR content LIKE ?)
             ${opts?.category ? "AND category = ?" : ""}
             ORDER BY pinned DESC, updated_at DESC LIMIT ?`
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

  deleteMemory(memoryId: string): MemoryEntry | null {
    const existing = this.getMemory(memoryId);
    if (!existing) return null;
    this.runInTransaction(() => {
      this.db.prepare("DELETE FROM memory_entries_fts WHERE memory_id = ?").run(memoryId);
      this.db.prepare("DELETE FROM memory_entries WHERE id = ?").run(memoryId);
    });
    return existing;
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
    memoryPolicy: {
      ...DEFAULT_MEMORY_POLICY,
      ...safeJson<Partial<TeamMemoryPolicy>>(r.memory_policy_json, {}),
    },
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
    status: (r.status ? String(r.status) : "active") as MemoryStatus,
    trustLevel: (r.trust_level ? String(r.trust_level) : "ai_unverified") as MemoryTrustLevel,
    pinned: Boolean(r.pinned),
    locked: Boolean(r.locked),
    authorType: r.author_type === "human" ? "human" : "agent",
    authorAgentId: r.author_agent_id ? String(r.author_agent_id) : null,
    activeRevisionId: r.active_revision_id ? String(r.active_revision_id) : null,
    version: Number(r.version ?? 1),
    lastVerifiedAt: r.last_verified_at !== null && r.last_verified_at !== undefined ? Number(r.last_verified_at) : null,
    hitCount: Number(r.hit_count ?? 0),
    lastRecalledAt: r.last_recalled_at !== null && r.last_recalled_at !== undefined ? Number(r.last_recalled_at) : null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapMemoryRevision(r: SqlRow): MemoryRevision {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    memoryId: r.memory_id ? String(r.memory_id) : null,
    revisionNo: r.revision_no !== null && r.revision_no !== undefined ? Number(r.revision_no) : null,
    proposalKind: String(r.proposal_kind) as MemoryProposalKind,
    status: String(r.status) as MemoryRevisionStatus,
    baseVersion: r.base_version !== null && r.base_version !== undefined ? Number(r.base_version) : null,
    category: String(r.category) as MemoryCategory,
    title: String(r.title),
    content: String(r.content),
    changeSummary: r.change_summary ? String(r.change_summary) : null,
    proposerType: (r.proposer_type === "human" ? "human" : r.proposer_type === "system" ? "system" : "agent") as
      | "human"
      | "agent"
      | "system",
    proposerAgentId: r.proposer_agent_id ? String(r.proposer_agent_id) : null,
    sourceRunId: r.source_run_id ? String(r.source_run_id) : null,
    sourceTaskId: r.source_task_id ? String(r.source_task_id) : null,
    sourceMessageId: r.source_message_id ? String(r.source_message_id) : null,
    reviewNote: r.review_note ? String(r.review_note) : null,
    reviewedAt: r.reviewed_at !== null && r.reviewed_at !== undefined ? Number(r.reviewed_at) : null,
    createdAt: Number(r.created_at),
  };
}

function mapMemoryRecall(r: SqlRow): MemoryRecallSummary {
  return {
    id: Number(r.id),
    memoryId: String(r.memory_id),
    memoryVersion: Number(r.memory_version ?? 1),
    agentId: String(r.agent_id),
    runId: String(r.run_id),
    channel: r.channel === "mcp_read" ? "mcp_read" : "context_builder",
    createdAt: Number(r.created_at),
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
