import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CcSwitchProviderReader } from "@nexo/provider-ccswitch";
import { NexoDatabase } from "@nexo/storage-sqlite";
import { GitWorktreeManager } from "@nexo/workspace-git";
import { AgentManager } from "../agent-manager.js";

const runLive = process.env.NEXO_LIVE_TEST === "1";

describe.skipIf(!runLive)("Live SDK End-to-End Chat (Claude Code + Codex via CC Switch)", () => {
  it("completes real live turns with PM (Claude Code) and Dev (Codex) and persists sessions", async () => {
    const db = new NexoDatabase(":memory:");
    const git = new GitWorktreeManager(path.join(os.tmpdir(), "nexo-live-wt"));
    const ccSwitch = new CcSwitchProviderReader();
    const manager = new AgentManager({
      db,
      git,
      secrets: { getApiKey: () => undefined },
      ccSwitch,
      runtimeMode: "live",
    });

    await manager.start();

    try {
      const snap = await manager.createTeam({
        name: "Live 联调团队",
        repoPath: os.tmpdir(),
        templateId: "software-dev-team",
      });

      const pm = snap.agents.find((a) => a.role === "pm")!;
      const dev = snap.agents.find((a) => a.role === "developer")!;

      async function waitForAgentReply(agentId: string, timeoutMs = 90_000) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          const msgs = db.listMessages(snap.team.id).filter((m) => m.senderAgentId === agentId);
          const agent = db.getAgent(agentId)!;
          if (msgs.length > 0 && agent.status === "idle") {
            return { msg: msgs[msgs.length - 1]!, agent };
          }
          if (agent.status === "error") {
            const sysMsgs = db.listMessages(snap.team.id).filter((m) => m.senderType === "system");
            throw new Error(`Agent ${agent.name} errored: ${sysMsgs[sysMsgs.length - 1]?.content}`);
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        throw new Error(`Timed out waiting for agent ${agentId}`);
      }

      // Turn 1: Unmentioned message -> default coordinator PM (Claude Code)
      await manager.handleHumanMessage(
        snap.team.id,
        "你好，请用一句话简单打招呼并确认收到消息，不要 @ 其他角色，不要调用任何工具。"
      );
      const pmRes = await waitForAgentReply(pm.id);
      console.log("[LIVE PM - Claude Code]", pmRes.msg.content, "| sessionId:", pmRes.agent.sessionId);
      expect(pmRes.msg.content.trim().length).toBeGreaterThan(0);
      expect(pmRes.agent.sessionId).toBeTruthy();
      expect(pmRes.agent.status).toBe("idle");

      // Turn 2: Direct @研发工程师 -> Codex
      await manager.handleHumanMessage(
        snap.team.id,
        "@研发工程师 你好，请用一句话简单打招呼并确认收到消息，不要 @ 其他角色，不要调用任何工具。"
      );
      const devRes = await waitForAgentReply(dev.id);
      console.log("[LIVE DEV - Codex]", devRes.msg.content, "| sessionId:", devRes.agent.sessionId);
      expect(devRes.msg.content.trim().length).toBeGreaterThan(0);
      expect(devRes.agent.sessionId).toBeTruthy();
      expect(devRes.agent.status).toBe("idle");

      const metrics = db.getTeamMetricsSummary(snap.team.id);
      expect(metrics.totalRuns).toBeGreaterThanOrEqual(2);
    } finally {
      await manager.stop();
      db.close();
    }
  }, 120_000);
});
