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
    expect(manager.updateAgent(pm.id, { allowNativeSubagents: true }).allowNativeSubagents).toBe(true);

    // Switching an agent's runtime clears incompatible sessionId
    db.updateAgentSession(dev.id, "codex-thread-xyz");
    const switched = manager.updateAgent(dev.id, { runtime: "claude" });
    expect(switched.sessionId).toBeNull();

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
