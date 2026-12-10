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

    // Multiple @mentions & role alias (and ignore email/identifier false positives)
    const multi = parseMentionedAgents("@架构师 @developer 请对齐接口", snap.agents);
    expect(multi.map((a) => a.id)).toEqual([architect.id, dev.id]);
    expect(parseMentionedAgents("请联系 admin@pm.com 或 @pm2 查看文档", snap.agents)).toHaveLength(0);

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
    const seenContextUpdates: Array<{ agentId: string; usedTokens: number; windowTokens: number }> = [];
    const notifications: string[] = [];

    manager.on("stream", (ev: EngineStreamEvent) => {
      if (ev.type === "agent.status.updated" && ev.waitingReason === "waiting_for_fix") {
        seenWaitingForFix.push(true);
      }
      if (ev.type === "agent.context.updated" && ev.contextUsage) {
        seenContextUpdates.push({
          agentId: ev.agentId,
          usedTokens: ev.contextUsage.usedTokens,
          windowTokens: ev.contextUsage.windowTokens,
        });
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
      expect(seenContextUpdates.length).toBeGreaterThan(0);
      expect(finalAgents.every((a) => (a.contextUsage?.usedTokens ?? 0) > 0)).toBe(true);
      expect(notifications).toContain("task_completed");
    } finally {
      await manager.stop();
      db.close();
    }
  });
});

