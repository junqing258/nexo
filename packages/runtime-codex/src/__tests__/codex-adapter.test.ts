import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { RuntimeEvent, RuntimeExecutionInput } from "@nexo/runtime-core";
import { CodexRuntimeAdapter } from "../index.js";

function makeInput(overrides?: Partial<RuntimeExecutionInput>): RuntimeExecutionInput {
  return {
    runId: "run-codex-1",
    teamId: "team-1",
    agentId: "agent-dev",
    agentName: "研发工程师",
    agentRole: "developer",
    sessionId: null,
    systemPrompt: "You are a developer.",
    prompt: "Implement feature",
    cwd: "/tmp/repo",
    accessMode: "read_write",
    allowNativeSubagents: true,
    mcpServerUrl: "http://127.0.0.1:4321",
    mcpAuthToken: "tok",
    allowedSkills: [],
    timeoutSeconds: 60,
    abortSignal: new AbortController().signal,
    ...overrides,
  };
}

describe("@nexo/runtime-codex CodexRuntimeAdapter", () => {
  it("preserves existing mcp_servers, passes additionalDirectories + skills, and emits file_change events", async () => {
    let capturedCodexOpts: Record<string, unknown> | undefined;
    let capturedThreadOpts: Record<string, unknown> | undefined;
    let capturedPrompt = "";

    const adapter = new CodexRuntimeAdapter({
      sdkFactory: (opts) => {
        capturedCodexOpts = opts;
        return {
          startThread: (threadOpts) => {
            capturedThreadOpts = threadOpts;
            return {
              id: "thread-1",
              runStreamed: async (prompt) => {
                capturedPrompt = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
                return {
                  events: (async function* () {
                    yield { type: "thread.started", thread_id: "thread-1" };
                    yield {
                      type: "item.completed",
                      item: {
                        id: "patch-1",
                        type: "file_change",
                        changes: [
                          { path: "src/app.ts", kind: "update" },
                          { path: "src/new.ts", kind: "add" },
                        ],
                        status: "completed",
                      },
                    };
                    yield {
                      type: "item.completed",
                      item: {
                        id: "msg-1",
                        type: "agent_message",
                        text: "Updated files cleanly.",
                      },
                    };
                    yield {
                      type: "turn.completed",
                      usage: { input_tokens: 120, output_tokens: 45 },
                    };
                  })(),
                };
              },
            };
          },
          resumeThread: () => {
            throw new Error("should not resume");
          },
        };
      },
    });

    const events: RuntimeEvent[] = [];
    for await (const ev of adapter.execute(
      makeInput({
        codexConfig: {
          mcp_servers: {
            github: { url: "https://mcp.github.example/mcp" },
          },
        },
        allowedSkills: ["sql-audit"],
        resolvedSkills: [
          {
            id: "sql-audit",
            name: "SQL 审计",
            description: "检查 RLS 策略",
            source: "nexo",
            filePath: "/tmp/skills/sql-audit/SKILL.md",
            dirPath: "/tmp/skills/sql-audit",
          },
        ],
        additionalDirectories: ["/tmp/skills/sql-audit"],
      })
    )) {
      events.push(ev);
    }

    const cfg = capturedCodexOpts?.config as Record<string, unknown>;
    const mcpServers = cfg.mcp_servers as Record<string, Record<string, unknown>>;
    expect(mcpServers.github).toEqual({ url: "https://mcp.github.example/mcp" });
    expect(mcpServers.nexo).toBeTruthy();
    expect(mcpServers.nexo?.default_tools_approval_mode).toBe("approve");

    expect(capturedThreadOpts?.additionalDirectories).toEqual(["/tmp/skills/sql-audit"]);
    expect(capturedPrompt).toContain("SQL 审计");
    expect(capturedPrompt).toContain("/tmp/skills/sql-audit/SKILL.md");

    // file_change emits both tool_call_start and tool_call_end even when only item.completed arrives
    const startEv = events.find((e) => e.type === "tool_call_start" && e.callId === "patch-1");
    const endEv = events.find((e) => e.type === "tool_call_end" && e.callId === "patch-1");
    expect(startEv).toMatchObject({
      type: "tool_call_start",
      toolName: "file_change",
      argsSummary: "update: src/app.ts, add: src/new.ts",
    });
    expect(endEv).toMatchObject({
      type: "tool_call_end",
      toolName: "file_change",
      ok: true,
      outputSummary: "update: src/app.ts, add: src/new.ts",
    });
  });

  it("passes image attachments as native Codex local_image inputs", async () => {
    let capturedThreadInput: unknown;

    const adapter = new CodexRuntimeAdapter({
      sdkFactory: () => ({
        startThread: () => ({
          id: "thread-img",
          runStreamed: async (input) => {
            capturedThreadInput = input;
            return {
              events: (async function* () {
                yield { type: "thread.started", thread_id: "thread-img" };
                yield {
                  type: "item.completed",
                  item: { id: "m1", type: "agent_message", text: "Analyzed image." },
                };
              })(),
            };
          },
        }),
        resumeThread: () => {
          throw new Error("should not resume");
        },
      }),
    });

    for await (const _ev of adapter.execute(
      makeInput({
        attachments: [
          {
            id: "img-1",
            name: "ui.png",
            path: "/tmp/ui.png",
            size: 1024,
            mimeType: "image/png",
            kind: "image",
          },
        ],
      })
    )) {
      // consume stream
    }

    expect(Array.isArray(capturedThreadInput)).toBe(true);
    expect(capturedThreadInput).toEqual([
      expect.objectContaining({ type: "text" }),
      { type: "local_image", path: "/tmp/ui.png" },
    ]);
  });

  it("captures item.error.message on failed MCP tool calls instead of empty output", async () => {
    const adapter = new CodexRuntimeAdapter({
      sdkFactory: () => ({
        startThread: () => ({
          id: "thread-err",
          runStreamed: async () => ({
            events: (async function* () {
              yield { type: "thread.started", thread_id: "thread-err" };
              yield {
                type: "item.completed",
                item: {
                  id: "mcp-1",
                  type: "mcp_tool_call",
                  server: "nexo",
                  tool: "update_task_status",
                  status: "failed",
                  error: { message: "MCP tool call requires approval, but approval policy is never" },
                },
              };
            })(),
          }),
        }),
        resumeThread: () => {
          throw new Error("should not resume");
        },
      }),
    });

    const events: RuntimeEvent[] = [];
    for await (const ev of adapter.execute(makeInput())) {
      events.push(ev);
    }

    const endEv = events.find((e) => e.type === "tool_call_end" && e.callId === "mcp-1");
    expect(endEv).toMatchObject({
      type: "tool_call_end",
      toolName: "update_task_status",
      ok: false,
      outputSummary: "ERROR: MCP tool call requires approval, but approval policy is never",
    });
  });

  it("reads authoritative context usage and window from Codex session JSONL when available", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-codex-ctx-"));
    try {
      const sessionDir = path.join(tmpHome, ".codex", "sessions", "2026", "12", "09");
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, "rollout-2026-12-09-thread-ctx-1.jsonl"),
        [
          JSON.stringify({
            type: "event_msg",
            payload: {
              type: "token_count",
              info: {
                last_token_usage: {
                  input_tokens: 33500,
                  cached_input_tokens: 28000,
                  output_tokens: 150,
                  total_tokens: 33650,
                },
                model_context_window: 258400,
              },
            },
          }),
        ].join("\n"),
        "utf8"
      );

      const adapter = new CodexRuntimeAdapter({
        sessionHomeDir: tmpHome,
        sdkFactory: () => ({
          startThread: () => ({
            id: "thread-ctx-1",
            runStreamed: async () => ({
              events: (async function* () {
                yield { type: "thread.started", thread_id: "thread-ctx-1" };
                yield {
                  type: "turn.completed",
                  usage: { input_tokens: 668000, output_tokens: 1700 },
                };
              })(),
            }),
          }),
          resumeThread: () => {
            throw new Error("should not resume");
          },
        }),
      });

      const events: RuntimeEvent[] = [];
      for await (const ev of adapter.execute(makeInput())) {
        events.push(ev);
      }

      const usage = events.find((e) => e.type === "usage_report");
      expect(usage).toMatchObject({
        type: "usage_report",
        inputTokens: 668000,
        outputTokens: 1700,
        contextUsedTokens: 33650,
        contextWindowTokens: 258400,
      });
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
