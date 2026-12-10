import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { MemoryCategory, WaitingReason } from "@nexo/shared";

export interface McpRunContext {
  teamId: string;
  agentId: string;
  runId: string;
  taskId: string | null;
  allowAssignTask: boolean;
  remainingHops?: number | null;
  exp: number;
}

export interface NexoToolHandlers {
  listAgents(ctx: McpRunContext): Promise<unknown>;
  getAgentStatus(ctx: McpRunContext, args: { agentId: string }): Promise<unknown>;
  sendMessage(ctx: McpRunContext, args: { content: string; mentions?: string[] }): Promise<unknown>;
  assignTask(
    ctx: McpRunContext,
    args: {
      toAgentId: string;
      title: string;
      description: string;
      acceptanceCriteria?: string;
      branch?: string;
      commitSha?: string;
      blockSelf?: boolean;
      waitingReason?: WaitingReason;
      allowHandoff?: boolean;
      maxRemainingHops?: number;
    }
  ): Promise<unknown>;
  updateTaskStatus(
    ctx: McpRunContext,
    args: {
      taskId: string;
      status: "in_progress" | "completed" | "blocked";
      summary: string;
      branch?: string;
      commitSha?: string;
    }
  ): Promise<unknown>;
  escalateToCoordinator(
    ctx: McpRunContext,
    args: { reason: string; summary: string; options?: string[] }
  ): Promise<unknown>;
  readSharedMemory(
    ctx: McpRunContext,
    args: { query: string; category?: MemoryCategory; topK?: number }
  ): Promise<unknown>;
  writeSharedMemory(
    ctx: McpRunContext,
    args: {
      category: MemoryCategory;
      title: string;
      content: string;
      memoryId?: string;
      reason?: string;
    }
  ): Promise<unknown>;
}

