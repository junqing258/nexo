import { estimateModelContextWindow } from "@nexo/shared";
import {
  buildSkillsPromptSection,
  readCodexSessionContextUsage,
  type AgentRuntimeAdapter,
  type RuntimeEvent,
  type RuntimeExecutionInput,
} from "@nexo/runtime-core";

export type CodexUserInput =
  | { type: "text"; text: string }
  | { type: "local_image"; path: string };

export interface CodexSdkThread {
  id: string | null;
  runStreamed(
    prompt: string | CodexUserInput[],
    options?: { signal?: AbortSignal }
  ): Promise<{ events: AsyncIterable<Record<string, unknown>> }>;
}

export interface CodexSdkInstance {
  startThread(options?: Record<string, unknown>): CodexSdkThread;
  resumeThread(threadId: string, options?: Record<string, unknown>): CodexSdkThread;
}

export type CodexSdkFactory = (opts?: Record<string, unknown>) => Promise<CodexSdkInstance> | CodexSdkInstance;

function summarizeFileChanges(item: Record<string, unknown>): string {
  const changes = Array.isArray(item.changes) ? (item.changes as Array<Record<string, unknown>>) : [];
  if (changes.length === 0) return "file_change";
  return changes
    .map((c) => `${String(c.kind ?? "update")}: ${String(c.path ?? "")}`)
    .join(", ")
    .slice(0, 180);
}

function extractCodexToolOutput(item: Record<string, unknown>): string {
  if (item.error && typeof item.error === "object" && "message" in item.error) {
    return `ERROR: ${String((item.error as { message?: unknown }).message ?? "")}`;
  }
  if (typeof item.aggregated_output === "string" && item.aggregated_output.length > 0) {
    return item.aggregated_output;
  }
  if (typeof item.result === "string") {
    return item.result;
  }
  if (item.result && typeof item.result === "object") {
    const resObj = item.result as { content?: unknown };
    if (Array.isArray(resObj.content)) {
      const text = resObj.content
        .map((c) =>
          c && typeof c === "object" && "text" in c && typeof (c as { text?: unknown }).text === "string"
            ? (c as { text: string }).text
            : ""
        )
        .filter(Boolean)
        .join("\n");
      if (text) return text;
    }
    return JSON.stringify(item.result);
  }
  return "";
}

/**
 * Adapter wrapping @openai/codex-sdk with unified RuntimeEvent normalization,
 * persistent thread resume, isolated Worktree cwd, file_change event visibility,
 * skill injection, and non-destructive MCP collaboration server config.
 */
export class CodexRuntimeAdapter implements AgentRuntimeAdapter {
  readonly kind = "codex" as const;
  private readonly controllers = new Map<string, AbortController>();
  private readonly pendingApprovals = new Map<
    string,
    { resolve: (decision: { approved: boolean; note?: string }) => void }
  >();
  private readonly sdkFactory?: CodexSdkFactory;
  private readonly sessionHomeDir?: string;

  constructor(opts?: { sdkFactory?: CodexSdkFactory; sessionHomeDir?: string }) {
    this.sdkFactory = opts?.sdkFactory;
    this.sessionHomeDir = opts?.sessionHomeDir;
  }

