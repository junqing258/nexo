import crypto from "node:crypto";
import { estimateModelContextWindow } from "@nexo/shared";
import {
  buildSkillsPromptSection,
  type AgentRuntimeAdapter,
  type RuntimeEvent,
  type RuntimeExecutionInput,
} from "@nexo/runtime-core";

const DANGEROUS_BASH_PATTERNS = [
  /\brm\s+-rf\b/i,
  /\bdrop\s+table\b/i,
  /\bgit\s+push\s+.*--force\b/i,
  /\bgit\s+reset\s+--hard\b/i,
];

const WRITE_TOOLS = ["Write", "Edit", "Bash", "NotebookEdit"];

export type ClaudeSdkQueryFn = (params: {
  prompt: string;
  options?: Record<string, unknown>;
}) => AsyncIterable<Record<string, unknown>>;

class AsyncEventQueue<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;
  private failure: unknown = null;

  push(item: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: item, done: false });
    } else {
      this.buffer.push(item);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()!({ value: undefined as unknown as T, done: true });
    }
  }

  fail(err: unknown): void {
    if (this.closed) return;
    this.failure = err;
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()!({ value: undefined as unknown as T, done: true });
    }
  }

  async *[Symbol.asyncIterator](): AsyncIterableIterator<T> {
    while (true) {
      if (this.buffer.length > 0) {
        yield this.buffer.shift()!;
        continue;
      }
      if (this.closed) {
        if (this.failure !== null) throw this.failure;
        return;
      }
      const next = await new Promise<IteratorResult<T>>((resolve) => {
        this.waiters.push(resolve);
      });
      if (next.done) {
        if (this.failure !== null) throw this.failure;
        return;
      }
      yield next.value;
    }
  }
}

function extractToolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "text" in item && typeof item.text === "string") {
          return item.text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return content ? JSON.stringify(content) : "";
}

function extractClaudeContextTokens(usage: Record<string, unknown>): number {
  const input = Number(usage.input_tokens ?? 0);
  const cacheCreate = Number(usage.cache_creation_input_tokens ?? 0);
  const cacheRead = Number(usage.cache_read_input_tokens ?? 0);
  const output = Number(usage.output_tokens ?? 0);
  const total = input + cacheCreate + cacheRead + output;
  return Number.isFinite(total) && total > 0 ? total : 0;
}

function resolveClaudeContextWindow(
  modelUsage: unknown,
  resolvedModel: string | null
): number {
  if (modelUsage && typeof modelUsage === "object") {
    const map = modelUsage as Record<string, Record<string, unknown> | undefined>;
    if (resolvedModel && map[resolvedModel]) {
      const cw = Number(map[resolvedModel]?.contextWindow ?? 0);
      if (Number.isFinite(cw) && cw > 0) return cw;
    }
    for (const entry of Object.values(map)) {
      const cw = Number(entry?.contextWindow ?? 0);
      if (Number.isFinite(cw) && cw > 0) return cw;
    }
  }
  return estimateModelContextWindow("claude", resolvedModel);
}

/**
 * Adapter wrapping @anthropic-ai/claude-agent-sdk with persistent session resume,
 * strict read-only tool enforcement, non-deadlocking canUseTool human-in-the-loop
 * approval interception, tool result tracking, skill injection, and shared mcp-nexo tools.
 */
export class ClaudeRuntimeAdapter implements AgentRuntimeAdapter {
  readonly kind = "claude" as const;
  private readonly controllers = new Map<string, AbortController>();
  private readonly pendingApprovals = new Map<
    string,
    { resolve: (decision: { approved: boolean; note?: string }) => void }
  >();
  private readonly queryLoader?: () => Promise<ClaudeSdkQueryFn>;

  constructor(opts?: { queryLoader?: () => Promise<ClaudeSdkQueryFn> }) {
    this.queryLoader = opts?.queryLoader;
  }

