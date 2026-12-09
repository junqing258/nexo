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
                capturedPrompt = prompt;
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
    const mcpServers = cfg.mcp_servers as Record<string, unknown>;
    expect(mcpServers.github).toEqual({ url: "https://mcp.github.example/mcp" });
    expect(mcpServers.nexo).toBeTruthy();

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
});
