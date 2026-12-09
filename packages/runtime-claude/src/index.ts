import crypto from "node:crypto";
import type { AgentRuntimeAdapter, RuntimeEvent, RuntimeExecutionInput } from "@nexo/runtime-core";

const DANGEROUS_BASH_PATTERNS = [
  /\brm\s+-rf\b/i,
  /\bdrop\s+table\b/i,
  /\bgit\s+push\s+.*--force\b/i,
  /\bgit\s+reset\s+--hard\b/i,
];

/**
 * Adapter wrapping @anthropic-ai/claude-agent-sdk with persistent session resume,
 * read-only tool restriction, canUseTool human-in-the-loop approval interception,
 * and shared mcp-nexo collaboration tools.
 */
export class ClaudeRuntimeAdapter implements AgentRuntimeAdapter {
  readonly kind = "claude" as const;
  private readonly controllers = new Map<string, AbortController>();
  private readonly pendingApprovals = new Map<
    string,
    { resolve: (decision: { approved: boolean; note?: string }) => void }
  >();

  async *execute(input: RuntimeExecutionInput): AsyncIterable<RuntimeEvent> {
    const controller = new AbortController();
    this.controllers.set(input.runId, controller);
    const onParentAbort = () => controller.abort();
    input.abortSignal.addEventListener("abort", onParentAbort, { once: true });

    const pendingQueue: RuntimeEvent[] = [];

    try {
      const sdk = (await import("@anthropic-ai/claude-agent-sdk")) as unknown as {
        query: (params: {
          prompt: string;
          options?: Record<string, unknown>;
        }) => AsyncIterable<Record<string, unknown>>;
      };

      const noProxy = [process.env.NO_PROXY, "127.0.0.1", "localhost"].filter(Boolean).join(",");
      const env: Record<string, string | undefined> = {
        ...process.env,
        ...(input.envOverrides ?? {}),
        ...(input.apiKey && !input.envOverrides?.ANTHROPIC_AUTH_TOKEN && !input.envOverrides?.ANTHROPIC_API_KEY
          ? { ANTHROPIC_API_KEY: input.apiKey }
          : {}),
        ...(input.baseUrl && !input.envOverrides?.ANTHROPIC_BASE_URL
          ? { ANTHROPIC_BASE_URL: input.baseUrl }
          : {}),
        NO_PROXY: noProxy,
        no_proxy: noProxy,
      };

      const readOnlyTools = input.allowNativeSubagents
        ? ["Read", "Glob", "Grep", "Agent", "Task", "mcp__nexo__*"]
        : ["Read", "Glob", "Grep", "mcp__nexo__*"];

      const readOnlySubagents =
        input.accessMode === "read_only" && input.allowNativeSubagents
          ? {
              researcher: {
                description: "Read-only parallel codebase researcher for architecture and symbol lookup.",
                prompt:
                  "You are a read-only codebase researcher. Inspect files and return concise findings with file paths. Never attempt to edit files.",
                tools: ["Read", "Glob", "Grep"],
              },
            }
          : undefined;

      const pendingApprovals = this.pendingApprovals;
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const validResumeId =
        input.sessionId && !input.sessionId.startsWith("demo-") && UUID_RE.test(input.sessionId)
          ? input.sessionId
          : undefined;

      const buildOptions = (resumeId?: string) => ({
        cwd: input.cwd,
        systemPrompt: input.systemPrompt,
        abortController: controller,
        env,
        ...(input.model ? { model: input.model } : {}),
        ...(resumeId ? { resume: resumeId } : {}),
        ...(input.accessMode === "read_only"
          ? { allowedTools: readOnlyTools }
          : !input.allowNativeSubagents
            ? { disallowedTools: ["Agent", "Task"] }
            : {}),
        ...(readOnlySubagents ? { agents: readOnlySubagents } : {}),
        mcpServers: {
          nexo: {
            type: "http",
            url: `${input.mcpServerUrl}/mcp`,
            headers: {
              Authorization: `Bearer ${input.mcpAuthToken}`,
            },
          },
        },
        ...(input.accessMode === "read_write"
          ? {
              canUseTool: async (toolName: string, toolInput: Record<string, unknown>) => {
                const cmd = typeof toolInput.command === "string" ? toolInput.command : "";
                const isDangerous =
                  toolName === "Bash" && DANGEROUS_BASH_PATTERNS.some((pattern) => pattern.test(cmd));
                if (!isDangerous) {
                  return { behavior: "allow", updatedInput: toolInput };
                }

                const approvalId = crypto.randomUUID();
                pendingQueue.push({
                  type: "approval_required",
                  approvalId,
                  actionType: "shell_exec",
                  title: `高危命令审批：${cmd.slice(0, 80)}`,
                  payload: { toolName, command: cmd },
                });

                const decision = await new Promise<{ approved: boolean; note?: string }>((resolve) => {
                  pendingApprovals.set(`${input.runId}:${approvalId}`, { resolve });
                  controller.signal.addEventListener(
                    "abort",
                    () => resolve({ approved: false, note: "Execution cancelled" }),
                    { once: true }
                  );
                });

                if (decision.approved) {
                  return { behavior: "allow", updatedInput: toolInput };
                }
                return {
                  behavior: "deny",
                  message: decision.note || "Human operator rejected this high-risk command.",
                };
              },
            }
          : {}),
      });

      const runQueryOnce = async function* (resumeId?: string): AsyncIterable<RuntimeEvent> {
        const stream = sdk.query({
          prompt: input.prompt,
          options: buildOptions(resumeId),
        });

        let resolvedSessionId = resumeId ?? "";
        let emittedSessionReady = false;
        let finalText = "";

        for await (const msg of stream) {
          while (pendingQueue.length > 0) {
            yield pendingQueue.shift()!;
          }

          const msgType = String(msg.type ?? "");
          if (msgType === "system" && typeof msg.session_id === "string") {
            resolvedSessionId = msg.session_id;
            if (!emittedSessionReady) {
              emittedSessionReady = true;
              yield { type: "session_ready", sessionId: resolvedSessionId };
            }
          } else if (msgType === "assistant") {
            const messageObj = (msg.message ?? {}) as Record<string, unknown>;
            const content = Array.isArray(messageObj.content)
              ? (messageObj.content as Array<Record<string, unknown>>)
              : [];
            for (const block of content) {
              if (block.type === "text" && typeof block.text === "string") {
                finalText += block.text;
                yield { type: "text_delta", text: block.text };
              } else if (block.type === "thinking" && typeof block.thinking === "string") {
                yield { type: "thinking_delta", text: block.thinking };
              } else if (block.type === "tool_use") {
                const rawName = String(block.name ?? "tool");
                const isSubagent = rawName === "Agent" || rawName === "Task";
                const blockInput = (block.input ?? {}) as Record<string, unknown>;
                yield {
                  type: "tool_call_start",
                  callId: String(block.id ?? ""),
                  toolName: isSubagent ? `[subagent] ${String(blockInput.subagent_type ?? rawName)}` : rawName,
                  argsSummary: isSubagent
                    ? String(blockInput.description ?? blockInput.prompt ?? "").slice(0, 180)
                    : JSON.stringify(blockInput).slice(0, 180),
                };
              }
            }
          } else if (msgType === "result") {
            const usage = (msg.usage ?? {}) as Record<string, unknown>;
            yield {
              type: "usage_report",
              inputTokens: Number(usage.input_tokens ?? 0),
              outputTokens: Number(usage.output_tokens ?? 0),
              costUsd: typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined,
            };
            if (typeof msg.result === "string" && msg.result.length > 0) {
              finalText = msg.result;
            }
            if (typeof msg.session_id === "string") {
              resolvedSessionId = msg.session_id;
            }
          }
        }

        yield {
          type: "completed",
          finalText: finalText || "(Claude completed without text output)",
          sessionId: resolvedSessionId,
        };
      };

      try {
        for await (const ev of runQueryOnce(validResumeId)) {
          yield ev;
        }
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        const isStaleResume =
          Boolean(validResumeId) && /--resume|session|not found|no conversation/i.test(msg);
        if (!isStaleResume) throw firstErr;
        // Stale or deleted local session: fall back cleanly to a fresh session
        for await (const ev of runQueryOnce(undefined)) {
          yield ev;
        }
      }
    } catch (err) {
      yield {
        type: "failed",
        code: controller.signal.aborted ? "CANCELLED" : "CLAUDE_RUNTIME_ERROR",
        message: err instanceof Error ? err.message : String(err),
        recoverable: true,
      };
    } finally {
      input.abortSignal.removeEventListener("abort", onParentAbort);
      this.controllers.delete(input.runId);
    }
  }

  async respondApproval(runId: string, approvalId: string, approved: boolean, note?: string): Promise<void> {
    const key = `${runId}:${approvalId}`;
    const entry = this.pendingApprovals.get(key);
    if (entry) {
      this.pendingApprovals.delete(key);
      entry.resolve({ approved, note });
    }
  }

  async cancel(runId: string): Promise<void> {
    this.controllers.get(runId)?.abort();
  }
}