const TOOL_DEFINITIONS = [
  {
    name: "list_agents",
    description:
      "List all agents in the current Nexo team along with their roles, runtimes, statuses, and context window usage.",
    inputSchema: { type: "object", properties: {}, required: [] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_agent_status",
    description:
      "Get the current status, waiting reason, queue depth, and context window usage of a specific agent.",
    inputSchema: {
      type: "object",
      properties: { agentId: { type: "string" } },
      required: ["agentId"],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "send_message",
    description:
      "Post a message to the team group chat. Mentioning another role in plain text is for display only and does NOT wake them; use assign_task when you explicitly need to delegate work.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string" },
        mentions: { type: "array", items: { type: "string" } },
      },
      required: ["content"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "assign_task",
    description:
      "Create a structured task and wake the target agent. For simple single-step tasks, set allowHandoff=false (or maxRemainingHops=0) so the target completes the work and replies directly to the human without triggering the full pipeline. Set blockSelf=true with waitingReason='waiting_for_fix' when waiting for a bug fix.",
    inputSchema: {
      type: "object",
      properties: {
        toAgentId: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        acceptanceCriteria: { type: "string" },
        branch: { type: "string" },
        commitSha: { type: "string" },
        blockSelf: { type: "boolean" },
        waitingReason: { type: "string", enum: ["waiting_for_fix", "waiting_for_dependency"] },
        allowHandoff: {
          type: "boolean",
          description:
            "Whether the assignee may further delegate tasks downstream (default true). Set false for simple single-agent tasks so the assignee reports directly to the human.",
        },
        maxRemainingHops: {
          type: "number",
          description:
            "Optional cap on additional downstream handoffs allowed after this assignment (0 = terminal / no further handoff, 1 = allow one downstream handoff such as Dev -> QA).",
        },
      },
      required: ["toAgentId", "title", "description"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "update_task_status",
    description: "Update progress or complete an assigned task; completing automatically wakes a blocked requester.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: { type: "string" },
        status: { type: "string", enum: ["in_progress", "completed", "blocked"] },
        summary: { type: "string" },
        branch: { type: "string" },
        commitSha: { type: "string" },
      },
      required: ["taskId", "status", "summary"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "escalate_to_coordinator",
    description: "Escalate a conflict, blocker, or final summary to the team Chief/Lead or human operator.",
    inputSchema: {
      type: "object",
      properties: {
        reason: { type: "string" },
        summary: { type: "string" },
        options: { type: "array", items: { type: "string" } },
      },
      required: ["reason", "summary"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "read_shared_memory",
    description: "Search cross-engine project shared memory (architecture decisions, API contracts, standards).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        category: {
          type: "string",
          enum: ["architecture_decision", "api_contract", "bug_postmortem", "coding_standard", "general"],
        },
        topK: { type: "number" },
      },
      required: ["query"],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "write_shared_memory",
    description:
      "Persist a durable project decision, API contract, coding standard, or postmortem to shared team memory (avoid saving temporary progress logs). Unlocked entries take effect immediately; human-locked entries are queued as pending diff proposals for human review.",
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: ["architecture_decision", "api_contract", "bug_postmortem", "coding_standard", "general"],
        },
        title: { type: "string" },
        content: { type: "string" },
        memoryId: {
          type: "string",
          description: "Optional existing memory ID to update explicitly instead of matching by title.",
        },
        reason: {
          type: "string",
          description: "Optional concise rationale for adding or updating this shared memory.",
        },
      },
      required: ["category", "title", "content"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

/**
 * Local loopback MCP server bound to 127.0.0.1 with an ephemeral port.
 * Exposes both JSON-RPC 2.0 Streamable HTTP (/mcp) and direct tool call (/call).
 */
export class NexoMcpServer {
  private readonly secret: Buffer;
  private readonly handlers: NexoToolHandlers;
  private server: http.Server | null = null;
  private baseUrl = "";

  constructor(handlers: NexoToolHandlers) {
    this.handlers = handlers;
    this.secret = crypto.randomBytes(32);
  }

  signRunToken(ctx: Omit<McpRunContext, "exp">, ttlSeconds = 1800): string {
    const payload: McpRunContext = {
      ...ctx,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    };
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const sig = crypto.createHmac("sha256", this.secret).update(encoded).digest("base64url");
    return `${encoded}.${sig}`;
  }

  verifyRunToken(token: string): McpRunContext | null {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    if (!encoded || !sig) return null;
    const expected = crypto.createHmac("sha256", this.secret).update(encoded).digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    try {
      const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as McpRunContext;
      if (payload.exp < Math.floor(Date.now() / 1000)) return null;
      return payload;
    } catch {
      return null;
    }
  }

  getUrl(): string {
    if (!this.baseUrl) throw new Error("NexoMcpServer has not been started");
    return this.baseUrl;
  }

  async start(): Promise<string> {
    if (this.server) return this.baseUrl;

    this.server = http.createServer(async (req, res) => {
      try {
        await this.handleHttp(req, res);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: message }));
      }
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(0, "127.0.0.1", () => resolve());
    });

    const addr = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${addr.port}`;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
    this.baseUrl = "";
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }

    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const ctx = this.verifyRunToken(token);
    if (!ctx) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid or expired run token" }));
      return;
    }

    const rawBody = await readBody(req);
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

    if (req.url === "/call") {
      const name = String(body.name ?? "");
      const args = (body.arguments ?? {}) as Record<string, unknown>;
      const result = await this.dispatchTool(ctx, name, args);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
      return;
    }

    if (req.url === "/mcp") {
      const id = body.id ?? null;
      const method = String(body.method ?? "");
      const params = (body.params ?? {}) as Record<string, unknown>;

      if (method === "initialize") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "nexo-mcp", version: "0.1.0" },
            },
          })
        );
        return;
      }

      if (method.startsWith("notifications/") || (id === null && method === "initialized")) {
        res.writeHead(202);
        res.end();
        return;
      }

      if (method === "ping") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
        return;
      }

      if (method === "tools/list") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { tools: TOOL_DEFINITIONS } }));
        return;
      }

      if (method === "tools/call") {
        const name = String(params.name ?? "");
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        const result = await this.dispatchTool(ctx, name, args);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(result) }],
            },
          })
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unsupported MCP method: ${method}` },
        })
      );
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not Found" }));
  }

  private async dispatchTool(
    ctx: McpRunContext,
    name: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    switch (name) {
      case "list_agents":
        return this.handlers.listAgents(ctx);
      case "get_agent_status":
        return this.handlers.getAgentStatus(ctx, args as { agentId: string });
      case "send_message":
        return this.handlers.sendMessage(ctx, args as { content: string; mentions?: string[] });
      case "assign_task":
        if (!ctx.allowAssignTask || ctx.remainingHops === 0) {
          return {
            ok: false,
            error:
              "assign_task is disabled for this turn (single-step terminal or summary mode). Please complete the work and reply directly to the human operator without delegating further.",
          };
        }
        return this.handlers.assignTask(ctx, args as Parameters<NexoToolHandlers["assignTask"]>[1]);
      case "update_task_status":
        return this.handlers.updateTaskStatus(ctx, args as Parameters<NexoToolHandlers["updateTaskStatus"]>[1]);
      case "escalate_to_coordinator":
        return this.handlers.escalateToCoordinator(
          ctx,
          args as Parameters<NexoToolHandlers["escalateToCoordinator"]>[1]
        );
      case "read_shared_memory":
        return this.handlers.readSharedMemory(ctx, args as Parameters<NexoToolHandlers["readSharedMemory"]>[1]);
      case "write_shared_memory":
        return this.handlers.writeSharedMemory(ctx, args as Parameters<NexoToolHandlers["writeSharedMemory"]>[1]);
      default:
        throw new Error(`Unknown Nexo MCP tool: ${name}`);
    }
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
