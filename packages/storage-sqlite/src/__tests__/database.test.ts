import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { NexoDatabase } from "../database.js";

describe("@nexo/storage-sqlite NexoDatabase", () => {
  it("handles team & agent CRUD, coordinator handoff, and automatic column migrations", () => {
    const tmpPath = path.join(os.tmpdir(), `nexo-migrate-${Date.now()}.db`);
    const legacy = new DatabaseSync(tmpPath);
    legacy.exec(`
      CREATE TABLE teams (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, repo_path TEXT NOT NULL,
        default_branch TEXT NOT NULL DEFAULT 'main', coordinator_mode TEXT NOT NULL DEFAULT 'role_lead',
        coordinator_agent_id TEXT NULL, budget_policy_json TEXT NOT NULL DEFAULT '{}',
        archived_at INTEGER NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE agents (
        id TEXT PRIMARY KEY, team_id TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
        is_coordinator INTEGER NOT NULL DEFAULT 0, avatar_icon TEXT NOT NULL DEFAULT 'bot',
        accent_color TEXT NOT NULL DEFAULT '#22c55e', system_prompt TEXT NOT NULL,
        runtime TEXT NOT NULL, model TEXT NULL, session_id TEXT NULL, last_read_seq INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'idle', waiting_reason TEXT NULL, waiting_task_id TEXT NULL,
        worktree_path TEXT NULL, worktree_branch TEXT NULL, access_mode TEXT NOT NULL DEFAULT 'read_only',
        skills_json TEXT NOT NULL DEFAULT '[]', budget_config_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
    `);
    legacy.close();

    try {
      const db = new NexoDatabase(tmpPath);
      const team = db.createTeam({ name: "迁移验证团队", repoPath: "/tmp/repo" });
      const pm = db.createAgent(team.id, {
        name: "PM",
        role: "pm",
        isCoordinator: true,
        systemPrompt: "pm prompt",
        runtime: "claude",
      });
      const dev = db.createAgent(team.id, {
        name: "Dev",
        role: "developer",
        systemPrompt: "dev prompt",
        runtime: "codex",
        providerId: "cc-switch:tokenrouter",
        allowNativeSubagents: true,
      });

      expect(pm.providerId).toBe("cc-switch:active");
      expect(pm.allowNativeSubagents).toBe(false);
      expect(dev.providerId).toBe("cc-switch:tokenrouter");
      expect(dev.allowNativeSubagents).toBe(true);

      // Switching coordinator updates both team and agent flags
      db.updateTeam(team.id, { coordinatorAgentId: dev.id });
      expect(db.getAgent(pm.id)?.isCoordinator).toBe(false);
      expect(db.getAgent(dev.id)?.isCoordinator).toBe(true);

      db.close();
    } finally {
      fs.rmSync(tmpPath, { force: true });
      fs.rmSync(`${tmpPath}-wal`, { force: true });
      fs.rmSync(`${tmpPath}-shm`, { force: true });
    }
  });

  it("enforces monotonic message seq and clientMsgId idempotency", () => {
    const db = new NexoDatabase(":memory:");
    const team = db.createTeam({ name: "Msg Team", repoPath: "/tmp/repo" });

    const m1 = db.appendMessage({
      teamId: team.id,
      clientMsgId: "cli-001",
      senderType: "human",
      content: "第一条消息",
    });
    const m1Dup = db.appendMessage({
      teamId: team.id,
      clientMsgId: "cli-001",
      senderType: "human",
      content: "重复发送",
    });
    const m2 = db.appendMessage({
      teamId: team.id,
      senderType: "human",
      content: "第二条消息",
    });

    expect(m1.seq).toBe(1);
    expect(m1Dup.id).toBe(m1.id);
    expect(m2.seq).toBe(2);
    expect(db.listMessages(team.id, { afterSeq: 1 })).toHaveLength(1);
    db.close();
  });

  it("supports FTS5 + CJK shared memory search and versioned updates", () => {
    const db = new NexoDatabase(":memory:");
    const team = db.createTeam({ name: "Mem Team", repoPath: "/tmp/repo" });

    const v1 = db.writeMemory({
      teamId: team.id,
      category: "architecture_decision",
      title: "多租户权限隔离方案",
      content: "采用 PostgreSQL RLS 策略实现行级隔离。",
    });
    expect(v1.version).toBe(1);

    const v2 = db.writeMemory({
      teamId: team.id,
      category: "architecture_decision",
      title: "多租户权限隔离方案",
      content: "采用 PostgreSQL RLS + WITH CHECK 策略实现双向隔离。",
    });
    expect(v2.id).toBe(v1.id);
    expect(v2.version).toBe(2);

    const hits = db.searchMemories(team.id, "RLS 隔离");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.content).toContain("WITH CHECK");

    const cjkHits = db.searchMemories(team.id, "权限隔离");
    expect(cjkHits).toHaveLength(1);

    db.deleteMemory(v1.id);
    expect(db.listMemories(team.id)).toHaveLength(0);
    db.close();
  });

  it("orders persistent queue by priority then FIFO and recovers cleanly from crash", () => {
    const db = new NexoDatabase(":memory:");
    const team = db.createTeam({ name: "Queue Team", repoPath: "/tmp/repo" });
    const dev = db.createAgent(team.id, {
      name: "Dev",
      role: "developer",
      systemPrompt: "dev",
      runtime: "codex",
    });

    db.enqueueAgentEvent({ teamId: team.id, agentId: dev.id, eventType: "task_assigned", priority: 10, payload: { n: 1 } });
    db.enqueueAgentEvent({ teamId: team.id, agentId: dev.id, eventType: "human_message", priority: 100, payload: { n: 2 } });
    db.enqueueAgentEvent({ teamId: team.id, agentId: dev.id, eventType: "task_assigned", priority: 10, payload: { n: 3 } });

    expect(db.getQueueDepth(dev.id)).toBe(3);

    const first = db.claimNextQueueEvent(dev.id)!;
    expect(first.payload.n).toBe(2); // high priority first

    // Simulate unclean crash while running
    db.updateAgentState(dev.id, "running");
    const run = db.createExecutionRun({ teamId: team.id, agentId: dev.id, runtime: "codex" });

    db.recoverFromUncleanShutdown();
    expect(db.getAgent(dev.id)?.status).toBe("idle");
    // Unfinished processing event goes back to pending
    const reclaimed = db.claimNextQueueEvent(dev.id)!;
    expect(reclaimed.id).toBe(first.id);
    db.completeQueueEvent(reclaimed.id, "done");

    const metrics = db.getTeamMetricsSummary(team.id);
    expect(metrics.totalRuns).toBe(1);
    expect(run.id).toBeTruthy();
    expect(db.getExecutionRun(run.id)?.id).toBe(run.id);
    expect(db.listExecutionRuns(team.id)).toHaveLength(1);
    expect(db.listExecutionRuns(team.id, { agentId: dev.id })).toHaveLength(1);

    db.close();
  });

  it("protects default native notification channel from deletion and logs deliveries", () => {
    const db = new NexoDatabase(":memory:");
    const channels = db.listNotificationChannels();
    expect(channels).toHaveLength(1);
    expect(channels[0]!.type).toBe("native");

    expect(() => db.deleteNotificationChannel(channels[0]!.id)).toThrow();

    const custom = db.upsertNotificationChannel({
      name: "ntfy",
      type: "ntfy",
      enabled: true,
      events: ["approval_required"],
      config: { url: "https://ntfy.sh/demo" },
    });
    db.recordNotificationLog({
      channelId: custom.id,
      eventType: "approval_required",
      title: "Test",
      ok: true,
      httpStatus: 200,
    });

    expect(db.getNotificationChannel(custom.id)?.lastStatus).toBe("ok");
    expect(db.listNotificationLogs(10)).toHaveLength(1);

    db.deleteNotificationChannel(custom.id);
    expect(db.listNotificationChannels()).toHaveLength(1);
    db.close();
  });

  it("supports agent update (icon/color/coordinator unset), duplicate validation, and clean deletion", () => {
    const db = new NexoDatabase(":memory:");
    const team = db.createTeam({ name: "Agent CRUD Team", repoPath: "/tmp/repo" });
    const pm = db.createAgent(team.id, {
      name: "产品经理",
      role: "pm",
      isCoordinator: true,
      systemPrompt: "pm prompt",
      runtime: "claude",
    });
    const dev = db.createAgent(team.id, {
      name: "研发工程师",
      role: "developer",
      systemPrompt: "dev prompt",
      runtime: "codex",
    });

    // Reject duplicate name within the same team
    expect(() =>
      db.createAgent(team.id, {
        name: "产品经理",
        role: "pm2",
        systemPrompt: "dup",
        runtime: "claude",
      })
    ).toThrow(/已存在/);

    // Update avatarIcon, accentColor, skills, and transfer coordinator
    const updatedDev = db.updateAgent(dev.id, {
      name: "全栈工程师",
      avatarIcon: "sparkles",
      accentColor: "#0ea5e9",
      isCoordinator: true,
      skills: ["typescript", "react"],
    });
    expect(updatedDev.name).toBe("全栈工程师");
    expect(updatedDev.avatarIcon).toBe("sparkles");
    expect(updatedDev.accentColor).toBe("#0ea5e9");
    expect(updatedDev.isCoordinator).toBe(true);
    expect(updatedDev.skills).toEqual(["typescript", "react"]);
    expect(db.getTeam(team.id)?.coordinatorAgentId).toBe(dev.id);
    expect(db.getAgent(pm.id)?.isCoordinator).toBe(false);

    // Unsetting isCoordinator clears team.coordinatorAgentId
    const demoted = db.updateAgent(dev.id, { isCoordinator: false });
    expect(demoted.isCoordinator).toBe(false);
    expect(db.getTeam(team.id)?.coordinatorAgentId).toBeNull();

    // Re-promote dev, create message + memory + blocking task, then delete dev
    db.updateAgent(dev.id, { isCoordinator: true });
    db.appendMessage({
      teamId: team.id,
      senderType: "agent",
      senderAgentId: dev.id,
      content: "完成编码",
    });
    db.writeMemory({
      teamId: team.id,
      category: "general",
      title: "部署说明",
      content: "docker compose up",
      authorAgentId: dev.id,
    });
    const task = db.createTask({
      teamId: team.id,
      rootRequestId: "req-1",
      creatorType: "agent",
      creatorAgentId: pm.id,
      assigneeAgentId: dev.id,
      title: "修复缺陷",
      description: "Fix bug",
      blocksCreator: true,
    });
    db.updateAgentState(pm.id, "waiting", "waiting_for_fix", task.id);

    const deleted = db.deleteAgent(dev.id);
    expect(deleted.id).toBe(dev.id);
    expect(db.getAgent(dev.id)).toBeNull();
    expect(db.getTeam(team.id)?.coordinatorAgentId).toBeNull();

    // Peer agent waiting on deleted agent's task is cleanly unblocked
    const refreshedPm = db.getAgent(pm.id)!;
    expect(refreshedPm.status).toBe("idle");
    expect(refreshedPm.waitingReason).toBeNull();
    expect(refreshedPm.waitingTaskId).toBeNull();

    // Historical messages and shared memories are preserved
    expect(db.listMessages(team.id)).toHaveLength(1);
    expect(db.listMessages(team.id)[0]!.senderAgentId).toBeNull();
    expect(db.listMemories(team.id)).toHaveLength(1);
    expect(db.listMemories(team.id)[0]!.authorAgentId).toBeNull();

    expect(() => db.deleteAgent("non-existent")).toThrow();
    db.close();
  });

  it("persists agent context usage, clears it on session reset or runtime switch, and records run snapshots", () => {
    const db = new NexoDatabase(":memory:");
    const team = db.createTeam({ name: "Context Team", repoPath: "/tmp/repo" });
    const dev = db.createAgent(team.id, {
      name: "研发工程师",
      role: "developer",
      systemPrompt: "dev",
      runtime: "codex",
    });

    expect(dev.contextUsage).toBeNull();

    const updated = db.updateAgentContextUsage(dev.id, {
      usedTokens: 48_000,
      windowTokens: 258_400,
      updatedAt: 123456,
    });
    expect(updated.contextUsage).toEqual({
      usedTokens: 48_000,
      windowTokens: 258_400,
      updatedAt: 123456,
    });

    const run = db.createExecutionRun({ teamId: team.id, agentId: dev.id, runtime: "codex" });
    db.finishExecutionRun(run.id, {
      status: "completed",
      inputTokens: 120_000,
      outputTokens: 1_500,
      contextUsedTokens: 48_000,
      contextWindowTokens: 258_400,
      costUsd: 0.05,
    });
    const savedRun = db.getExecutionRun(run.id)!;
    expect(savedRun.contextUsedTokens).toBe(48_000);
    expect(savedRun.contextWindowTokens).toBe(258_400);

    // Session reset clears context usage
    const afterReset = db.updateAgentSession(dev.id, null);
    expect(afterReset.contextUsage).toBeNull();

    // Runtime switch also clears context usage
    db.updateAgentContextUsage(dev.id, { usedTokens: 90_000, windowTokens: 258_400, updatedAt: 222 });
    const switched = db.updateAgent(dev.id, { runtime: "claude" });
    expect(switched.sessionId).toBeNull();
    expect(switched.contextUsage).toBeNull();

    db.close();
  });

  it("supports default-active memory writes, human edit/lock conflict interception, soft disable, rollback, and correction tracking", () => {
    const db = new NexoDatabase(":memory:");
    const team = db.createTeam({ name: "Memory Governance Team", repoPath: "/tmp/repo" });
    const architect = db.createAgent(team.id, {
      name: "架构师",
      role: "architect",
      systemPrompt: "arch",
      runtime: "claude",
    });
    const dev = db.createAgent(team.id, {
      name: "研发工程师",
      role: "developer",
      systemPrompt: "dev",
      runtime: "codex",
    });

    // 1. Default auto_apply: AI write takes effect immediately as ai_unverified with applied revision
    const r1 = db.proposeOrApplyMemory({
      teamId: team.id,
      category: "architecture_decision",
      title: "多租户隔离方案",
      content: "使用 tenant_id 字段做 RLS 隔离",
      authorAgentId: architect.id,
      reason: "初版架构设计",
    });
    expect(r1.applied).toBe(true);
    expect(r1.status).toBe("applied");
    expect(r1.entry?.trustLevel).toBe("ai_unverified");
    expect(r1.entry?.locked).toBe(false);
    expect(r1.entry?.version).toBe(1);

    // Record recall by Dev on v1
    const devRun = db.createExecutionRun({ teamId: team.id, agentId: dev.id, runtime: "codex" });
    db.recordMemoryRecalls({
      teamId: team.id,
      agentId: dev.id,
      runId: devRun.id,
      channel: "context_builder",
      entries: [r1.entry!],
    });
    expect(db.getMemory(r1.entry!.id)?.hitCount).toBe(1);

    // 2. Human edits and corrects memory -> version=2, human_verified, auto-locked
    const edited = db.updateHumanMemory(r1.entry!.id, {
      content: "租户字段统一为 org_id，禁止使用 tenant_id",
      reason: "纠正租户字段命名",
    });
    expect(edited.version).toBe(2);
    expect(edited.trustLevel).toBe("human_verified");
    expect(edited.locked).toBe(true);

    // Dev should now receive a correction notice referencing v1 -> v2
    const corrections = db.listMemoryCorrectionsForAgent(team.id, dev.id);
    expect(corrections).toHaveLength(1);
    expect(corrections[0]!.recalledVersion).toBe(1);
    expect(corrections[0]!.entry.version).toBe(2);
    expect(corrections[0]!.latestChangeSummary).toBe("纠正租户字段命名");

    // 3. AI tries to overwrite locked memory -> active entry stays untouched, pending revision created
    const conflict1 = db.proposeOrApplyMemory({
      teamId: team.id,
      category: "architecture_decision",
      title: "多租户隔离方案",
      content: "改回 tenant_id",
      authorAgentId: dev.id,
      reason: "误判字段",
    });
    expect(conflict1.applied).toBe(false);
    expect(conflict1.status).toBe("pending_review");
    expect(db.getMemory(edited.id)?.content).toBe("租户字段统一为 org_id，禁止使用 tenant_id");
    expect(db.listPendingMemoryRevisions(team.id)).toHaveLength(1);

    // Second write by same agent supersedes first pending revision instead of spamming
    const conflict2 = db.proposeOrApplyMemory({
      teamId: team.id,
      category: "architecture_decision",
      title: "多租户隔离方案",
      content: "建议使用 org_id + composite index",
      authorAgentId: dev.id,
      reason: "补充复合索引建议",
    });
    expect(db.listPendingMemoryRevisions(team.id)).toHaveLength(1);
    expect(db.getMemoryRevision(conflict1.revision.id)?.status).toBe("superseded");

    // Human approves with edits -> v3, locked, status=approved_with_edits
    const approved = db.approveMemoryRevision(conflict2.revision.id, {
      content: "租户字段统一为 org_id，并在所有租户表建立 (org_id, id) 复合索引",
      reviewNote: "采纳索引建议",
    });
    expect(approved.entry.version).toBe(3);
    expect(approved.revision.status).toBe("approved_with_edits");
    expect(db.listPendingMemoryRevisions(team.id)).toHaveLength(0);

    // 4. Soft disable removes from searchMemories (FTS5 + LIKE), re-enabling restores it
    db.setMemoryStatus(edited.id, "disabled");
    expect(db.searchMemories(team.id, "org_id")).toHaveLength(0);
    expect(db.searchMemories(team.id, "多租户")).toHaveLength(0);

    db.setMemoryStatus(edited.id, "active");
    expect(db.searchMemories(team.id, "org_id")).toHaveLength(1);

    // 5. Rollback to v1 restores v1 content as v4 and stays locked
    const history = db.getMemoryHistory(edited.id)!;
    const v1Rev = history.revisions.find((r) => r.revisionNo === 1)!;
    const rolled = db.rollbackMemory(edited.id, v1Rev.id, { reason: "测试回滚" });
    expect(rolled.version).toBe(4);
    expect(rolled.content).toBe("使用 tenant_id 字段做 RLS 隔离");
    expect(rolled.locked).toBe(true);
    expect(db.searchMemories(team.id, "tenant_id")).toHaveLength(1);

    // 6. Strict review_required mode queues even new unlocked memories
    db.updateTeam(team.id, { memoryPolicy: { reviewMode: "review_required" } });
    const strictProposal = db.proposeOrApplyMemory({
      teamId: team.id,
      category: "coding_standard",
      title: "严格模式测试",
      content: "需要人类先审核",
      authorAgentId: architect.id,
    });
    expect(strictProposal.applied).toBe(false);
    expect(db.searchMemories(team.id, "严格模式测试")).toHaveLength(0);
    const rejected = db.rejectMemoryRevision(strictProposal.revision.id, "不需要");
    expect(rejected.status).toBe("rejected");
    expect(db.listPendingMemoryRevisions(team.id)).toHaveLength(0);

    db.close();
  });
});
