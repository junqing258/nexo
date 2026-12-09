import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, ApprovalRequest, Message, Task } from "@nexo/shared";
import { useNexoStore } from "../useNexoStore.js";

const mockAgent: Agent = {
  id: "agent-dev",
  teamId: "team-1",
  name: "研发工程师",
  role: "developer",
  isCoordinator: false,
  avatarIcon: "code-2",
  accentColor: "#22c55e",
  systemPrompt: "dev",
  runtime: "codex",
  providerId: "cc-switch:active",
  model: null,
  sessionId: null,
  lastReadSeq: 0,
  status: "idle",
  waitingReason: null,
  waitingTaskId: null,
  worktreePath: "/tmp/wt",
  worktreeBranch: "nexo/dev/1",
  accessMode: "read_write",
  allowNativeSubagents: true,
  skills: [],
  budgetConfig: { maxTokensPerTask: 200000, maxTurnsPerTask: 30, timeoutSeconds: 600 },
  queueDepth: 0,
  createdAt: 1,
  updatedAt: 1,
};

describe("useNexoStore stream event reducer", () => {
  beforeEach(() => {
    // Minimal window.nexo stub for side-effect refreshes triggered on message.created
    (globalThis as unknown as { window: unknown }).window = {
      nexo: {
        metrics: {
          getSummary: vi.fn(async () => ({
            totalRuns: 1,
            totalInputTokens: 100,
            totalOutputTokens: 50,
            totalCostUsd: 0.01,
            byAgent: [],
          })),
        },
        memory: {
          list: vi.fn(async () => []),
        },
      },
    };

    useNexoStore.setState({
      activeTeamId: "team-1",
      agents: [mockAgent],
      messages: [],
      tasks: [],
      pendingApprovals: [],
      memories: [],
      streamingByAgent: {},
      inspectorOpen: false,
      inspectorTab: "tasks",
      bannerNotice: null,
    });
  });

  it("accumulates streaming deltas, clears draft on final message, and isolates other teams", () => {
    const store = useNexoStore.getState();

    // Events for another team must be ignored
    store.applyStreamEvent({
      type: "run.stream.delta",
      teamId: "other-team",
      runId: "r0",
      agentId: "agent-dev",
      kind: "text",
      text: "ignored",
    });
    expect(useNexoStore.getState().streamingByAgent["agent-dev"]).toBeUndefined();

    // Streaming thinking + tool_start + tool_end + text
    store.applyStreamEvent({
      type: "run.stream.delta",
      teamId: "team-1",
      runId: "r1",
      agentId: "agent-dev",
      kind: "thinking",
      text: "分析中...",
    });
    store.applyStreamEvent({
      type: "run.stream.delta",
      teamId: "team-1",
      runId: "r1",
      agentId: "agent-dev",
      kind: "tool_start",
      callId: "c1",
      toolName: "[subagent] researcher",
      argsSummary: "search RLS",
    });
    store.applyStreamEvent({
      type: "run.stream.delta",
      teamId: "team-1",
      runId: "r1",
      agentId: "agent-dev",
      kind: "tool_end",
      callId: "c1",
      toolName: "[subagent] researcher",
      ok: true,
      outputSummary: "found 2 files",
    });
    store.applyStreamEvent({
      type: "run.stream.delta",
      teamId: "team-1",
      runId: "r1",
      agentId: "agent-dev",
      kind: "text",
      text: "已完成修复。",
    });

    const draft = useNexoStore.getState().streamingByAgent["agent-dev"]!;
    expect(draft.thinking).toBe("分析中...");
    expect(draft.text).toBe("已完成修复。");
    expect(draft.toolSteps).toHaveLength(1);
    expect(draft.toolSteps[0]!.ok).toBe(true);

    // Final message clears streaming draft & deduplicates by id
    const msg: Message = {
      id: "m1",
      teamId: "team-1",
      seq: 1,
      clientMsgId: null,
      senderType: "agent",
      senderAgentId: "agent-dev",
      content: "已完成修复。",
      mentions: [],
      taskId: null,
      metadata: {},
      createdAt: 2,
    };
    store.applyStreamEvent({ type: "message.created", teamId: "team-1", message: msg });
    store.applyStreamEvent({ type: "message.created", teamId: "team-1", message: msg });

    expect(useNexoStore.getState().messages).toHaveLength(1);
    expect(useNexoStore.getState().streamingByAgent["agent-dev"]).toBeUndefined();
  });

  it("handles agent status transitions, task updates, approvals, and guardrail banners", () => {
    const store = useNexoStore.getState();

    store.applyStreamEvent({
      type: "agent.status.updated",
      teamId: "team-1",
      agentId: "agent-dev",
      status: "waiting",
      waitingReason: "waiting_for_fix",
      queueDepth: 2,
      activeTaskId: "task-1",
    });
    expect(useNexoStore.getState().agents[0]!.status).toBe("waiting");
    expect(useNexoStore.getState().agents[0]!.waitingReason).toBe("waiting_for_fix");
    expect(useNexoStore.getState().agents[0]!.queueDepth).toBe(2);

    const task: Task = {
      id: "task-1",
      teamId: "team-1",
      rootRequestId: "root-1",
      parentTaskId: null,
      creatorType: "human",
      creatorAgentId: null,
      assigneeAgentId: "agent-dev",
      title: "Fix RLS",
      description: "Add WITH CHECK",
      acceptanceCriteria: null,
      status: "in_progress",
      blocksCreator: false,
      hopCount: 1,
      pingPongCount: 0,
      sourceBranch: null,
      outputBranch: null,
      outputCommitSha: null,
      resultSummary: null,
      createdAt: 1,
      updatedAt: 1,
    };
    store.applyStreamEvent({ type: "task.updated", teamId: "team-1", task });
    store.applyStreamEvent({ type: "task.updated", teamId: "team-1", task: { ...task, status: "completed" } });
    expect(useNexoStore.getState().tasks).toHaveLength(1);
    expect(useNexoStore.getState().tasks[0]!.status).toBe("completed");

    const approval: ApprovalRequest = {
      id: "ap-1",
      teamId: "team-1",
      agentId: "agent-dev",
      taskId: "task-1",
      runId: "r1",
      actionType: "shell_exec",
      title: "rm -rf tmp",
      payload: { command: "rm -rf tmp" },
      status: "pending",
      decisionNote: null,
      createdAt: 1,
      decidedAt: null,
    };
    store.applyStreamEvent({ type: "approval.requested", teamId: "team-1", approval });
    expect(useNexoStore.getState().pendingApprovals).toHaveLength(1);
    expect(useNexoStore.getState().inspectorOpen).toBe(true);
    expect(useNexoStore.getState().inspectorTab).toBe("approvals");

    store.applyStreamEvent({
      type: "approval.resolved",
      teamId: "team-1",
      approval: { ...approval, status: "approved" },
    });
    expect(useNexoStore.getState().pendingApprovals).toHaveLength(0);

    store.applyStreamEvent({
      type: "guardrail.triggered",
      teamId: "team-1",
      guardrailType: "max_hops",
      detail: "已触发最大调用深度熔断",
    });
    expect(useNexoStore.getState().bannerNotice).toContain("熔断");
    store.dismissBanner();
    expect(useNexoStore.getState().bannerNotice).toBeNull();
  });
});
