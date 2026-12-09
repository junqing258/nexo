import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { EngineStreamEvent } from "@nexo/shared";
import { NexoDatabase } from "@nexo/storage-sqlite";
import { GitWorktreeManager } from "@nexo/workspace-git";
import { AgentManager } from "../agent-manager.js";
import { parseMentionedAgents, resolveTargetsForHumanMessage } from "../router.js";

describe("Hybrid Routing & Agent Lifecycle", () => {
  it("routes unmentioned messages to Chief/Lead, @mentions directly, and supports manual_only", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt-routing"));
    const manager = new AgentManager({
      db,
      git,
      secrets: { getApiKey: () => undefined },
      runtimeMode: "demo",
    });

    const snap = await manager.createTeam({
      name: "AI 软件开发团队",
      repoPath: os.tmpdir(),
      templateId: "software-dev-team",
    });

    const pm = snap.agents.find((a) => a.role === "pm")!;
    const architect = snap.agents.find((a) => a.role === "architect")!;
    const dev = snap.agents.find((a) => a.role === "developer")!;

    // Default subagent policy
    expect(pm.allowNativeSubagents).toBe(false);
    expect(architect.allowNativeSubagents).toBe(true);
    expect(dev.allowNativeSubagents).toBe(true);

    // Unmentioned -> default coordinator (PM)
    const r1 = resolveTargetsForHumanMessage(snap.team, "开发一个多租户 CRM", snap.agents);
    expect(r1).toEqual({ mode: "coordinator", targetAgentIds: [pm.id] });

    // Single explicit @mention -> direct (skip coordinator)
    const r2 = resolveTargetsForHumanMessage(snap.team, "@研发工程师 请修复 RLS 策略", snap.agents);
    expect(r2).toEqual({ mode: "direct", targetAgentIds: [dev.id] });

    // Multiple @mentions & role alias
    const multi = parseMentionedAgents("@架构师 @developer 请对齐接口", snap.agents);
    expect(multi.map((a) => a.id)).toEqual([architect.id, dev.id]);

    // manual_only with no @mention -> returns hint without waking anyone
    const manualTeam = db.updateTeam(snap.team.id, { coordinatorMode: "manual_only" });
    const r3 = resolveTargetsForHumanMessage(manualTeam, "没有提及任何人", snap.agents);
    expect(r3.mode).toBe("none");
    expect(r3.targetAgentIds).toHaveLength(0);
    expect(r3.systemHint).toBeTruthy();

    // Pause / resume / resetSession / update subagent toggle
    const paused = await manager.pauseAgent(dev.id);
    expect(paused.status).toBe("paused");
    const resumed = await manager.resumeAgent(dev.id);
    expect(resumed.status).toBe("idle");

    db.updateAgentSession(dev.id, "sess-123");
    expect(manager.resetAgentSession(dev.id).sessionId).toBeNull();
    expect((await manager.updateAgent(pm.id, { allowNativeSubagents: true })).allowNativeSubagents).toBe(true);

    // Switching an agent's runtime clears incompatible sessionId
    db.updateAgentSession(dev.id, "codex-thread-xyz");
    const switched = await manager.updateAgent(dev.id, { runtime: "claude" });
    expect(switched.sessionId).toBeNull();

    db.close();
  });

  it("supports creating, updating, and deleting team agents with stream sync", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt-crud"));
    const manager = new AgentManager({
      db,
      git,
      secrets: { getApiKey: () => undefined },
      runtimeMode: "demo",
    });

    const syncedEvents: Array<Extract<EngineStreamEvent, { type: "team.agents.synced" }>> = [];
    manager.on("stream", (ev: EngineStreamEvent) => {
      if (ev.type === "team.agents.synced") syncedEvents.push(ev);
    });

    const snap = await manager.createTeam({
      name: "成员管理测试团队",
      repoPath: os.tmpdir(),
      templateId: "software-dev-team",
    });

    // Create a new custom agent
    const reviewer = await manager.createAgent(snap.team.id, {
      name: "代码审查员",
      role: "reviewer",
      avatarIcon: "shield-check",
      systemPrompt: "审查代码质量与安全性",
      runtime: "claude",
      accessMode: "read_only",
      skills: ["code-review"],
    });
    expect(reviewer.name).toBe("代码审查员");
    expect(db.listAgents(snap.team.id)).toHaveLength(5);
    expect(syncedEvents.at(-1)?.agents).toHaveLength(5);

    // Update the agent: rename, promote to coordinator, change skills
    const edited = await manager.updateAgent(reviewer.id, {
      name: "首席审查官",
      isCoordinator: true,
      skills: ["code-review", "security"],
      model: "claude-sonnet-4-5",
    });
    expect(edited.name).toBe("首席审查官");
    expect(edited.isCoordinator).toBe(true);
    expect(edited.model).toBe("claude-sonnet-4-5");
    expect(db.getTeam(snap.team.id)?.coordinatorAgentId).toBe(reviewer.id);

    // Delete the coordinator agent and verify routing hints gracefully
    await manager.deleteAgent(reviewer.id);
    expect(db.getAgent(reviewer.id)).toBeNull();
    expect(db.listAgents(snap.team.id)).toHaveLength(4);
    expect(syncedEvents.at(-1)?.deletedAgentId).toBe(reviewer.id);

    const updatedTeam = db.getTeam(snap.team.id)!;
    expect(updatedTeam.coordinatorAgentId).toBeNull();
    const route = resolveTargetsForHumanMessage(updatedTeam, "没有 @ 任何人", db.listAgents(snap.team.id));
    expect(route.mode).toBe("none");
    expect(route.systemHint).toContain("默认协调者");

    db.close();
  });

  it("persists file attachments on human messages including attachment-only sends", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt-att"));
    const manager = new AgentManager({
      db,
      git,
      secrets: { getApiKey: () => undefined },
      runtimeMode: "demo",
    });

    const snap = await manager.createTeam({
      name: "附件测试团队",
      repoPath: os.tmpdir(),
      templateId: "software-dev-team",
    });
    // Switch to manual_only so we test message persistence without running background turns
    db.updateTeam(snap.team.id, { coordinatorMode: "manual_only" });

    const msg = await manager.handleHumanMessage(snap.team.id, "", {
      attachments: [
        {
          id: "att-1",
          name: "requirements.md",
          path: "/tmp/requirements.md",
          size: 512,
          mimeType: "text/markdown",
          kind: "text",
        },
      ],
    });

    expect(msg.content).toContain("1 个文件");
    expect(msg.metadata.attachments).toHaveLength(1);
    expect(msg.metadata.attachments?.[0]?.name).toBe("requirements.md");

    const stored = db.listMessages(snap.team.id).find((m) => m.id === msg.id);
    expect(stored?.metadata.attachments?.[0]?.path).toBe("/tmp/requirements.md");
    db.close();
  });

  it("triggers max_hops circuit breaker and blocks runaway delegation loops", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt-guard"));
    const manager = new AgentManager({
      db,
      git,
      secrets: { getApiKey: () => undefined },
      runtimeMode: "demo",
    });
    await manager.start();

    const guardrails: Array<Extract<EngineStreamEvent, { type: "guardrail.triggered" }>> = [];
    manager.on("stream", (ev: EngineStreamEvent) => {
      if (ev.type === "guardrail.triggered") guardrails.push(ev);
    });

    const snap = await manager.createTeam({
      name: "熔断测试团队",
      repoPath: os.tmpdir(),
      templateId: "software-dev-team",
    });

    // Restrict maxHops to 2 so PM -> Architect -> Dev -> QA triggers max_hops circuit break
    db.updateTeam(snap.team.id, { budgetPolicy: { maxHops: 2 } });

    try {
      await manager.handleHumanMessage(snap.team.id, "开发一个支持多租户的 AI 客户管理系统。");

      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline && guardrails.length === 0) {
        await new Promise((r) => setTimeout(r, 100));
      }

      expect(guardrails.length).toBeGreaterThanOrEqual(1);
      expect(guardrails[0]!.guardrailType).toBe("max_hops");

      const sysMsgs = db.listMessages(snap.team.id).filter((m) => m.senderType === "system");
      expect(sysMsgs.some((m) => m.content.includes("熔断保护触发"))).toBe(true);
    } finally {
      await manager.stop();
      db.close();
    }
  });
});

