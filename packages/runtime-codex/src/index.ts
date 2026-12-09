import type { AgentRuntimeAdapter, RuntimeEvent, RuntimeExecutionInput } from "@nexo/runtime-core";

interface CodexSdkThread {
  id: string | null;
  runStreamed(
    prompt: string,
    options?: { signal?: AbortSignal }
  ): Promise<{ events: AsyncIterable<Record<string, unknown>> }>;
}

interface CodexSdkInstance {
  startThread(options?: Record<string, unknown>): CodexSdkThread;
  resumeThread(threadId: string, options?: Record<string, unknown>): CodexSdkThread;
}

/**
 * Adapter wrapping @openai/codex-sdk with unified RuntimeEvent normalization,
 * persistent thread resume, isolated Worktree cwd, and MCP collaboration server config.
 */
export class CodexRuntimeAdapter implements AgentRuntimeAdapter {
  readonly kind = "codex" as const;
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

    try {
      const sdk = (await import("@openai/codex-sdk")) as unknown as {
        Codex: new (opts?: Record<string, unknown>) => CodexSdkInstance;
      };

      const existingFeatures =
        input.codexConfig?.features && typeof input.codexConfig.features === "object"
          ? (input.codexConfig.features as Record<string, unknown>)
          : {};

      const codex = new sdk.Codex({
        apiKey: input.apiKey || process.env.OPENAI_API_KEY,
        ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
        config: {
          ...(input.codexConfig ?? {}),
          features: {
            ...existingFeatures,
            multi_agent: input.allowNativeSubagents,
          },
          mcp_servers: {
            nexo: {
              url: `${input.mcpServerUrl}/mcp`,
              http_headers: {
                Authorization: `Bearer ${input.mcpAuthToken}`,
              },
            },
          },
        },
      });

      const threadOptions: Record<string, unknown> = {
        workingDirectory: input.cwd,
        skipGitRepoCheck: true,
        sandboxMode: input.accessMode === "read_only" ? "read-only" : "workspace-write",
        approvalPolicy: "never",
        ...(input.model ? { model: input.model } : {}),
      };

      const validResumeId =
        input.sessionId && !input.sessionId.startsWith("demo-") ? input.sessionId : null;

      const thread = validResumeId
        ? codex.resumeThread(validResumeId, threadOptions)
        : codex.startThread(threadOptions);

      const fullPrompt = `${input.systemPrompt}\n\n---\n\n${input.prompt}`;
      const { events } = await thread.runStreamed(fullPrompt, { signal: controller.signal });

      let resolvedSessionId = validResumeId ?? thread.id ?? "";
      let finalText = "";
      let inputTokens = 0;
      let outputTokens = 0;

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
          const isSubagentItem =
            itemType === "collab_tool_call" || itemType.includes("subagent") || itemType.includes("agent_spawn");
          if (itemType === "command_execution" || itemType === "mcp_tool_call" || isSubagentItem) {
            yield {
              type: "tool_call_start",
              callId: String(item.id ?? ""),
              toolName: isSubagentItem
                ? `[subagent] ${String(item.tool ?? item.agent_role ?? itemType)}`
                : String(item.tool ?? item.command ?? itemType),
              argsSummary: JSON.stringify(item.prompt ?? item.arguments ?? item.command ?? "").slice(0, 180),
            };
          }
        } else if (type === "item.completed") {
          const item = (rawEvent.item ?? {}) as Record<string, unknown>;
          const itemType = String(item.type ?? "");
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
              callId: String(item.id ?? ""),
              toolName: isSubagentItem
                ? `[subagent] ${String(item.tool ?? item.agent_role ?? itemType)}`
                : String(item.tool ?? item.command ?? itemType),
              ok: item.status !== "failed",
              outputSummary: String(item.aggregated_output ?? item.result ?? "").slice(0, 200),
            };
          }
        } else if (type === "turn.completed") {
          const usage = (rawEvent.usage ?? {}) as Record<string, unknown>;
          inputTokens += Number(usage.input_tokens ?? 0);
          outputTokens += Number(usage.output_tokens ?? 0);
          yield { type: "usage_report", inputTokens, outputTokens };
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