describe("Slash Commands Execution & Routing", () => {
  it("executes built-in control commands locally without waking agents, and expands custom/skill commands", async () => {
    const fs = await import("node:fs");
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-slash-repo-"));
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-slash-data-"));

    fs.mkdirSync(path.join(tmpRepo, ".claude", "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRepo, ".claude", "commands", "audit.md"),
      "---\ndescription: 安全审计\nargument-hint: \"<target>\"\n---\n\n请对 $ARGUMENTS 进行全面安全审计。",
      "utf8"
    );

    fs.mkdirSync(path.join(tmpData, "skills", "clean-code"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpData, "skills", "clean-code", "SKILL.md"),
      "---\nname: clean-code\ndescription: 清理冗余代码\n---\n\n按步骤重构。",
      "utf8"
    );

    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt-slash"));
    const manager = new AgentManager({
      db,
      git,
      dataDir: tmpData,
      secrets: { getApiKey: () => undefined },
      runtimeMode: "demo",
    });
    await manager.start();

    try {
      const snap = await manager.createTeam({
        name: "Slash 测试团队",
        repoPath: tmpRepo,
        templateId: "software-dev-team",
      });
      const dev = snap.agents.find((a) => a.role === "developer")!;
      const pm = snap.agents.find((a) => a.role === "pm")!;

      // Discover list includes builtin, project custom command, and nexo skill
      const listed = manager.listSlashCommands(snap.team.id);
      expect(listed.some((c) => c.name === "help" && c.kind === "builtin")).toBe(true);
      expect(listed.some((c) => c.name === "audit" && c.kind === "command")).toBe(true);
      expect(listed.some((c) => c.name === "clean-code" && c.kind === "skill")).toBe(true);

      // 1. Builtin /help runs locally (no tasks created)
      const helpMsg = await manager.handleHumanMessage(snap.team.id, "/help");
      expect(helpMsg.metadata.slashCommand?.name).toBe("help");
      expect(db.listTasks(snap.team.id)).toHaveLength(0);
      const msgsAfterHelp = db.listMessages(snap.team.id);
      expect(msgsAfterHelp.at(-1)?.senderType).toBe("system");
      expect(msgsAfterHelp.at(-1)?.content).toContain("/audit");
      expect(msgsAfterHelp.at(-1)?.content).toContain("/clean-code");

      // 2. Builtin /pause & /resume targeting @developer via both `@Agent /cmd` and `/cmd @Agent`
      await manager.handleHumanMessage(snap.team.id, `@${dev.name} /pause`);
      expect(db.getAgent(dev.id)?.status).toBe("paused");
      await manager.handleHumanMessage(snap.team.id, `/resume @${dev.name}`);
      expect(db.getAgent(dev.id)?.status).toBe("idle");

      // 3. Builtin /reset defaults to coordinator and supports --all
      db.updateAgentSession(pm.id, "sess-pm");
      db.updateAgentSession(dev.id, "sess-dev");
      await manager.handleHumanMessage(snap.team.id, "/reset");
      expect(db.getAgent(pm.id)?.sessionId).toBeNull();
      expect(db.getAgent(dev.id)?.sessionId).toBe("sess-dev");
      await manager.handleHumanMessage(snap.team.id, "/reset --all");
      expect(db.getAgent(dev.id)?.sessionId).toBeNull();

      // 4. Builtin /status, /cost, /memory (including context capacity display + /reset clear)
      db.updateAgentContextUsage(dev.id, {
        usedTokens: 170_000,
        windowTokens: 200_000,
        updatedAt: Date.now(),
      });
      await manager.handleHumanMessage(snap.team.id, "/status");
      const statusContent = db.listMessages(snap.team.id).at(-1)?.content ?? "";
      expect(statusContent).toContain("团队状态");
      expect(statusContent).toContain("上下文容量");
      expect(statusContent).toContain("170k / 200k (85%)");
      expect(statusContent).toContain("/reset");

      await manager.handleHumanMessage(snap.team.id, `/reset @${dev.name}`);
      expect(db.getAgent(dev.id)?.contextUsage).toBeNull();

      await manager.handleHumanMessage(snap.team.id, "/cost");
      expect(db.listMessages(snap.team.id).at(-1)?.content).toContain("团队用量与费用");
      db.writeMemory({
        teamId: snap.team.id,
        category: "coding_standard",
        title: "禁止明文密钥",
        content: "所有 API Key 必须通过 SecretStore 加密保存",
        authorAgentId: null,
      });
      await manager.handleHumanMessage(snap.team.id, "/memory 密钥");
      expect(db.listMessages(snap.team.id).at(-1)?.content).toContain("禁止明文密钥");

      // 5. Unknown slash command returns hint and does NOT create a task
      await manager.handleHumanMessage(snap.team.id, "/nonexistent-cmd");
      expect(db.listMessages(snap.team.id).at(-1)?.content).toContain("未识别的命令");
      expect(db.listTasks(snap.team.id)).toHaveLength(0);

      // 6. Custom command `/audit @研发工程师 登录接口` expands prompt and routes directly to dev
      await manager.handleHumanMessage(snap.team.id, `/audit @${dev.name} 登录接口`);
      const tasksAfterAudit = db.listTasks(snap.team.id);
      const auditTask = tasksAfterAudit.find((t) => t.title.startsWith("/audit"));
      expect(auditTask).toBeDefined();
      expect(auditTask?.assigneeAgentId).toBe(dev.id);
      expect(auditTask?.description).toContain("请对 登录接口 进行全面安全审计。");

      // 7. Skill command `@研发工程师 /clean-code 重构 util.ts` expands skill instruction and routes to dev
      await manager.handleHumanMessage(snap.team.id, `@${dev.name} /clean-code 重构 util.ts`);
      const skillTask = db.listTasks(snap.team.id).find((t) => t.title.startsWith("/clean-code"));
      expect(skillTask).toBeDefined();
      expect(skillTask?.assigneeAgentId).toBe(dev.id);
      expect(skillTask?.description).toContain("SKILL.md");
      expect(skillTask?.description).toContain("重构 util.ts");
    } finally {
      await manager.stop();
      db.close();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
      fs.rmSync(tmpData, { recursive: true, force: true });
    }
  });
});

describe("Minimal-Necessary Delegation & /quick Mode", () => {
  it("answers simple L0 questions directly without waking downstream agents", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt-l0"));
    const manager = new AgentManager({
      db,
      git,
      secrets: { getApiKey: () => undefined },
      runtimeMode: "demo",
    });
    await manager.start();

    try {
      const snap = await manager.createTeam({
        name: "轻量问答团队",
        repoPath: os.tmpdir(),
        templateId: "software-dev-team",
      });
      const pm = snap.agents.find((a) => a.role === "pm")!;

      await manager.handleHumanMessage(snap.team.id, "你好，这个项目怎么启动？");

      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const msgs = db.listMessages(snap.team.id);
        const agents = db.listAgents(snap.team.id);
        if (
          msgs.some((m) => m.senderAgentId === pm.id) &&
          agents.every((a) => a.status === "idle")
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 80));
      }

      const tasks = db.listTasks(snap.team.id);
      const runs = db.listExecutionRuns(snap.team.id);
      expect(tasks).toHaveLength(1);
      expect(tasks[0]!.assigneeAgentId).toBe(pm.id);
      expect(runs).toHaveLength(1);
      expect(runs[0]!.agentId).toBe(pm.id);
    } finally {
      await manager.stop();
      db.close();
    }
  });

  it("skips Architect and QA on simple L1 edits and ignores plain-text @mentions in agent replies", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt-l1"));
    const manager = new AgentManager({
      db,
      git,
      secrets: { getApiKey: () => undefined },
      runtimeMode: "demo",
    });
    await manager.start();

    try {
      const snap = await manager.createTeam({
        name: "单点修改团队",
        repoPath: os.tmpdir(),
        templateId: "software-dev-team",
      });
      const pm = snap.agents.find((a) => a.role === "pm")!;
      const architect = snap.agents.find((a) => a.role === "architect")!;
      const dev = snap.agents.find((a) => a.role === "developer")!;
      const qa = snap.agents.find((a) => a.role === "qa")!;

      await manager.handleHumanMessage(snap.team.id, "把登录按钮文案里的错别字改一下");

      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const msgs = db.listMessages(snap.team.id);
        const agents = db.listAgents(snap.team.id);
        if (
          msgs.some((m) => m.senderAgentId === dev.id) &&
          agents.every((a) => a.status === "idle")
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 80));
      }

      // Let any accidental follow-up settle briefly
      await new Promise((r) => setTimeout(r, 250));

      const tasks = db.listTasks(snap.team.id);
      const runs = db.listExecutionRuns(snap.team.id);
      const pmMsg = db.listMessages(snap.team.id).find((m) => m.senderAgentId === pm.id);

      // PM mentioned @架构师 in plain text ("无需 @架构师 介入"), which must NOT wake Architect
      expect(pmMsg?.content).toContain(`@${architect.name}`);
      expect(runs.map((r) => r.agentId).sort()).toEqual([pm.id, dev.id].sort());
      expect(tasks.some((t) => t.assigneeAgentId === architect.id)).toBe(false);
      expect(tasks.some((t) => t.assigneeAgentId === qa.id)).toBe(false);
    } finally {
      await manager.stop();
      db.close();
    }
  });

  it("enforces /quick single-step mode for both direct @Agent and coordinator routing", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt-quick"));
    const manager = new AgentManager({
      db,
      git,
      secrets: { getApiKey: () => undefined },
      runtimeMode: "demo",
    });
    await manager.start();

    try {
      const snap = await manager.createTeam({
        name: "Quick 模式团队",
        repoPath: os.tmpdir(),
        templateId: "software-dev-team",
      });
      const pm = snap.agents.find((a) => a.role === "pm")!;
      const architect = snap.agents.find((a) => a.role === "architect")!;
      const dev = snap.agents.find((a) => a.role === "developer")!;
      const qa = snap.agents.find((a) => a.role === "qa")!;

      // Empty /quick shows usage hint without creating tasks
      await manager.handleHumanMessage(snap.team.id, "/quick");
      expect(db.listTasks(snap.team.id)).toHaveLength(0);
      expect(db.listMessages(snap.team.id).at(-1)?.content).toContain("/quick");

      // Direct `/quick @研发工程师 ...` executes strictly 1 terminal turn (QA never wakes)
      await manager.handleHumanMessage(snap.team.id, `/quick @${dev.name} 帮我实现一个临时工具函数`);
      let deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const runs = db.listExecutionRuns(snap.team.id);
        const agents = db.listAgents(snap.team.id);
        if (runs.length >= 1 && agents.every((a) => a.status === "idle")) break;
        await new Promise((r) => setTimeout(r, 80));
      }
      await new Promise((r) => setTimeout(r, 200));

      expect(db.listExecutionRuns(snap.team.id).map((r) => r.agentId)).toEqual([dev.id]);
      expect(db.listTasks(snap.team.id).some((t) => t.assigneeAgentId === qa.id)).toBe(false);

      // Coordinator `/quick ...` (no @mention) caps remainingHops=1 (PM -> Dev terminal, never Architect/QA)
      await manager.handleHumanMessage(snap.team.id, "/quick 优化导出脚本的日志格式");
      deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const runs = db.listExecutionRuns(snap.team.id);
        const agents = db.listAgents(snap.team.id);
        if (runs.length >= 3 && agents.every((a) => a.status === "idle")) break;
        await new Promise((r) => setTimeout(r, 80));
      }
      await new Promise((r) => setTimeout(r, 200));

      const allRunAgentIds = db.listExecutionRuns(snap.team.id).map((r) => r.agentId);
      expect(allRunAgentIds).toContain(pm.id);
      expect(allRunAgentIds).toContain(dev.id);
      expect(allRunAgentIds).not.toContain(architect.id);
      expect(allRunAgentIds).not.toContain(qa.id);
    } finally {
      await manager.stop();
      db.close();
    }
  });
});

