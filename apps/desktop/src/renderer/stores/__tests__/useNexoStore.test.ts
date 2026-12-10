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

    store.applyStreamEvent({
      type: "agent.context.updated",
      teamId: "team-1",
      agentId: "agent-dev",
      contextUsage: { usedTokens: 51_200, windowTokens: 258_400, updatedAt: 999 },
    });
    expect(useNexoStore.getState().agents[0]!.contextUsage).toEqual({
      usedTokens: 51_200,
      windowTokens: 258_400,
      updatedAt: 999,
    });
    store.applyStreamEvent({
      type: "agent.context.updated",
      teamId: "team-1",
      agentId: "agent-dev",
      contextUsage: null,
    });
    expect(useNexoStore.getState().agents[0]!.contextUsage).toBeNull();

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

  it("handles agent CRUD actions and team.agents.synced stream events", async () => {
    const createdAgent: Agent = {
      ...mockAgent,
      id: "agent-reviewer",
      name: "代码审查员",
      role: "reviewer",
      isCoordinator: true,
      runtime: "claude",
      accessMode: "read_only",
    };

    const team = {
      id: "team-1",
      name: "AI 软件开发团队",
      repoPath: "/tmp/repo",
      defaultBranch: "main",
      coordinatorMode: "role_lead" as const,
      coordinatorAgentId: null as string | null,
      budgetPolicy: { dailyUsdLimit: 20, maxHops: 10, maxPingPong: 3 },
      memoryPolicy: { reviewMode: "auto_apply" as const, lockHumanEdits: true, injectCorrectionNotice: true },
      archivedAt: null,
      createdAt: 1,
      updatedAt: 1,
    };

    (globalThis as unknown as { window: unknown }).window = {
      nexo: {
        agent: {
          create: vi.fn(async () => createdAgent),
          update: vi.fn(async (_id: string, patch: Partial<Agent>) => ({ ...createdAgent, ...patch })),
          delete: vi.fn(async () => undefined),
        },
        team: {
          update: vi.fn(async (_id: string, patch: Partial<typeof team>) => ({ ...team, ...patch })),
        },
        metrics: {
          getSummary: vi.fn(async () => ({
            totalRuns: 0,
            totalInputTokens: 0,
            totalOutputTokens: 0,
            totalCostUsd: 0,
            byAgent: [],
          })),
        },
        memory: {
          list: vi.fn(async () => []),
        },
      },
    };

    useNexoStore.setState({
      teams: [team],
      activeTeamId: "team-1",
      agents: [mockAgent],
      selectedAgentId: mockAgent.id,
    });

    const store = useNexoStore.getState();

    await store.createAgent("team-1", {
      name: "代码审查员",
      role: "reviewer",
      isCoordinator: true,
      systemPrompt: "review",
      runtime: "claude",
    });
    expect(useNexoStore.getState().agents).toHaveLength(2);
    expect(useNexoStore.getState().teams[0]!.coordinatorAgentId).toBe("agent-reviewer");

    await store.updateAgent("agent-reviewer", { name: "安全审查员" });
    expect(useNexoStore.getState().agents.find((a) => a.id === "agent-reviewer")?.name).toBe("安全审查员");

    useNexoStore.setState({ selectedAgentId: "agent-reviewer" });
    await store.deleteAgent("agent-reviewer");
    expect(useNexoStore.getState().agents).toHaveLength(1);
    expect(useNexoStore.getState().selectedAgentId).toBe("agent-dev");
    expect(useNexoStore.getState().teams[0]!.coordinatorAgentId).toBeNull();

    // Multi-window stream sync event updates agents and cleans up deleted agent state
    store.applyStreamEvent({
      type: "team.agents.synced",
      teamId: "team-1",
      team: { ...team, coordinatorMode: "manual_only" },
      agents: [mockAgent],
      deletedAgentId: "agent-reviewer",
    });
    expect(useNexoStore.getState().teams[0]!.coordinatorMode).toBe("manual_only");
  });

  it("tracks detached windows and synchronizes teams.changed events across windows", () => {
    const team1 = {
      id: "team-1",
      name: "团队 A",
      repoPath: "/tmp/a",
      defaultBranch: "main",
      coordinatorMode: "role_lead" as const,
      coordinatorAgentId: null as string | null,
      budgetPolicy: { dailyUsdLimit: 20, maxHops: 10, maxPingPong: 3 },
      memoryPolicy: { reviewMode: "auto_apply" as const, lockHumanEdits: true, injectCorrectionNotice: true },
      archivedAt: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const team2 = { ...team1, id: "team-2", name: "团队 B", repoPath: "/tmp/b" };

    useNexoStore.setState({
      windowMode: "main",
      teams: [team1],
      activeTeamId: "team-1",
      detachedTeamIds: [],
    });

    const store = useNexoStore.getState();

    store.applyStreamEvent({
      type: "window.detached.changed",
      detachedTeamIds: ["team-1"],
    });
    expect(useNexoStore.getState().detachedTeamIds).toEqual(["team-1"]);

    store.applyStreamEvent({
      type: "teams.changed",
      teams: [team1, team2],
    });
    expect(useNexoStore.getState().teams).toHaveLength(2);

    store.applyStreamEvent({
      type: "window.detached.changed",
      detachedTeamIds: [],
    });
    expect(useNexoStore.getState().detachedTeamIds).toEqual([]);
  });

  it("updates voice model download progress on voice.download.progress stream events", () => {
    useNexoStore.setState({
      voiceStatus: {
        config: {
          mode: "local",
          language: "auto",
          useItn: true,
          inputDeviceId: null,
          localModelDir: null,
          localThreads: 2,
          modelSource: "github",
          apiPreset: "siliconflow",
          apiEndpoint: "https://api.siliconflow.cn/v1/audio/transcriptions",
          apiModel: "FunAudioLLM/SenseVoiceSmall",
        },
        defaultModelDir: "/tmp/models/sensevoice",
        resolvedModelDir: "/tmp/models/sensevoice",
        localModelReady: false,
        localModelFile: null,
        localRuntimeAvailable: true,
        hasApiKey: false,
        ready: false,
        download: { status: "idle", percent: 0, downloadedBytes: 0, totalBytes: 0 },
      },
    });

    const store = useNexoStore.getState();
    store.applyStreamEvent({
      type: "voice.download.progress",
      progress: {
        status: "downloading",
        percent: 42,
        downloadedBytes: 42_000_000,
        totalBytes: 100_000_000,
        message: "正在下载模型...",
      },
    });

    expect(useNexoStore.getState().voiceStatus?.download.status).toBe("downloading");
    expect(useNexoStore.getState().voiceStatus?.download.percent).toBe(42);
  });

  it("refreshes memories and pending conflicts on memory.changed stream events", async () => {
    const mockEntry = {
      id: "mem-1",
      teamId: "team-1",
      category: "architecture_decision" as const,
      title: "RLS 隔离方案",
      content: "使用 org_id",
      status: "active" as const,
      trustLevel: "human_verified" as const,
      pinned: true,
      locked: true,
      authorType: "human" as const,
      authorAgentId: null,
      activeRevisionId: "rev-1",
      version: 2,
      lastVerifiedAt: 100,
      hitCount: 1,
      lastRecalledAt: 100,
      createdAt: 1,
      updatedAt: 100,
    };
    const mockConflict = {
      id: "rev-2",
      teamId: "team-1",
      memoryId: "mem-1",
      revisionNo: null,
      proposalKind: "ai_update" as const,
      status: "pending" as const,
      baseVersion: 2,
      category: "architecture_decision" as const,
      title: "RLS 隔离方案",
      content: "改回 tenant_id",
      changeSummary: "误改",
      proposerType: "agent" as const,
      proposerAgentId: "agent-dev",
      sourceRunId: null,
      sourceTaskId: null,
      sourceMessageId: null,
      reviewNote: null,
      reviewedAt: null,
      createdAt: 200,
    };

    const listMock = vi.fn(async () => [mockEntry]);
    const listPendingMock = vi.fn(async () => [mockConflict]);
    (globalThis as unknown as { window: unknown }).window = {
      nexo: {
        memory: {
          list: listMock,
          listPendingRevisions: listPendingMock,
        },
      },
    };

    useNexoStore.setState({
      activeTeamId: "team-1",
      memories: [],
      pendingMemoryRevisions: [],
    });

    useNexoStore.getState().applyStreamEvent({
      type: "memory.changed",
      teamId: "team-1",
      unverifiedCount: 0,
      pendingConflictCount: 1,
      action: "conflict_created",
      memoryId: "mem-1",
      revisionId: "rev-2",
    });

    await vi.waitFor(() => {
      expect(useNexoStore.getState().memories).toHaveLength(1);
      expect(useNexoStore.getState().pendingMemoryRevisions).toHaveLength(1);
    });
    expect(listMock).toHaveBeenCalledWith("team-1");
    expect(listPendingMock).toHaveBeenCalledWith("team-1");
  });
});
