import { afterEach, describe, expect, it, vi } from "vitest";
import { NexoMcpServer, type NexoToolHandlers } from "../index.js";

function createStubHandlers(): NexoToolHandlers {
  return {
    listAgents: vi.fn(async () => ({ agents: [{ id: "a1", name: "产品经理", role: "pm" }] })),
    getAgentStatus: vi.fn(async (_ctx, args) => ({ ok: true, id: args.agentId, status: "idle" })),
    sendMessage: vi.fn(async (_ctx, args) => ({ ok: true, content: args.content })),
    assignTask: vi.fn(async (_ctx, args) => ({ ok: true, title: args.title })),
    updateTaskStatus: vi.fn(async (_ctx, args) => ({ ok: true, taskId: args.taskId })),
    escalateToCoordinator: vi.fn(async (_ctx, args) => ({ ok: true, reason: args.reason })),
    readSharedMemory: vi.fn(async () => ({ entries: [] })),
    writeSharedMemory: vi.fn(async (_ctx, args) => ({ ok: true, title: args.title })),
  };
}

describe("@nexo/mcp-nexo NexoMcpServer", () => {
  let server: NexoMcpServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
  });

  it("signs, verifies, and rejects tampered or expired HMAC run tokens", () => {
    server = new NexoMcpServer(createStubHandlers());
    const valid = server.signRunToken({
      teamId: "t1",
      agentId: "a1",
      runId: "r1",
      taskId: null,
      allowAssignTask: true,
    });
    const decoded = server.verifyRunToken(valid);
    expect(decoded?.agentId).toBe("a1");

    // Tampered signature
    expect(server.verifyRunToken(`${valid}x`)).toBeNull();
    // Expired token
    const expired = server.signRunToken(
      { teamId: "t1", agentId: "a1", runId: "r1", taskId: null, allowAssignTask: true },
      -10
    );
    expect(server.verifyRunToken(expired)).toBeNull();
  });

  it("serves JSON-RPC 2.0 MCP methods, rejects unauthenticated requests, and blocks assign_task when disallowed", async () => {
    const handlers = createStubHandlers();
    server = new NexoMcpServer(handlers);
    const url = await server.start();

    // Missing token -> 401
    const unauth = await fetch(`${url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);

    // Valid token -> initialize & tools/list
    const token = server.signRunToken({
      teamId: "t1",
      agentId: "a1",
      runId: "r1",
      taskId: null,
      allowAssignTask: true,
    });

    const initRes = await fetch(`${url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
    expect(initJson.result.serverInfo.name).toBe("nexo-mcp");

    const listRes = await fetch(`${url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    const listJson = (await listRes.json()) as {
      result: { tools: Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }> };
    };
    expect(listJson.result.tools.map((t) => t.name)).toContain("assign_task");
    expect(listJson.result.tools.map((t) => t.name)).toContain("escalate_to_coordinator");
    const assignTool = listJson.result.tools.find((t) => t.name === "assign_task");
    expect(assignTool?.inputSchema?.properties).toHaveProperty("allowHandoff");
    expect(assignTool?.inputSchema?.properties).toHaveProperty("maxRemainingHops");

    // tools/call with allowAssignTask: false (escalation summary mode) must block assign_task
    const restrictedToken = server.signRunToken({
      teamId: "t1",
      agentId: "chief",
      runId: "r2",
      taskId: null,
      allowAssignTask: false,
    });
    const callRes = await fetch(`${url}/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${restrictedToken}` },
      body: JSON.stringify({
        name: "assign_task",
        arguments: { toAgentId: "dev", title: "Loop", description: "Should be blocked" },
      }),
    });
    const callJson = (await callRes.json()) as { ok: boolean; error: string };
    expect(callJson.ok).toBe(false);
    expect(callJson.error).toContain("disabled");
    expect(handlers.assignTask).not.toHaveBeenCalled();

    // tools/call with remainingHops: 0 (terminal step) must also block assign_task
    const terminalToken = server.signRunToken({
      teamId: "t1",
      agentId: "dev",
      runId: "r3",
      taskId: "task-1",
      allowAssignTask: true,
      remainingHops: 0,
    });
    const termRes = await fetch(`${url}/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${terminalToken}` },
      body: JSON.stringify({
        name: "assign_task",
        arguments: { toAgentId: "qa", title: "Extra handoff", description: "Should be blocked" },
      }),
    });
    const termJson = (await termRes.json()) as { ok: boolean; error: string };
    expect(termJson.ok).toBe(false);
    expect(termJson.error).toContain("disabled");
    expect(handlers.assignTask).not.toHaveBeenCalled();
  });
});