describe("End-to-End Heterogeneous Multi-Agent Workflow", () => {
  it("completes PM -> Architect -> Dev -> QA -> waiting_for_fix -> Fix -> Retest loop", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt-e2e"));
    const manager = new AgentManager({
      db,
      git,
      secrets: { getApiKey: () => undefined },
      runtimeMode: "demo",
    });
    await manager.start();

    const seenWaitingForFix: boolean[] = [];
    const notifications: string[] = [];

    manager.on("stream", (ev: EngineStreamEvent) => {
      if (ev.type === "agent.status.updated" && ev.waitingReason === "waiting_for_fix") {
        seenWaitingForFix.push(true);
      }
    });
    manager.on("notify", (ev: { eventType: string }) => {
      notifications.push(ev.eventType);
    });

    const snap = await manager.createTeam({
      name: "AI 软件开发团队",
      repoPath: os.tmpdir(),
      templateId: "software-dev-team",
    });

    try {
      await manager.handleHumanMessage(snap.team.id, "开发一个支持多租户的 AI 客户管理系统。");

      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const msgs = db.listMessages(snap.team.id);
        const agents = db.listAgents(snap.team.id);
        if (
          msgs.some((m) => m.content.includes("复测全部通过")) &&
          agents.every((a) => a.status === "idle")
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }

      const finalMsgs = db.listMessages(snap.team.id);
      const memories = db.listMemories(snap.team.id);
      const finalAgents = db.listAgents(snap.team.id);

      expect(finalMsgs.some((m) => m.content.includes("需求已拆解"))).toBe(true);
      expect(finalMsgs.some((m) => m.content.includes("PostgreSQL RLS"))).toBe(true);
      expect(finalMsgs.some((m) => m.content.includes("数据库迁移和核心 API"))).toBe(true);
      expect(finalMsgs.some((m) => m.content.includes("租户权限隔离问题"))).toBe(true);
      expect(finalMsgs.some((m) => m.content.includes("复测全部通过"))).toBe(true);
      expect(seenWaitingForFix.length).toBeGreaterThan(0);
      expect(memories.some((m) => m.category === "architecture_decision")).toBe(true);
      expect(finalAgents.every((a) => a.status === "idle")).toBe(true);
      expect(notifications).toContain("task_completed");
    } finally {
      await manager.stop();
      db.close();
    }
  });
});