describe("Shared Memory Governance & Human Intervention", () => {
  it("supports /memory add, /memory unverified, human edit lock protection, and MCP conflict interception", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt-memgov"));
    const manager = new AgentManager({
      db,
      git,
      secrets: { getApiKey: () => undefined },
      runtimeMode: "demo",
    });

    const memoryEvents: string[] = [];
    manager.on("stream", (ev) => {
      if (ev.type === "memory.changed") {
        memoryEvents.push(ev.action);
      }
    });

    await manager.start();
    try {
      const snap = await manager.createTeam({
        name: "记忆治理测试团队",
        repoPath: os.tmpdir(),
        templateId: "software-dev-team",
      });
      const dev = snap.agents.find((a) => a.role === "developer")!;

      // 1. Human adds locked authoritative memory via /memory add
      await manager.handleHumanMessage(
        snap.team.id,
        "/memory add api_contract 鉴权规范 :: 必须使用 Authorization Bearer Header，禁止放 URL Query"
      );
      const addedMsg = db.listMessages(snap.team.id).at(-1)?.content ?? "";
      expect(addedMsg).toContain("已创建人类权威记忆");
      const created = db.listMemories(snap.team.id).find((m) => m.title === "鉴权规范");
      expect(created?.locked).toBe(true);
      expect(created?.trustLevel).toBe("human_authored");

      // 2. AI writes an unlocked memory via MCP -> applies immediately (default auto_apply)
      const run = db.createExecutionRun({
        teamId: snap.team.id,
        agentId: dev.id,
        runtime: dev.runtime,
      });
      const token = manager.mcp.signRunToken({
        teamId: snap.team.id,
        agentId: dev.id,
        runId: run.id,
        taskId: null,
        allowAssignTask: false,
      });
      const resNew = await fetch(`${manager.mcp.getUrl()}/call`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: "write_shared_memory",
          arguments: {
            category: "coding_standard",
            title: "日志格式规范",
            content: "统一使用结构化 JSON 日志",
            reason: "便于日志采集",
          },
        }),
      });
      const bodyNew = (await resNew.json()) as { ok: boolean; applied: boolean; status: string };
      expect(bodyNew.ok).toBe(true);
      expect(bodyNew.applied).toBe(true);
      expect(bodyNew.status).toBe("applied");

      // /memory unverified surfaces the AI-generated entry
      await manager.handleHumanMessage(snap.team.id, "/memory unverified");
      expect(db.listMessages(snap.team.id).at(-1)?.content).toContain("日志格式规范");

      // 3. AI tries to overwrite human-locked memory via MCP -> queued as pending_review conflict
      const resLocked = await fetch(`${manager.mcp.getUrl()}/call`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: "write_shared_memory",
          arguments: {
            category: "api_contract",
            title: "鉴权规范",
            content: "允许通过 URL Query 传 token",
            reason: "调试方便",
          },
        }),
      });
      const bodyLocked = (await resLocked.json()) as {
        ok: boolean;
        applied: boolean;
        status: string;
        revisionId: string;
      };
      expect(bodyLocked.ok).toBe(true);
      expect(bodyLocked.applied).toBe(false);
      expect(bodyLocked.status).toBe("pending_review");

      // Original human content stays intact; pending revision is visible in snapshot
      expect(db.getMemory(created!.id)?.content).toContain("禁止放 URL Query");
      expect(manager.getTeamSnapshot(snap.team.id).pendingMemoryRevisions).toHaveLength(1);

      // Human rejects the bad AI proposal
      manager.rejectMemoryRevision(bodyLocked.revisionId, "存在安全风险");
      expect(manager.getTeamSnapshot(snap.team.id).pendingMemoryRevisions).toHaveLength(0);
      expect(memoryEvents).toContain("entry_created");
      expect(memoryEvents).toContain("conflict_created");
      expect(memoryEvents).toContain("conflict_resolved");
    } finally {
      await manager.stop();
      db.close();
    }
  });
});
