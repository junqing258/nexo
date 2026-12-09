import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { CcSwitchProviderReader, parseCodexConfigToml } from "@nexo/provider-ccswitch";
import { NexoDatabase } from "@nexo/storage-sqlite";
import { GitWorktreeManager } from "@nexo/workspace-git";
import { AgentManager } from "../agent-manager.js";
import { resolveTargetsForHumanMessage } from "../router.js";
import { NotificationDispatcher } from "../../main/notifications.js";
import { SecretStore } from "../../main/secrets.js";

describe("Hybrid Routing (Chief / Lead + Direct @Mention)", () => {
  it("routes unmentioned human messages to coordinator and explicit @mentions directly", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-test-wt"));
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

    assert.equal(pm.allowNativeSubagents, false, "Coordinator PM should default to native subagents disabled");
    assert.equal(architect.allowNativeSubagents, true, "Architect should default to read-only native subagents enabled");
    assert.equal(dev.allowNativeSubagents, true, "Developer should default to native subagents enabled");

    const toggledPm = manager.updateAgent(pm.id, { allowNativeSubagents: true });
    assert.equal(toggledPm.allowNativeSubagents, true);

    const r1 = resolveTargetsForHumanMessage(snap.team, "开发一个多租户 CRM", snap.agents);
    assert.equal(r1.mode, "coordinator");
    assert.deepEqual(r1.targetAgentIds, [pm.id]);

    const r2 = resolveTargetsForHumanMessage(snap.team, "@研发工程师 请修复 RLS 策略", snap.agents);
    assert.equal(r2.mode, "direct");
    assert.deepEqual(r2.targetAgentIds, [dev.id]);

    const manualTeam = db.updateTeam(snap.team.id, { coordinatorMode: "manual_only" });
    const r3 = resolveTargetsForHumanMessage(manualTeam, "没有提及任何人", snap.agents);
    assert.equal(r3.mode, "none");
    assert.equal(r3.targetAgentIds.length, 0);

    db.close();
  });
});

describe("End-to-End Heterogeneous Multi-Agent Workflow (PM -> Architect -> Dev -> QA -> Fix -> Retest)", () => {
  it("runs full collaboration loop with shared memory, waiting_for_fix, and completion notification", async () => {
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

    manager.on("stream", (ev) => {
      if (ev.type === "agent.status.updated" && ev.waitingReason === "waiting_for_fix") {
        seenWaitingForFix.push(true);
      }
    });
    manager.on("notify", (ev) => {
      notifications.push(ev.eventType);
    });

    const snap = await manager.createTeam({
      name: "AI 软件开发团队",
      repoPath: os.tmpdir(),
      templateId: "software-dev-team",
    });

    try {
      await manager.handleHumanMessage(snap.team.id, "开发一个支持多租户的 AI 客户管理系统。");

      // Wait for async demo loop to settle and all agents to return to idle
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

      assert.ok(finalMsgs.some((m) => m.content.includes("需求已拆解")), "PM should break down requirements");
      assert.ok(finalMsgs.some((m) => m.content.includes("PostgreSQL RLS")), "Architect should design RLS");
      assert.ok(finalMsgs.some((m) => m.content.includes("数据库迁移和核心 API")), "Dev should implement API");
      assert.ok(finalMsgs.some((m) => m.content.includes("租户权限隔离问题")), "QA should report bug");
      assert.ok(finalMsgs.some((m) => m.content.includes("复测全部通过")), "QA should wake and pass retest");
      assert.ok(seenWaitingForFix.length > 0, "QA must enter waiting_for_fix state");
      assert.ok(memories.some((m) => m.category === "architecture_decision"), "Shared ADR memory must be persisted");
      assert.ok(
        finalAgents.every((a) => a.status === "idle"),
        `All agents should return to idle, got: ${JSON.stringify(finalAgents.map((a) => [a.name, a.status, a.waitingReason]))}`
      );
      assert.ok(notifications.includes("task_completed"), "Completion notification must be emitted");
    } finally {
      await manager.stop();
      db.close();
    }
  });
});