  async *execute(input: RuntimeExecutionInput): AsyncIterable<RuntimeEvent> {
    const controller = new AbortController();
    this.controllers.set(input.runId, controller);
    const onParentAbort = () => controller.abort();
    input.abortSignal.addEventListener("abort", onParentAbort, { once: true });

    try {
      const existingFeatures =
        input.codexConfig?.features && typeof input.codexConfig.features === "object"
          ? (input.codexConfig.features as Record<string, unknown>)
          : {};

      const existingMcpServers =
        input.codexConfig?.mcp_servers && typeof input.codexConfig.mcp_servers === "object"
          ? (input.codexConfig.mcp_servers as Record<string, unknown>)
          : {};

      const codexOpts: Record<string, unknown> = {
        apiKey: input.apiKey || process.env.OPENAI_API_KEY,
        ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
        config: {
          ...(input.codexConfig ?? {}),
          features: {
            ...existingFeatures,
            multi_agent: input.allowNativeSubagents,
          },
          mcp_servers: {
            ...existingMcpServers,
            nexo: {
              url: `${input.mcpServerUrl}/mcp`,
              http_headers: {
                Authorization: `Bearer ${input.mcpAuthToken}`,
              },
              default_tools_approval_mode: "approve",
            },
          },
        },
      };

      const codex: CodexSdkInstance = this.sdkFactory
        ? await this.sdkFactory(codexOpts)
        : new (
            (await import("@openai/codex-sdk")) as unknown as {
              Codex: new (opts?: Record<string, unknown>) => CodexSdkInstance;
            }
          ).Codex(codexOpts);

      const threadOptions: Record<string, unknown> = {
        workingDirectory: input.cwd,
        skipGitRepoCheck: true,
        sandboxMode: input.accessMode === "read_only" ? "read-only" : "workspace-write",
        approvalPolicy: "never",
        ...(input.model ? { model: input.model } : {}),
        ...(input.additionalDirectories && input.additionalDirectories.length > 0
          ? { additionalDirectories: input.additionalDirectories }
          : {}),
      };

      const validResumeId =
        input.sessionId && !input.sessionId.startsWith("demo-") ? input.sessionId : null;

      const thread = validResumeId
        ? codex.resumeThread(validResumeId, threadOptions)
        : codex.startThread(threadOptions);

      const skillsSection = buildSkillsPromptSection(input.allowedSkills, input.resolvedSkills);
      const effectiveSystemPrompt = skillsSection ? `${input.systemPrompt}\n${skillsSection}` : input.systemPrompt;
      const fullPrompt = `${effectiveSystemPrompt}\n\n---\n\n${input.prompt}`;
      const imageAttachments = (input.attachments ?? []).filter((a) => a.kind === "image");
      const threadInput: string | CodexUserInput[] =
        imageAttachments.length > 0
          ? [
              { type: "text", text: fullPrompt },
              ...imageAttachments.map((img) => ({ type: "local_image" as const, path: img.path })),
            ]
          : fullPrompt;
      const { events } = await thread.runStreamed(threadInput, { signal: controller.signal });

      let resolvedSessionId = validResumeId ?? thread.id ?? "";
      let finalText = "";
      let inputTokens = 0;
      let outputTokens = 0;
      const startedToolCallIds = new Set<string>();

      for await (const rawEvent of events) {
        const type = String(rawEvent.type ?? "");
        if (type === "thread.started") {
          const tid = String(rawEvent.thread_id ?? thread.id ?? "");
          if (tid) {
            resolvedSessionId = tid;
            yield { type: "session_ready", sessionId: tid };
          }
        } else if (type === "item.started") {
          const item = (rawEvent.item ?? {}) as Record<string, unknown>;
          const itemType = String(item.type ?? "");
          const callId = String(item.id ?? "");
          const isSubagentItem =
            itemType === "collab_tool_call" || itemType.includes("subagent") || itemType.includes("agent_spawn");
          if (itemType === "command_execution" || itemType === "mcp_tool_call" || isSubagentItem) {
            if (callId) startedToolCallIds.add(callId);
            yield {
              type: "tool_call_start",
              callId,
              toolName: isSubagentItem
                ? `[subagent] ${String(item.tool ?? item.agent_role ?? itemType)}`
                : String(item.tool ?? item.command ?? itemType),
              argsSummary: JSON.stringify(item.prompt ?? item.arguments ?? item.command ?? "").slice(0, 180),
            };
          } else if (itemType === "file_change") {
            if (callId) startedToolCallIds.add(callId);
            yield {
              type: "tool_call_start",
              callId,
              toolName: "file_change",
              argsSummary: summarizeFileChanges(item),
            };
          }
        } else if (type === "item.completed") {
          const item = (rawEvent.item ?? {}) as Record<string, unknown>;
          const itemType = String(item.type ?? "");
          const callId = String(item.id ?? "");
          const isSubagentItem =
            itemType === "collab_tool_call" || itemType.includes("subagent") || itemType.includes("agent_spawn");
          if (itemType === "agent_message" && typeof item.text === "string") {
            finalText = item.text;
            yield { type: "text_delta", text: item.text };
          } else if (itemType === "reasoning" && typeof item.text === "string") {
            yield { type: "thinking_delta", text: item.text };
          } else if (itemType === "command_execution" || itemType === "mcp_tool_call" || isSubagentItem) {
            yield {
              type: "tool_call_end",
              callId,
              toolName: isSubagentItem
                ? `[subagent] ${String(item.tool ?? item.agent_role ?? itemType)}`
                : String(item.tool ?? item.command ?? itemType),
              ok: item.status !== "failed",
              outputSummary: extractCodexToolOutput(item).slice(0, 200),
            };
          } else if (itemType === "file_change") {
            const summary = summarizeFileChanges(item);
            if (!callId || !startedToolCallIds.has(callId)) {
              yield {
                type: "tool_call_start",
                callId,
                toolName: "file_change",
                argsSummary: summary,
              };
            }
            yield {
              type: "tool_call_end",
              callId,
              toolName: "file_change",
              ok: item.status !== "failed",
              outputSummary: summary,
            };
          }
        } else if (type === "turn.completed") {
          const usage = (rawEvent.usage ?? {}) as Record<string, unknown>;
          const turnInput = Number(usage.input_tokens ?? 0);
          const turnOutput = Number(usage.output_tokens ?? 0);
          inputTokens += turnInput;
          outputTokens += turnOutput;

          const sessionContext = readCodexSessionContextUsage(
            resolvedSessionId || thread.id || "",
            this.sessionHomeDir ? { homeDir: this.sessionHomeDir } : undefined
          );
          const contextUsedTokens = sessionContext?.usedTokens ?? turnInput + turnOutput;
          const contextWindowTokens =
            sessionContext?.windowTokens ?? estimateModelContextWindow("codex", input.model);

          yield {
            type: "usage_report",
            inputTokens,
            outputTokens,
            ...(contextUsedTokens > 0 ? { contextUsedTokens, contextWindowTokens } : {}),
          };
        } else if (type === "turn.failed" || type === "error") {
          yield {
            type: "failed",
            code: "CODEX_TURN_FAILED",
            message: String(rawEvent.message ?? JSON.stringify(rawEvent.error ?? rawEvent)),
            recoverable: true,
          };
          return;
        }
      }

      yield {
        type: "completed",
        finalText: finalText || "(Codex completed without text output)",
        sessionId: resolvedSessionId || thread.id || "",
      };
    } catch (err) {
      yield {
        type: "failed",
        code: controller.signal.aborted ? "CANCELLED" : "CODEX_RUNTIME_ERROR",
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
