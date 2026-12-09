import { describe, expect, it } from "vitest";
import type { RuntimeEvent, RuntimeExecutionInput } from "@nexo/runtime-core";
import { ClaudeRuntimeAdapter } from "../index.js";

function makeInput(overrides?: Partial<RuntimeExecutionInput>): RuntimeExecutionInput {
  return {
    runId: "run-1",
    teamId: "team-1",
    agentId: "agent-1",
    agentName: "研发工程师",
    agentRole: "developer",
    sessionId: null,
    systemPrompt: "You are a developer.",
    prompt: "Check files",
    cwd: "/tmp/repo",
    accessMode: "read_write",
    allowNativeSubagents: false,
    mcpServerUrl: "http://127.0.0.1:4321",
    mcpAuthToken: "tok",
    allowedSkills: [],
    timeoutSeconds: 60,
    abortSignal: new AbortController().signal,
    ...overrides,
  };
}

describe("@nexo/runtime-claude ClaudeRuntimeAdapter", () => {
  it("enforces strict read_only isolation with disallowedTools and canUseTool guard", async () => {
    let capturedOptions: Record<string, unknown> | undefined;

    const adapter = new ClaudeRuntimeAdapter({
      queryLoader: async () => ({ options }) => {
        capturedOptions = options;
        return (async function* () {
          yield { type: "system", session_id: "11111111-1111-1111-1111-111111111111" };
          yield {
            type: "assistant",
            message: { content: [{ type: "text", text: "Read-only summary." }] },
          };
        })();
      },
    });

    const events: RuntimeEvent[] = [];
    for await (const ev of adapter.execute(makeInput({ accessMode: "read_only", allowNativeSubagents: false }))) {
      events.push(ev);
    }

    expect(capturedOptions?.disallowedTools).toEqual(
      expect.arrayContaining(["Write", "Edit", "Bash", "NotebookEdit", "Agent", "Task"])
    );

    const canUseTool = capturedOptions?.canUseTool as (
      toolName: string,
      toolInput: Record<string, unknown>
    ) => Promise<{ behavior: string }>;
    expect((await canUseTool("Write", { file_path: "a.ts" })).behavior).toBe("deny");
    expect((await canUseTool("Edit", { file_path: "a.ts" })).behavior).toBe("deny");
    expect((await canUseTool("Bash", { command: "ls" })).behavior).toBe("deny");
    expect((await canUseTool("Read", { file_path: "a.ts" })).behavior).toBe("allow");
    expect(events.some((e) => e.type === "completed")).toBe(true);
  });

  it("streams approval_required without deadlocking, resolves approval, and emits tool_call_end + skills", async () => {
    let capturedOptions: Record<string, unknown> | undefined;
    let bashDecision: { behavior: string } | null = null;

    const adapter = new ClaudeRuntimeAdapter({
      queryLoader: async () => ({ options }) => {
        capturedOptions = options;
        const canUseTool = options?.canUseTool as (
          toolName: string,
          toolInput: Record<string, unknown>
        ) => Promise<{ behavior: string }>;

        return (async function* () {
          yield { type: "system", session_id: "22222222-2222-2222-2222-222222222222" };
          yield {
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "call-bash-1",
                  name: "Bash",
                  input: { command: "rm -rf ./tmp-cache" },
                },
              ],
            },
          };

          // Calling canUseTool mid-stream must NOT deadlock waiting for the next stream yield
          bashDecision = await canUseTool("Bash", { command: "rm -rf ./tmp-cache" });

          yield {
            type: "user",
            message: {
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "call-bash-1",
                  is_error: false,
                  content: "removed ./tmp-cache",
                },
              ],
            },
          };
          yield {
            type: "assistant",
            message: { content: [{ type: "text", text: "Done cleaning cache." }] },
          };
        })();
      },
    });

    const events: RuntimeEvent[] = [];
    for await (const ev of adapter.execute(
      makeInput({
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
      if (ev.type === "approval_required") {
        await adapter.respondApproval("run-1", ev.approvalId, true, "Approved in test");
      }
    }

    expect(bashDecision).toEqual({ behavior: "allow", updatedInput: { command: "rm -rf ./tmp-cache" } });
    expect(String(capturedOptions?.systemPrompt)).toContain("SQL 审计");
    expect(String(capturedOptions?.systemPrompt)).toContain("/tmp/skills/sql-audit/SKILL.md");
    expect(capturedOptions?.additionalDirectories).toEqual(["/tmp/skills/sql-audit"]);

    const toolEnd = events.find((e) => e.type === "tool_call_end");
    expect(toolEnd).toMatchObject({
      type: "tool_call_end",
      callId: "call-bash-1",
      toolName: "Bash",
      ok: true,
      outputSummary: "removed ./tmp-cache",
    });
  });

  it("extracts main-loop context usage (including cache tokens) and modelUsage.contextWindow while ignoring subagents", async () => {
    const adapter = new ClaudeRuntimeAdapter({
      queryLoader: async () => () =>
        (async function* () {
          yield {
            type: "system",
            session_id: "33333333-3333-3333-3333-333333333333",
            model: "claude-sonnet-4-6",
          };
          // Main loop turn 1
          yield {
            type: "assistant",
            parent_tool_use_id: null,
            message: {
              model: "claude-sonnet-4-6",
              usage: {
                input_tokens: 120,
                cache_creation_input_tokens: 4000,
                cache_read_input_tokens: 20000,
                output_tokens: 380,
              },
              content: [{ type: "text", text: "Checking..." }],
            },
          };
          // Subagent sidechain turn (must NOT overwrite main loop context occupancy)
          yield {
            type: "assistant",
            parent_tool_use_id: "toolu_subagent_1",
            message: {
              model: "claude-haiku-4-5",
              usage: {
                input_tokens: 99000,
                cache_read_input_tokens: 90000,
                output_tokens: 500,
              },
              content: [{ type: "text", text: "Subagent note" }],
            },
          };
          yield {
            type: "result",
            session_id: "33333333-3333-3333-3333-333333333333",
            total_cost_usd: 0.042,
            usage: {
              input_tokens: 150,
              cache_creation_input_tokens: 4000,
              cache_read_input_tokens: 20000,
              output_tokens: 380,
            },
            modelUsage: {
              "claude-sonnet-4-6": {
                inputTokens: 150,
                outputTokens: 380,
                cacheReadInputTokens: 20000,
                cacheCreationInputTokens: 4000,
                contextWindow: 1_000_000,
              },
            },
            result: "All done.",
          };
        })(),
    });

    const events: RuntimeEvent[] = [];
    for await (const ev of adapter.execute(makeInput())) {
      events.push(ev);
    }

    const usageEvents = events.filter((e) => e.type === "usage_report");
    expect(usageEvents.length).toBeGreaterThanOrEqual(2);
    const finalUsage = usageEvents.at(-1)!;
    expect(finalUsage).toMatchObject({
      type: "usage_report",
      inputTokens: 24150,
      outputTokens: 380,
      costUsd: 0.042,
      contextUsedTokens: 24500, // 120 + 4000 + 20000 + 380 from main loop, ignoring subagent
      contextWindowTokens: 1_000_000,
    });
  });
});