describe("NotificationDispatcher (Electron Native + Remote ntfy / Generic Webhook)", () => {
  it("dispatches native notification and remote ntfy webhook with proper headers", async () => {
    const db = new NexoDatabase(":memory:");
    const secrets = new SecretStore(path.join(os.tmpdir(), `nexo-secrets-${Date.now()}.json`));

    const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received.push({
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        res.writeHead(200);
        res.end("ok");
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    secrets.setSecret("notify_secret:ntfy1", "tk_test_secret_123");
    db.upsertNotificationChannel(
      {
        id: "ntfy1",
        name: "My ntfy",
        type: "ntfy",
        enabled: true,
        events: ["approval_required", "task_completed"],
        config: {
          url: `http://127.0.0.1:${port}/nexo-topic`,
          onlyWhenIdleSeconds: 120,
          redactBody: true,
        },
      },
      "notify_secret:ntfy1"
    );

    const nativeCalls: string[] = [];
    let simulatedIdleSec = 30;
    const dispatcher = new NotificationDispatcher(db, secrets, {
      isAppFocused: () => false,
      getSystemIdleSeconds: () => simulatedIdleSec,
      showNativeNotification: ({ title }) => nativeCalls.push(title),
      focusTeamTarget: () => undefined,
    });

    const sampleEvent = {
      eventType: "approval_required" as const,
      severity: "high" as const,
      teamId: "t1",
      teamName: "AI 软件开发团队",
      agentName: "研发工程师",
      title: "[AI 软件开发团队] 高危审批",
      body: "需要确认执行迁移 ```sql DROP TABLE tmp;```",
      timestamp: new Date().toISOString(),
    };

    try {
      // Idle time < 120s -> native fires, remote skipped
      await dispatcher.dispatch(sampleEvent);
      assert.equal(nativeCalls.length, 1);
      assert.equal(received.length, 0);

      // Idle time >= 120s -> remote ntfy fires with headers & redacted body
      simulatedIdleSec = 240;
      await dispatcher.dispatch(sampleEvent);
      assert.equal(received.length, 1);
      assert.equal(received[0]!.headers["priority"], "4");
      assert.equal(received[0]!.headers["tags"], "warning,lock");
      assert.equal(received[0]!.headers["authorization"], "Bearer tk_test_secret_123");
      assert.ok(received[0]!.body.includes("[代码片段已脱敏]"));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    }
  });
});

describe("CcSwitchProviderReader (Read-Only Sync & Per-Agent Binding)", () => {
  it("reads claude and codex providers from cc-switch.db and resolves active or pinned provider", () => {
    const tmpDbPath = path.join(os.tmpdir(), `cc-switch-test-${Date.now()}.db`);
    const rawDb = new DatabaseSync(tmpDbPath);
    rawDb.exec(`
      CREATE TABLE providers (
        id TEXT NOT NULL,
        app_type TEXT NOT NULL,
        name TEXT NOT NULL,
        settings_config TEXT NOT NULL,
        category TEXT,
        sort_index INTEGER,
        icon TEXT,
        icon_color TEXT,
        is_current BOOLEAN NOT NULL DEFAULT 0,
        PRIMARY KEY (id, app_type)
      );
    `);

    rawDb
      .prepare(
        "INSERT INTO providers (id, app_type, name, settings_config, category, sort_index, is_current) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        "prov-claude-1",
        "claude",
        "火山 Coding Plan",
        JSON.stringify({
          env: {
            ANTHROPIC_AUTH_TOKEN: "sk-volc-test",
            ANTHROPIC_BASE_URL: "https://ark.cn-beijing.volces.com/api/anthropic",
            ANTHROPIC_MODEL: "ark-code-latest",
          },
        }),
        "cn_official",
        1,
        1
      );

    rawDb
      .prepare(
        "INSERT INTO providers (id, app_type, name, settings_config, category, sort_index, is_current) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        "prov-claude-2",
        "claude",
        "DeepSeek",
        JSON.stringify({
          env: {
            ANTHROPIC_AUTH_TOKEN: "sk-ds-test",
            ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic",
            ANTHROPIC_MODEL: "deepseek-chat",
          },
        }),
        "cn_official",
        2,
        0
      );

    rawDb
      .prepare(
        "INSERT INTO providers (id, app_type, name, settings_config, category, sort_index, is_current) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        "prov-codex-1",
        "codex",
        "tokenrouter",
        JSON.stringify({
          auth: { OPENAI_API_KEY: "sk-tr-test" },
          config: [
            'model = "gpt-6.1-sol"',
            'model_reasoning_effort = "high"',
            'model_provider = "custom"',
            "[model_providers.custom]",
            'base_url = "https://www.juapi.net/v1"',
          ].join("\n"),
        }),
        null,
        1,
        1
      );
    rawDb.close();

    try {
      const reader = new CcSwitchProviderReader(tmpDbPath);
      const status = reader.getStatus();
      assert.equal(status.available, true);
      assert.equal(status.providers.length, 3);

      // Follow active Claude provider
      const activeClaude = reader.resolveCredentials("claude", "cc-switch:active");
      assert.equal(activeClaude?.providerName, "火山 Coding Plan");
      assert.equal(activeClaude?.apiKey, "sk-volc-test");
      assert.equal(activeClaude?.baseUrl, "https://ark.cn-beijing.volces.com/api/anthropic");
      assert.equal(activeClaude?.model, "ark-code-latest");

      // Pin specific non-active Claude provider (per-agent binding)
      const pinnedClaude = reader.resolveCredentials("claude", "cc-switch:prov-claude-2");
      assert.equal(pinnedClaude?.providerName, "DeepSeek");
      assert.equal(pinnedClaude?.apiKey, "sk-ds-test");

      // Codex TOML parsing + active resolution
      const activeCodex = reader.resolveCredentials("codex", null);
      assert.equal(activeCodex?.providerName, "tokenrouter");
      assert.equal(activeCodex?.apiKey, "sk-tr-test");
      assert.equal(activeCodex?.baseUrl, "https://www.juapi.net/v1");
      assert.equal(activeCodex?.model, "gpt-6.1-sol");

      // Manual override bypasses CC Switch
      assert.equal(reader.resolveCredentials("codex", "nexo:manual"), null);

      const toml = parseCodexConfigToml(
        'model = "o4-mini"\n[features]\nmulti_agent = true\n[model_providers.custom]\nbase_url = "https://x.test/v1"'
      );
      assert.equal(toml.model, "o4-mini");
      assert.equal(toml.baseUrl, "https://x.test/v1");
      assert.equal(toml.features.multi_agent, true);
    } finally {
      fs.rmSync(tmpDbPath, { force: true });
    }
  });
});
