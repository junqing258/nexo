import type { AccessMode, MessageAttachment, RuntimeKind, SkillDefinition } from "@nexo/shared";

export interface RuntimeExecutionInput {
  runId: string;
  teamId: string;
  agentId: string;
  agentName: string;
  agentRole: string;
  sessionId: string | null;
  systemPrompt: string;
  prompt: string;
  model?: string | null;
  cwd: string;
  accessMode: AccessMode;
  allowNativeSubagents: boolean;
  mcpServerUrl: string;
  mcpAuthToken: string;
  apiKey?: string;
  baseUrl?: string;
  envOverrides?: Record<string, string>;
  codexConfig?: Record<string, unknown>;
  allowedSkills: string[];
  resolvedSkills?: SkillDefinition[];
  attachments?: MessageAttachment[];
  additionalDirectories?: string[];
  timeoutSeconds: number;
  abortSignal: AbortSignal;
}

export type RuntimeEvent =
  | { type: "session_ready"; sessionId: string }
  | { type: "thinking_delta"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "tool_call_start"; callId: string; toolName: string; argsSummary: string }
  | { type: "tool_call_end"; callId: string; toolName: string; ok: boolean; outputSummary: string }
  | {
      type: "approval_required";
      approvalId: string;
      actionType: "shell_exec" | "file_write" | "git_push" | "external_api" | "custom";
      title: string;
      payload: Record<string, unknown>;
    }
  | {
      type: "usage_report";
      inputTokens: number;
      outputTokens: number;
      costUsd?: number;
      contextUsedTokens?: number;
      contextWindowTokens?: number;
    }
  | { type: "completed"; finalText: string; sessionId: string }
  | { type: "failed"; code: string; message: string; recoverable: boolean };

export interface AgentRuntimeAdapter {
  readonly kind: RuntimeKind;
  execute(input: RuntimeExecutionInput): AsyncIterable<RuntimeEvent>;
  respondApproval(runId: string, approvalId: string, approved: boolean, note?: string): Promise<void>;
  cancel(runId: string): Promise<void>;
}

export class RuntimeRegistry {
  private readonly adapters = new Map<RuntimeKind, AgentRuntimeAdapter>();

  register(adapter: AgentRuntimeAdapter): void {
    this.adapters.set(adapter.kind, adapter);
  }

  get(kind: RuntimeKind): AgentRuntimeAdapter {
    const adapter = this.adapters.get(kind);
    if (!adapter) {
      throw new Error(`No runtime adapter registered for "${kind}"`);
    }
    return adapter;
  }

  has(kind: RuntimeKind): boolean {
    return this.adapters.has(kind);
  }
}