  async *execute(input: RuntimeExecutionInput): AsyncIterable<RuntimeEvent> {
    const controller = new AbortController();
    this.controllers.set(input.runId, controller);
    const onParentAbort = () => controller.abort();
    input.abortSignal.addEventListener("abort", onParentAbort, { once: true });

    try {
      const queryFn: ClaudeSdkQueryFn = this.queryLoader
        ? await this.queryLoader()
        : ((await import("@anthropic-ai/claude-agent-sdk")) as unknown as { query: ClaudeSdkQueryFn }).query;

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

      const disallowedTools =
        input.accessMode === "read_only"
          ? [...WRITE_TOOLS, ...(input.allowNativeSubagents ? [] : ["Agent", "Task"])]
          : !input.allowNativeSubagents
            ? ["Agent", "Task"]
            : undefined;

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

      const skillsSection = buildSkillsPromptSection(input.allowedSkills, input.resolvedSkills);
      const effectiveSystemPrompt = skillsSection ? `${input.systemPrompt}\n${skillsSection}` : input.systemPrompt;

      const pendingApprovals = this.pendingApprovals;
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const validResumeId =
        input.sessionId && !input.sessionId.startsWith("demo-") && UUID_RE.test(input.sessionId)
          ? input.sessionId
          : undefined;

      const runQueryOnce = async function* (resumeId?: string): AsyncIterable<RuntimeEvent> {
        const eventQueue = new AsyncEventQueue<RuntimeEvent>();
        const toolNamesByCallId = new Map<string, string>();

        const options: Record<string, unknown> = {
          cwd: input.cwd,
          systemPrompt: effectiveSystemPrompt,
          abortController: controller,
          env,
          ...(input.model ? { model: input.model } : {}),
          ...(resumeId ? { resume: resumeId } : {}),
          ...(input.additionalDirectories && input.additionalDirectories.length > 0
            ? { additionalDirectories: input.additionalDirectories }
            : {}),
          ...(input.accessMode === "read_only" ? { allowedTools: readOnlyTools } : {}),
          ...(disallowedTools ? { disallowedTools } : {}),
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
          canUseTool: async (toolName: string, toolInput: Record<string, unknown>) => {
            if (input.accessMode === "read_only") {
              if (WRITE_TOOLS.includes(toolName)) {
                return {
                  behavior: "deny",
                  message: `Agent is in read_only mode; tool "${toolName}" is disallowed.`,
                };
              }
              return { behavior: "allow", updatedInput: toolInput };
            }

            const cmd = typeof toolInput.command === "string" ? toolInput.command : "";
            const isDangerous =
              toolName === "Bash" && DANGEROUS_BASH_PATTERNS.some((pattern) => pattern.test(cmd));
            if (!isDangerous) {
              return { behavior: "allow", updatedInput: toolInput };
            }

            const approvalId = crypto.randomUUID();
            eventQueue.push({
              type: "approval_required",
              approvalId,
              actionType: "shell_exec",
              title: `高危命令审批：${cmd.slice(0, 80)}`,
              payload: { toolName, command: cmd },
            });

            const decision = await new Promise<{ approved: boolean; note?: string }>((resolve) => {
              const key = `${input.runId}:${approvalId}`;
              pendingApprovals.set(key, { resolve });
              controller.signal.addEventListener(
                "abort",
                () => {
                  pendingApprovals.delete(key);
                  resolve({ approved: false, note: "Execution cancelled" });
                },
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
        };

        const producer = (async () => {
          try {
            const stream = queryFn({
              prompt: input.prompt,
              options,
            });

            let resolvedSessionId = resumeId ?? "";
            let emittedSessionReady = false;
            let finalText = "";
            let resolvedModel: string | null = input.model ?? null;
            let lastMainContextTokens = 0;

            for await (const msg of stream) {
              const msgType = String(msg.type ?? "");
              if (msgType === "system") {
                if (typeof msg.model === "string" && msg.model.trim()) {
                  resolvedModel = msg.model.trim();
                }
                if (typeof msg.session_id === "string") {
                  resolvedSessionId = msg.session_id;
                  if (!emittedSessionReady) {
                    emittedSessionReady = true;
                    eventQueue.push({ type: "session_ready", sessionId: resolvedSessionId });
                  }
                }
              } else if (msgType === "assistant") {
                const messageObj = (msg.message ?? {}) as Record<string, unknown>;
                const isMainLoop = !msg.parent_tool_use_id;
                if (isMainLoop) {
                  if (typeof messageObj.model === "string" && messageObj.model.trim()) {
                    resolvedModel = messageObj.model.trim();
                  }
                  if (messageObj.usage && typeof messageObj.usage === "object") {
                    const turnContext = extractClaudeContextTokens(
                      messageObj.usage as Record<string, unknown>
                    );
                    if (turnContext > 0) {
                      lastMainContextTokens = turnContext;
                      eventQueue.push({
                        type: "usage_report",
                        inputTokens: 0,
                        outputTokens: 0,
                        contextUsedTokens: lastMainContextTokens,
                        contextWindowTokens: estimateModelContextWindow("claude", resolvedModel),
                      });
                    }
                  }
                }
                const content = Array.isArray(messageObj.content)
                  ? (messageObj.content as Array<Record<string, unknown>>)
                  : [];
                for (const block of content) {
                  if (block.type === "text" && typeof block.text === "string") {
                    finalText += block.text;
                    eventQueue.push({ type: "text_delta", text: block.text });
                  } else if (block.type === "thinking" && typeof block.thinking === "string") {
                    eventQueue.push({ type: "thinking_delta", text: block.thinking });
                  } else if (block.type === "tool_use") {
                    const rawName = String(block.name ?? "tool");
                    const callId = String(block.id ?? "");
                    const isSubagent = rawName === "Agent" || rawName === "Task";
                    const blockInput = (block.input ?? {}) as Record<string, unknown>;
                    const displayName = isSubagent
                      ? `[subagent] ${String(blockInput.subagent_type ?? rawName)}`
                      : rawName;
                    if (callId) {
                      toolNamesByCallId.set(callId, displayName);
                    }
                    eventQueue.push({
                      type: "tool_call_start",
                      callId,
                      toolName: displayName,
                      argsSummary: isSubagent
                        ? String(blockInput.description ?? blockInput.prompt ?? "").slice(0, 180)
                        : JSON.stringify(blockInput).slice(0, 180),
                    });
                  }
                }
              } else if (msgType === "user") {
                const messageObj = (msg.message ?? {}) as Record<string, unknown>;
                const content = Array.isArray(messageObj.content)
                  ? (messageObj.content as Array<Record<string, unknown>>)
                  : [];
                for (const block of content) {
                  if (block.type === "tool_result") {
                    const callId = String(block.tool_use_id ?? "");
                    const toolName = toolNamesByCallId.get(callId) ?? "tool";
                    const outputSummary = extractToolResultText(block.content).slice(0, 200);
                    eventQueue.push({
                      type: "tool_call_end",
                      callId,
                      toolName,
                      ok: block.is_error !== true,
                      outputSummary,
                    });
                  }
                }
              } else if (msgType === "result") {
                const usage = (msg.usage ?? {}) as Record<string, unknown>;
                const rawInput = Number(usage.input_tokens ?? 0);
                const cacheCreate = Number(usage.cache_creation_input_tokens ?? 0);
                const cacheRead = Number(usage.cache_read_input_tokens ?? 0);
                const rawOutput = Number(usage.output_tokens ?? 0);
                const totalInputTokens = rawInput + cacheCreate + cacheRead;
                const contextWindowTokens = resolveClaudeContextWindow(msg.modelUsage, resolvedModel);
                const fallbackContextTokens = extractClaudeContextTokens(usage);
                const contextUsedTokens =
                  lastMainContextTokens > 0 ? lastMainContextTokens : fallbackContextTokens;

                eventQueue.push({
                  type: "usage_report",
                  inputTokens: totalInputTokens,
                  outputTokens: rawOutput,
                  costUsd: typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined,
                  ...(contextUsedTokens > 0 ? { contextUsedTokens, contextWindowTokens } : {}),
                });
                if (typeof msg.result === "string" && msg.result.length > 0) {
                  finalText = msg.result;
                }
                if (typeof msg.session_id === "string") {
                  resolvedSessionId = msg.session_id;
                }
              }
            }

            eventQueue.push({
              type: "completed",
              finalText: finalText || "(Claude completed without text output)",
              sessionId: resolvedSessionId,
            });
            eventQueue.close();
          } catch (err) {
            eventQueue.fail(err);
          }
        })();

        try {
          for await (const ev of eventQueue) {
            yield ev;
          }
        } finally {
          await producer.catch(() => undefined);
        }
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
