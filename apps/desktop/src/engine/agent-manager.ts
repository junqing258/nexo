import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { NexoMcpServer, type McpRunContext } from "@nexo/mcp-nexo";
import type { CcSwitchProviderReader } from "@nexo/provider-ccswitch";
import { ClaudeRuntimeAdapter } from "@nexo/runtime-claude";
import { CodexRuntimeAdapter } from "@nexo/runtime-codex";
import {
  buildAttachmentsPromptSection,
  DemoRuntimeAdapter,
  discoverSkills,
  discoverSlashCommands,
  expandSlashCommandPrompt,
  extractAttachmentDirectories,
  parseSlashCommandInvocation,
  resolveAgentSkills,
  RuntimeRegistry,
  type ParsedSlashCommand,
  type RuntimeExecutionInput,
} from "@nexo/runtime-core";
import {
  estimateModelContextWindow,
  formatCompactTokens,
  getAgentStatusLabel,
  getContextUsagePercent,
  TEAM_TEMPLATES,
  type Agent,
  type AgentContextUsage,
  type ApprovalRequest,
  type ApproveMemoryRevisionEdits,
  type CreateAgentInput,
  type CreateMemoryInput,
  type CreateTeamInput,
  type EngineStreamEvent,
  type MemoryCategory,
  type MemoryEntry,
  type MemoryHistoryDetail,
  type MemoryListOptions,
  type MemoryRevision,
  type MemoryStatus,
  type Message,
  type MessageAttachment,
  type MessageMemoryEvent,
  type MessageMetadata,
  type MessageRecalledMemory,
  type MessageToolStep,
  type NexoNotificationEvent,
  type RuntimeKind,
  type SkillDefinition,
  type SlashCommandDefinition,
  type Task,
  type Team,
  type TeamSnapshot,
  type UpdateAgentInput,
  type UpdateMemoryInput,
  type UpdateTeamInput,
  type WaitingReason,
} from "@nexo/shared";
import type { NexoDatabase, QueueEventRow } from "@nexo/storage-sqlite";
import type { GitWorktreeManager } from "@nexo/workspace-git";
import { parseMentionedAgents, resolveTargetsForHumanMessage } from "./router.js";

export interface SecretProvider {
  getApiKey(provider: "openai" | "anthropic"): string | undefined;
}

interface ActiveRunState {
  runId: string;
  agentId: string;
  teamId: string;
  taskId: string | null;
  abortController: AbortController;
  assignedTargets: Set<string>;
  allowAssignTask: boolean;
  remainingHops: number | null;
  blockedSelfReason: WaitingReason | null;
  blockedOnTaskId: string | null;
  emittedMessageViaTool: boolean;
  memoryEvents: MessageMemoryEvent[];
  recalledMemories: Map<string, MessageRecalledMemory>;
  memoryWritesCount: number;
}

export class AgentManager extends EventEmitter {
  readonly db: NexoDatabase;
  readonly git: GitWorktreeManager;
  readonly mcp: NexoMcpServer;
  private readonly secrets: SecretProvider;
  private readonly ccSwitch?: CcSwitchProviderReader;
  private readonly dataDir?: string;
  private readonly liveRegistry = new RuntimeRegistry();
  private readonly demoRegistry = new RuntimeRegistry();
  private readonly activeRuns = new Map<string, ActiveRunState>();
  private readonly activeRunPromises = new Map<string, Promise<void>>();
  private readonly runningPromises = new Set<Promise<void>>();
  private stopped = false;
  private runtimeMode: "live" | "demo";

  constructor(opts: {
    db: NexoDatabase;
    git: GitWorktreeManager;
    secrets: SecretProvider;
    ccSwitch?: CcSwitchProviderReader;
    dataDir?: string;
    runtimeMode?: "live" | "demo";
  }) {
    super();
    this.db = opts.db;
    this.git = opts.git;
    this.secrets = opts.secrets;
    this.ccSwitch = opts.ccSwitch;
    this.dataDir = opts.dataDir;
    this.runtimeMode = opts.runtimeMode ?? "demo";

    this.liveRegistry.register(new CodexRuntimeAdapter());
    this.liveRegistry.register(new ClaudeRuntimeAdapter());
    this.demoRegistry.register(new DemoRuntimeAdapter("codex"));
    this.demoRegistry.register(new DemoRuntimeAdapter("claude"));

    this.mcp = new NexoMcpServer({
      listAgents: (ctx) => this.handleMcpListAgents(ctx),
      getAgentStatus: (ctx, args) => this.handleMcpGetAgentStatus(ctx, args),
      sendMessage: (ctx, args) => this.handleMcpSendMessage(ctx, args),
      assignTask: (ctx, args) => this.handleMcpAssignTask(ctx, args),
      updateTaskStatus: (ctx, args) => this.handleMcpUpdateTaskStatus(ctx, args),
      escalateToCoordinator: (ctx, args) => this.handleMcpEscalate(ctx, args),
      readSharedMemory: (ctx, args) => this.handleMcpReadMemory(ctx, args),
      writeSharedMemory: (ctx, args) => this.handleMcpWriteMemory(ctx, args),
    });
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.db.recoverFromUncleanShutdown();
    await this.mcp.start();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const active of this.activeRuns.values()) {
      active.abortController.abort();
    }
    await Promise.allSettled(Array.from(this.runningPromises));
    this.activeRuns.clear();
    await this.mcp.stop();
  }

  getRuntimeMode(): "live" | "demo" {
    return this.runtimeMode;
  }

  setRuntimeMode(mode: "live" | "demo"): void {
    this.runtimeMode = mode;
  }

  listSkills(teamId?: string): SkillDefinition[] {
    const repoPath = teamId ? this.db.getTeam(teamId)?.repoPath : undefined;
    return discoverSkills({
      repoPath,
      dataDir: this.dataDir,
      includeBody: true,
    });
  }

  listSlashCommands(teamId?: string, opts?: { includeBody?: boolean }): SlashCommandDefinition[] {
    const repoPath = teamId ? this.db.getTeam(teamId)?.repoPath : undefined;
    return discoverSlashCommands({
      repoPath,
      dataDir: this.dataDir,
      includeBody: opts?.includeBody ?? false,
    });
  }

  private getAdapter(kind: RuntimeKind) {
    return this.runtimeMode === "live" ? this.liveRegistry.get(kind) : this.demoRegistry.get(kind);
  }

  private emitStream(event: EngineStreamEvent): void {
    this.emit("stream", event);
  }

  private emitNotify(event: NexoNotificationEvent): void {
    this.emit("notify", event);
  }

  // ==================== TEAM & AGENT CRUD ====================

  async createTeam(input: CreateTeamInput): Promise<TeamSnapshot> {
    const inspect = await this.git.inspectRepository(input.repoPath);
    const template = TEAM_TEMPLATES.find((t) => t.id === (input.templateId ?? "software-dev-team"));
    const team = this.db.createTeam({
      name: input.name,
      repoPath: input.repoPath,
      defaultBranch: input.defaultBranch ?? inspect.defaultBranch,
      coordinatorMode: input.coordinatorMode ?? template?.coordinatorMode ?? "role_lead",
    });

    if (template) {
      for (const preset of template.agents) {
        const agent = this.db.createAgent(team.id, {
          name: preset.name,
          role: preset.role,
          isCoordinator: preset.isCoordinator,
          avatarIcon: preset.avatarIcon,
          accentColor: preset.accentColor,
          systemPrompt: preset.systemPrompt,
          runtime: preset.runtime,
          accessMode: preset.accessMode,
          allowNativeSubagents: preset.allowNativeSubagents,
          skills: preset.skills,
        });
        const wt = await this.git.ensureAgentWorktree({
          repoPath: team.repoPath,
          defaultBranch: team.defaultBranch,
          teamId: team.id,
          agentId: agent.id,
          agentRole: agent.role,
          accessMode: agent.accessMode,
        });
        this.db.updateAgentWorktree(agent.id, wt.worktreePath, wt.branch);
      }
    }

    return this.getTeamSnapshot(team.id);
  }

  private emitTeamAgentsSynced(teamId: string, deletedAgentId?: string): void {
    const team = this.db.getTeam(teamId);
    if (!team) return;
    const agents = this.db.listAgents(teamId);
    this.emitStream({
      type: "team.agents.synced",
      teamId,
      team,
      agents,
      deletedAgentId,
    });
  }

  async createAgent(teamId: string, input: CreateAgentInput): Promise<Agent> {
    const team = this.db.getTeam(teamId);
    if (!team) throw new Error(`Team not found: ${teamId}`);
    const agent = this.db.createAgent(teamId, input);
    const wt = await this.git.ensureAgentWorktree({
      repoPath: team.repoPath,
      defaultBranch: team.defaultBranch,
      teamId: team.id,
      agentId: agent.id,
      agentRole: agent.role,
      accessMode: agent.accessMode,
    });
    const finalAgent = this.db.updateAgentWorktree(agent.id, wt.worktreePath, wt.branch);
    this.emitTeamAgentsSynced(teamId);
    return finalAgent;
  }

  updateTeam(teamId: string, patch: UpdateTeamInput): Team {
    const updated = this.db.updateTeam(teamId, patch);
    this.emitTeamAgentsSynced(teamId);
    return updated;
  }

  async updateAgent(agentId: string, patch: UpdateAgentInput): Promise<Agent> {
    const before = this.db.getAgent(agentId);
    if (!before) throw new Error(`Agent not found: ${agentId}`);

    let updated = this.db.updateAgent(agentId, patch);

    if (patch.accessMode && patch.accessMode !== before.accessMode) {
      const team = this.db.getTeam(updated.teamId);
      if (team) {
        if (
          updated.accessMode === "read_write" &&
          (!updated.worktreePath || updated.worktreePath === team.repoPath)
        ) {
          const wt = await this.git.ensureAgentWorktree({
            repoPath: team.repoPath,
            defaultBranch: team.defaultBranch,
            teamId: team.id,
            agentId: updated.id,
            agentRole: updated.role,
            accessMode: updated.accessMode,
          });
          updated = this.db.updateAgentWorktree(updated.id, wt.worktreePath, wt.branch);
        } else if (
          updated.accessMode === "read_only" &&
          updated.worktreePath &&
          updated.worktreePath !== team.repoPath
        ) {
          updated = this.db.updateAgentWorktree(updated.id, team.repoPath, team.defaultBranch);
        }
      }
    }

    this.emitTeamAgentsSynced(updated.teamId);
    return updated;
  }

  async deleteAgent(agentId: string): Promise<void> {
    const agent = this.db.getAgent(agentId);
    if (!agent) throw new Error(`Agent not found: ${agentId}`);
    const team = this.db.getTeam(agent.teamId);

    const runningPromise = this.activeRunPromises.get(agentId);
    if (this.activeRuns.has(agentId)) {
      await this.cancelAgent(agentId);
    }
    if (runningPromise) {
      await runningPromise.catch(() => undefined);
    }

    if (team && agent.worktreePath && agent.worktreePath !== team.repoPath) {
      await this.git.removeWorktree(team.repoPath, agent.worktreePath);
    }

    this.db.deleteAgent(agentId);
    this.emitTeamAgentsSynced(agent.teamId, agentId);
  }

  getTeamSnapshot(teamId: string): TeamSnapshot {
    const team = this.db.getTeam(teamId);
    if (!team) throw new Error(`Team not found: ${teamId}`);
    return {
      team,
      agents: this.db.listAgents(teamId),
      messages: this.db.listMessages(teamId),
      tasks: this.db.listTasks(teamId),
      pendingApprovals: this.db.listPendingApprovals(teamId),
      memories: this.db.listMemories(teamId),
      pendingMemoryRevisions: this.db.listPendingMemoryRevisions(teamId),
    };
  }

  // ==================== SHARED MEMORY GOVERNANCE ====================

  private emitMemoryChanged(
    teamId: string,
    action: Extract<EngineStreamEvent, { type: "memory.changed" }>["action"],
    extra?: { memoryId?: string; revisionId?: string }
  ): void {
    const counts = this.db.getMemoryCounts(teamId);
    this.emitStream({
      type: "memory.changed",
      teamId,
      unverifiedCount: counts.unverifiedCount,
      pendingConflictCount: counts.pendingConflictCount,
      action,
      ...extra,
    });
  }

  private resetIdleAffectedAgents(teamId: string, agentIds?: string[]): void {
    if (!agentIds || agentIds.length === 0) return;
    for (const agentId of agentIds) {
      const ag = this.db.getAgent(agentId);
      if (ag && ag.teamId === teamId && ag.status === "idle") {
        this.resetAgentSession(agentId);
      }
    }
  }

  listMemories(teamId: string, opts?: MemoryListOptions): MemoryEntry[] {
    return this.db.listMemories(teamId, opts);
  }

  listPendingMemoryRevisions(teamId: string): MemoryRevision[] {
    return this.db.listPendingMemoryRevisions(teamId);
  }

  getMemoryHistory(memoryId: string): MemoryHistoryDetail | null {
    return this.db.getMemoryHistory(memoryId);
  }

  createHumanMemory(teamId: string, input: CreateMemoryInput): MemoryEntry {
    const entry = this.db.createHumanMemory(teamId, input);
    this.emitMemoryChanged(teamId, "entry_created", { memoryId: entry.id });
    return entry;
  }

  updateHumanMemory(memoryId: string, input: UpdateMemoryInput): MemoryEntry {
    const entry = this.db.updateHumanMemory(memoryId, input);
    this.resetIdleAffectedAgents(entry.teamId, input.resetAffectedAgentIds);
    this.emitMemoryChanged(entry.teamId, "entry_updated", { memoryId: entry.id });
    return entry;
  }

  verifyMemory(memoryId: string, opts?: { lock?: boolean }): MemoryEntry {
    const entry = this.db.verifyMemory(memoryId, opts);
    this.emitMemoryChanged(entry.teamId, "entry_verified", { memoryId: entry.id });
    return entry;
  }

  setMemoryStatus(
    memoryId: string,
    status: MemoryStatus,
    opts?: { reason?: string; resetAffectedAgentIds?: string[] }
  ): MemoryEntry {
    const entry = this.db.setMemoryStatus(memoryId, status);
    this.resetIdleAffectedAgents(entry.teamId, opts?.resetAffectedAgentIds);
    this.emitMemoryChanged(entry.teamId, "entry_status_changed", { memoryId: entry.id });
    return entry;
  }

  setMemoryFlags(memoryId: string, flags: { pinned?: boolean; locked?: boolean }): MemoryEntry {
    const entry = this.db.setMemoryFlags(memoryId, flags);
    this.emitMemoryChanged(entry.teamId, "entry_updated", { memoryId: entry.id });
    return entry;
  }

  rollbackMemory(
    memoryId: string,
    targetRevisionId: string,
    opts?: { reason?: string; resetAffectedAgentIds?: string[] }
  ): MemoryEntry {
    const entry = this.db.rollbackMemory(memoryId, targetRevisionId, opts);
    this.resetIdleAffectedAgents(entry.teamId, opts?.resetAffectedAgentIds);
    this.emitMemoryChanged(entry.teamId, "entry_updated", { memoryId: entry.id });
    return entry;
  }

  approveMemoryRevision(
    revisionId: string,
    edits?: ApproveMemoryRevisionEdits
  ): { entry: MemoryEntry; revision: MemoryRevision } {
    const result = this.db.approveMemoryRevision(revisionId, edits);
    this.emitMemoryChanged(result.entry.teamId, "conflict_resolved", {
      memoryId: result.entry.id,
      revisionId: result.revision.id,
    });
    return result;
  }

  rejectMemoryRevision(revisionId: string, reviewNote?: string): MemoryRevision {
    const rev = this.db.rejectMemoryRevision(revisionId, reviewNote);
    this.emitMemoryChanged(rev.teamId, "conflict_resolved", {
      memoryId: rev.memoryId ?? undefined,
      revisionId: rev.id,
    });
    return rev;
  }

  deleteMemory(memoryId: string): void {
    const removed = this.db.deleteMemory(memoryId);
    if (removed) {
      this.emitMemoryChanged(removed.teamId, "entry_deleted", { memoryId: removed.id });
    }
  }

  // ==================== HUMAN INPUT & CONTROLS ====================

  async handleHumanMessage(
    teamId: string,
    content: string,
    opts?: { clientMsgId?: string; interruptAgentId?: string; attachments?: MessageAttachment[] }
  ): Promise<Message> {
    const team = this.db.getTeam(teamId);
    if (!team) throw new Error(`Team not found: ${teamId}`);
    const agents = this.db.listAgents(teamId);
    const attachments = opts?.attachments ?? [];
    const normalizedContent =
      content.trim() ||
      (attachments.length > 0 ? `已附带 ${attachments.length} 个文件，请查看并处理。` : "");

    const mentioned = parseMentionedAgents(normalizedContent, agents);
    const parsedSlash = parseSlashCommandInvocation(normalizedContent, agents);
    const allCommands = parsedSlash ? this.listSlashCommands(teamId, { includeBody: true }) : [];
    const matchedCommand = parsedSlash
      ? allCommands.find((c) => c.name.toLowerCase() === parsedSlash.normalizedName)
      : undefined;

    const msgMetadata: MessageMetadata = {
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(parsedSlash && matchedCommand
        ? {
            slashCommand: {
              name: matchedCommand.name,
              kind: matchedCommand.kind,
              ...(parsedSlash.cleanedArgs ? { args: parsedSlash.cleanedArgs } : {}),
            },
          }
        : {}),
    };

    const msg = this.db.appendMessage({
      teamId,
      clientMsgId: opts?.clientMsgId ?? null,
      senderType: "human",
      content: normalizedContent,
      mentions: mentioned.map((a) => a.id),
      metadata: Object.keys(msgMetadata).length > 0 ? msgMetadata : undefined,
    });
    this.emitStream({ type: "message.created", teamId, message: msg });

    let isQuickMode = false;
    if (parsedSlash) {
      if (!matchedCommand) {
        const sysMsg = this.db.appendMessage({
          teamId,
          senderType: "system",
          content: `未识别的命令 \`/${parsedSlash.commandName}\`。输入 \`/help\` 查看所有可用 Slash Command。`,
        });
        this.emitStream({ type: "message.created", teamId, message: sysMsg });
        return msg;
      }

      if (matchedCommand.kind === "builtin") {
        if (matchedCommand.name === "quick") {
          isQuickMode = true;
          if (!parsedSlash.cleanedArgs && attachments.length === 0) {
            const sysMsg = this.db.appendMessage({
              teamId,
              senderType: "system",
              content: "用法：`/quick [@角色名] <任务说明>`（轻量直达模式：指定 @角色 时禁止继续派单，未指定时最多允许协调者转派 1 跳）。",
            });
            this.emitStream({ type: "message.created", teamId, message: sysMsg });
            return msg;
          }
        } else {
          const feedback = await this.executeBuiltinSlashCommand(
            team,
            agents,
            mentioned,
            parsedSlash,
            allCommands
          );
          const sysMsg = this.db.appendMessage({
            teamId,
            senderType: "system",
            content: feedback,
          });
          this.emitStream({ type: "message.created", teamId, message: sysMsg });
          return msg;
        }
      }
    }

    if (opts?.interruptAgentId) {
      await this.cancelAgent(opts.interruptAgentId);
    }

    const routing = resolveTargetsForHumanMessage(team, normalizedContent, agents);
    if (routing.targetAgentIds.length === 0) {
      if (routing.systemHint) {
        const sysMsg = this.db.appendMessage({
          teamId,
          senderType: "system",
          content: routing.systemHint,
        });
        this.emitStream({ type: "message.created", teamId, message: sysMsg });
      }
      return msg;
    }

    const expandedCommand =
      parsedSlash && matchedCommand && matchedCommand.kind !== "builtin"
        ? expandSlashCommandPrompt(matchedCommand, parsedSlash.cleanedArgs)
        : null;
    const effectivePrompt = isQuickMode
      ? parsedSlash?.cleanedArgs || normalizedContent
      : expandedCommand
        ? expandedCommand.prompt
        : normalizedContent;

    const attachmentNames = attachments.map((a) => a.name).join(", ");
    const taskTitle =
      parsedSlash && matchedCommand
        ? `/${matchedCommand.name}${parsedSlash.cleanedArgs ? ` ${parsedSlash.cleanedArgs}` : ""}`.slice(0, 64)
        : content.trim().slice(0, 64) ||
          (attachments.length > 0 ? `附件处理：${attachmentNames}`.slice(0, 64) : "用户指令");

    const rootRequestId = msg.id;
    const quickRemainingHops = isQuickMode ? (routing.mode === "direct" ? 0 : 1) : null;
    const initialAllowAssignTask = quickRemainingHops === null || quickRemainingHops > 0;

    for (const targetAgentId of routing.targetAgentIds) {
      const task = this.db.createTask({
        teamId,
        rootRequestId,
        creatorType: "human",
        assigneeAgentId: targetAgentId,
        title: taskTitle,
        description: effectivePrompt,
        hopCount: 0,
      });
      this.emitStream({ type: "task.updated", teamId, task });

      this.db.enqueueAgentEvent({
        teamId,
        agentId: targetAgentId,
        eventType: "human_message",
        priority: opts?.interruptAgentId === targetAgentId ? 100 : 20,
        payload: {
          messageId: msg.id,
          taskId: task.id,
          rootRequestId,
          promptOverride: effectivePrompt,
          routingMode: routing.mode,
          allowAssignTask: initialAllowAssignTask,
          ...(quickRemainingHops !== null ? { remainingHops: quickRemainingHops } : {}),
          ...(isQuickMode ? { quickMode: true } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(expandedCommand && expandedCommand.extraDirectories.length > 0
            ? { extraDirectories: expandedCommand.extraDirectories }
            : {}),
          ...(expandedCommand?.invokedSkillId
            ? { invokedSkillId: expandedCommand.invokedSkillId }
            : {}),
        },
      });
      this.kickAgentQueue(targetAgentId);
    }

    return msg;
  }

  private resolveBuiltinControlTargets(
    team: Team,
    agents: Agent[],
    mentioned: Agent[],
    parsed: ParsedSlashCommand,
    fallback: "coordinator" | "paused" | "running"
  ): { targets: Agent[]; error?: string } {
    if (parsed.isAllFlag) {
      return { targets: agents };
    }
    if (mentioned.length > 0) {
      return { targets: mentioned };
    }
    if (fallback === "paused") {
      const paused = agents.filter((a) => a.status === "paused");
      return paused.length > 0
        ? { targets: paused }
        : { targets: [], error: "当前没有处于暂停状态的 Agent。" };
    }
    if (fallback === "running") {
      const running = agents.filter((a) => this.activeRuns.has(a.id) || a.status === "running");
      return running.length > 0
        ? { targets: running }
        : { targets: [], error: "当前没有正在执行的 Agent。" };
    }
    const coordinator =
      agents.find((a) => a.id === team.coordinatorAgentId) ?? agents.find((a) => a.isCoordinator);
    if (coordinator) {
      return { targets: [coordinator] };
    }
    return {
      targets: [],
      error: `请指定目标 Agent（例如 \`/${parsed.commandName} @角色名\`）或使用 \`/${parsed.commandName} --all\`。`,
    };
  }

  private async executeBuiltinSlashCommand(
    team: Team,
    agents: Agent[],
    mentioned: Agent[],
    parsed: ParsedSlashCommand,
    allCommands: SlashCommandDefinition[]
  ): Promise<string> {
    switch (parsed.normalizedName) {
      case "help": {
        const builtins = allCommands.filter((c) => c.kind === "builtin");
        const customs = allCommands.filter((c) => c.kind === "command");
        const skills = allCommands.filter((c) => c.kind === "skill");

        const lines: string[] = [
          "### 可用 Slash Commands",
          "支持 `/命令 @Agent 参数` 与 `@Agent /命令 参数` 两种写法（控制类命令在本地执行，不消耗模型 Token）。",
          "",
          "**内置控制命令**",
          ...builtins.map(
            (c) => `- \`/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ""}\` — ${c.description}`
          ),
        ];

        if (customs.length > 0) {
          lines.push(
            "",
            "**自定义 Prompt 命令**",
            ...customs.map(
              (c) =>
                `- \`/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ""}\` (${c.source}) — ${c.description}`
            )
          );
        }

        if (skills.length > 0) {
          lines.push(
            "",
            "**Skills 快捷命令**",
            ...skills.map((c) => `- \`/${c.name}\` (${c.source}) — ${c.description}`)
          );
        }

        return lines.join("\n");
      }

      case "status": {
        const modeLabel =
          team.coordinatorMode === "dedicated_chief"
            ? "Chief 统筹"
            : team.coordinatorMode === "role_lead"
              ? "Lead 协调"
              : "纯手动 @ 路由";
        let hasHighContextAgent = false;
        const lines: string[] = [
          `### 团队状态 · ${team.name}`,
          `- 运行模式：\`${this.runtimeMode}\` · 路由模式：${modeLabel}`,
          "",
          "| 成员 | 运行时 | 状态 | 排队 | 上下文容量 | 会话 |",
          "| --- | --- | --- | --- | --- | --- |",
          ...agents.map((a) => {
            const roleTag = a.isCoordinator ? " (协调者)" : "";
            const runtimeLabel = a.runtime === "claude" ? "Claude Code" : "Codex";
            const queueDepth = this.db.getQueueDepth(a.id);
            const sessionText = a.sessionId ? `\`${a.sessionId.slice(0, 8)}...\`` : "新会话";
            const pct = getContextUsagePercent(a.contextUsage);
            if (pct !== null && pct >= 80) hasHighContextAgent = true;
            const contextText =
              a.contextUsage && pct !== null
                ? `${pct >= 80 ? "⚠️ " : ""}${formatCompactTokens(a.contextUsage.usedTokens)} / ${formatCompactTokens(a.contextUsage.windowTokens)} (${pct}%)`
                : "-";
            return `| ${a.name}${roleTag} | ${runtimeLabel} | ${getAgentStatusLabel(a)} | ${queueDepth} | ${contextText} | ${sessionText} |`;
          }),
        ];
        if (hasHighContextAgent) {
          lines.push("", "> 提示：部分 Agent 上下文占用已达 80% 以上，可使用 `/reset @角色名` 重置会话上下文。");
        }
        return lines.join("\n");
      }

      case "reset": {
        const resolved = this.resolveBuiltinControlTargets(team, agents, mentioned, parsed, "coordinator");
        if (resolved.error) return resolved.error;
        for (const target of resolved.targets) {
          this.resetAgentSession(target.id);
        }
        return `已重置以下 Agent 的会话上下文：${resolved.targets.map((a) => `**${a.name}**`).join("、")}。下次唤醒将开启全新会话。`;
      }

      case "pause": {
        const resolved = this.resolveBuiltinControlTargets(team, agents, mentioned, parsed, "coordinator");
        if (resolved.error) return resolved.error;
        for (const target of resolved.targets) {
          await this.pauseAgent(target.id);
        }
        return `已暂停以下 Agent：${resolved.targets.map((a) => `**${a.name}**`).join("、")}。使用 \`/resume\` 可恢复执行。`;
      }

      case "resume": {
        const resolved = this.resolveBuiltinControlTargets(team, agents, mentioned, parsed, "paused");
        if (resolved.error) return resolved.error;
        for (const target of resolved.targets) {
          await this.resumeAgent(target.id);
        }
        return `已恢复以下 Agent：${resolved.targets.map((a) => `**${a.name}**`).join("、")}。`;
      }

      case "cancel": {
        const resolved = this.resolveBuiltinControlTargets(team, agents, mentioned, parsed, "running");
        if (resolved.error) return resolved.error;
        for (const target of resolved.targets) {
          await this.cancelAgent(target.id);
        }
        return `已发送中止信号给：${resolved.targets.map((a) => `**${a.name}**`).join("、")}。`;
      }

      case "cost": {
        const summary = this.db.getTeamMetricsSummary(team.id);
        const spentToday = this.db.getTeamDailySpentUsd(team.id);
        const budgetText =
          team.budgetPolicy.dailyUsdLimit > 0
            ? `$${spentToday.toFixed(4)} / $${team.budgetPolicy.dailyUsdLimit.toFixed(2)}`
            : `$${spentToday.toFixed(4)}（无上限）`;

        const lines: string[] = [
          `### 团队用量与费用 · ${team.name}`,
          `- 累计调用：**${summary.totalRuns}** 次 · Input：**${summary.totalInputTokens.toLocaleString()}** · Output：**${summary.totalOutputTokens.toLocaleString()}**`,
          `- 累计费用：**$${summary.totalCostUsd.toFixed(4)}** · 今日消耗：${budgetText}`,
        ];
        if (summary.byAgent.length > 0) {
          lines.push(
            "",
            "| 成员 | 调用次数 | Input Tokens | Output Tokens | 费用 (USD) |",
            "| --- | --- | --- | --- | --- |",
            ...summary.byAgent.map(
              (row) =>
                `| ${row.agentName} | ${row.runs} | ${row.inputTokens.toLocaleString()} | ${row.outputTokens.toLocaleString()} | $${row.costUsd.toFixed(4)} |`
            )
          );
        }
        return lines.join("\n");
      }

      case "memory": {
        const rawArgs = parsed.cleanedArgs.trim();

        // /memory unverified
        if (rawArgs === "unverified" || rawArgs === "待复核") {
          const entries = this.db.listMemories(team.id, { status: "active", trustLevel: "ai_unverified" }).slice(0, 12);
          if (entries.length === 0) {
            return "当前没有待复核的 AI 生成记忆，所有生效记忆均已核验。";
          }
          return [
            `### 待复核 AI 共享记忆（${entries.length} 条）`,
            ...entries.map(
              (m) => `- **[${m.category} · v${m.version}] ${m.title}**：${m.content.slice(0, 160)}`
            ),
            "",
            "> 可在右侧抽屉「记忆」页逐条标记准确、编辑纠正或停用。",
          ].join("\n");
        }

        // /memory add <category> <title> :: <content>
        if (rawArgs.toLowerCase().startsWith("add ")) {
          const body = rawArgs.slice(4).trim();
          const sepIdx = body.indexOf("::");
          if (sepIdx < 0) {
            return "格式提示：`/memory add <分类> <标题> :: <内容>`（分类可选：`architecture_decision` / `api_contract` / `bug_postmortem` / `coding_standard` / `general`，省略则默认 `general`）。";
          }
          const left = body.slice(0, sepIdx).trim();
          const content = body.slice(sepIdx + 2).trim();
          const validCategories = new Set<MemoryCategory>([
            "architecture_decision",
            "api_contract",
            "bug_postmortem",
            "coding_standard",
            "general",
          ]);
          const firstSpace = left.indexOf(" ");
          let category: MemoryCategory = "general";
          let title = left;
          if (firstSpace > 0) {
            const maybeCat = left.slice(0, firstSpace).trim() as MemoryCategory;
            if (validCategories.has(maybeCat)) {
              category = maybeCat;
              title = left.slice(firstSpace + 1).trim();
            }
          }
          if (!title || !content) {
            return "标题和内容均不能为空，格式：`/memory add <分类> <标题> :: <内容>`。";
          }
          const created = this.createHumanMemory(team.id, {
            category,
            title,
            content,
            locked: true,
            reason: "通过 /memory add 写入",
          });
          return `已创建人类权威记忆 **[${created.category} · v${created.version} · 已锁定] ${created.title}**，所有 Agent 唤醒时将自动遵循。`;
        }

        const query = rawArgs;
        const entries = query
          ? this.db.searchMemories(team.id, query, { topK: 8 })
          : this.db.listMemories(team.id, { status: "active" }).slice(0, 8);
        if (entries.length === 0) {
          return query
            ? `未在团队生效共享记忆中找到与 \`${query}\` 匹配的条目。`
            : "当前团队暂无生效的共享记忆条目。";
        }
        const trustLabel = (m: MemoryEntry) =>
          m.trustLevel === "human_authored"
            ? "人类编写"
            : m.trustLevel === "human_verified"
              ? "已核验"
              : "AI待复核";
        const lines: string[] = [
          query
            ? `### 共享记忆检索 · "${query}"（${entries.length} 条生效）`
            : `### 团队生效共享记忆（最近 ${entries.length} 条）`,
          ...entries.map(
            (m) =>
              `- **[${m.category} · v${m.version} · ${trustLabel(m)}${m.locked ? " · 已锁定" : ""}${m.pinned ? " · 置顶" : ""}] ${m.title}**：${m.content.slice(0, 160)}`
          ),
        ];
        return lines.join("\n");
      }

      default:
        return `暂不支持内置命令 \`/${parsed.commandName}\`。`;
    }
  }

  async pauseAgent(agentId: string): Promise<Agent> {
    await this.cancelAgent(agentId);
    return this.transitionAgentState(agentId, "paused", null, null);
  }

  async resumeAgent(agentId: string): Promise<Agent> {
    const updated = this.transitionAgentState(agentId, "idle", null, null);
    this.kickAgentQueue(agentId);
    return updated;
  }

  async cancelAgent(agentId: string): Promise<void> {
    const active = this.activeRuns.get(agentId);
    if (!active) return;
    active.abortController.abort();
    const agent = this.db.getAgent(agentId);
    if (agent) {
      await this.getAdapter(agent.runtime).cancel(active.runId);
    }
  }

  resetAgentSession(agentId: string): Agent {
    const updated = this.db.updateAgentSession(agentId, null);
    this.emitStream({
      type: "agent.context.updated",
      teamId: updated.teamId,
      agentId: updated.id,
      contextUsage: null,
    });
    this.emitTeamAgentsSynced(updated.teamId);
    return updated;
  }

  async decideApproval(approvalId: string, approved: boolean, note?: string): Promise<ApprovalRequest> {
    const existing = this.db.getApproval(approvalId);
    if (!existing) throw new Error(`Approval not found: ${approvalId}`);
    const resolved = this.db.resolveApproval(approvalId, approved, note);
    this.emitStream({ type: "approval.resolved", teamId: resolved.teamId, approval: resolved });

    const agent = this.db.getAgent(resolved.agentId);
    if (agent) {
      await this.getAdapter(agent.runtime).respondApproval(resolved.runId, approvalId, approved, note);
      if (agent.status === "waiting" && agent.waitingReason === "waiting_for_approval") {
        this.transitionAgentState(agent.id, "running", null, null);
      }
    }
    return resolved;
  }

  // ==================== QUEUE SCHEDULER & EXECUTION ====================

  private kickAgentQueue(agentId: string): void {
    if (this.stopped) return;
    if (this.activeRuns.has(agentId)) {
      const agent = this.db.getAgent(agentId);
      if (agent) {
        this.emitStream({
          type: "agent.status.updated",
          teamId: agent.teamId,
          agentId: agent.id,
          status: agent.status,
          waitingReason: agent.waitingReason,
          queueDepth: this.db.getQueueDepth(agent.id),
          activeTaskId: this.activeRuns.get(agentId)?.taskId ?? null,
        });
      }
      return;
    }

    const agent = this.db.getAgent(agentId);
    if (!agent || agent.status === "paused") return;

    const nextEvent = this.db.claimNextQueueEvent(agentId);
    if (!nextEvent) return;

    const runPromise = this.runQueueEvent(agent, nextEvent).finally(() => {
      if (this.activeRunPromises.get(agentId) === runPromise) {
        this.activeRunPromises.delete(agentId);
      }
      this.runningPromises.delete(runPromise);
    });
    this.activeRunPromises.set(agentId, runPromise);
    this.runningPromises.add(runPromise);
  }

  private async runQueueEvent(agent: Agent, event: QueueEventRow): Promise<void> {
    const team = this.db.getTeam(agent.teamId);
    if (!team) {
      this.db.completeQueueEvent(event.id, "failed", "Team not found");
      return;
    }

    const taskId = typeof event.payload.taskId === "string" ? event.payload.taskId : null;
    const remainingHops =
      typeof event.payload.remainingHops === "number" && Number.isFinite(event.payload.remainingHops)
        ? Math.max(0, Math.floor(event.payload.remainingHops))
        : null;
    const allowAssignTask =
      event.payload.allowAssignTask !== false && (remainingHops === null || remainingHops > 0);
    const runId = crypto.randomUUID();
    const abortController = new AbortController();

    const activeState: ActiveRunState = {
      runId,
      agentId: agent.id,
      teamId: team.id,
      taskId,
      abortController,
      assignedTargets: new Set<string>(),
      allowAssignTask,
      remainingHops,
      blockedSelfReason: null,
      blockedOnTaskId: null,
      emittedMessageViaTool: false,
      memoryEvents: [],
      recalledMemories: new Map<string, MessageRecalledMemory>(),
      memoryWritesCount: 0,
    };
    this.activeRuns.set(agent.id, activeState);

    const timeoutMs = (agent.budgetConfig.timeoutSeconds || 600) * 1000;
    const timeoutHandle = setTimeout(() => {
      abortController.abort();
      this.emitStream({
        type: "guardrail.triggered",
        teamId: team.id,
        guardrailType: "timeout",
        detail: `${agent.name} 单轮执行超过 ${agent.budgetConfig.timeoutSeconds}s，已自动终止。`,
      });
    }, timeoutMs);

    this.db.createExecutionRun({
      id: runId,
      teamId: team.id,
      agentId: agent.id,
      taskId,
      runtime: agent.runtime,
      runtimeSessionId: agent.sessionId,
    });

    if (taskId) {
      const updatedTask = this.db.updateTask(taskId, { status: "in_progress" });
      this.emitStream({ type: "task.updated", teamId: team.id, task: updatedTask });
    }

    this.transitionAgentState(agent.id, "running", null, null, taskId);

    const task = taskId ? this.db.getTask(taskId) : null;
    if (task?.sourceBranch && agent.worktreePath && agent.accessMode === "read_write") {
      await this.git.syncBranchForReview(agent.worktreePath, task.sourceBranch);
    }

    const { prompt, latestSeq, recalledMemories } = this.buildIncrementalContext(team, agent, task, event, {
      allowAssignTask,
      remainingHops,
    });
    if (recalledMemories.length > 0) {
      this.db.recordMemoryRecalls({
        teamId: team.id,
        agentId: agent.id,
        runId,
        channel: "context_builder",
        entries: recalledMemories,
      });
      for (const mem of recalledMemories) {
        activeState.recalledMemories.set(mem.id, {
          memoryId: mem.id,
          title: mem.title,
          category: mem.category,
          version: mem.version,
          trustLevel: mem.trustLevel,
        });
      }
    }
    if (latestSeq > agent.lastReadSeq) {
      this.db.updateAgentLastReadSeq(agent.id, latestSeq);
    }

    const token = this.mcp.signRunToken({
      teamId: team.id,
      agentId: agent.id,
      runId,
      taskId,
      allowAssignTask,
      remainingHops,
    });

    const resolvedProvider = this.ccSwitch?.resolveCredentials(agent.runtime, agent.providerId) ?? null;
    const manualApiKey = this.secrets.getApiKey(agent.runtime === "codex" ? "openai" : "anthropic");

    // Never pass demo session IDs (demo-claude-* / demo-codex-*) to live SDKs, or vice versa
    let effectiveSessionId = agent.sessionId;
    if (effectiveSessionId) {
      const isDemoSession = effectiveSessionId.startsWith("demo-");
      if (this.runtimeMode === "live" && isDemoSession) {
        effectiveSessionId = null;
        this.db.updateAgentSession(agent.id, null);
      } else if (this.runtimeMode === "demo" && !isDemoSession) {
        effectiveSessionId = null;
      }
    }

    const discoveredSkills = discoverSkills({
      repoPath: team.repoPath,
      dataDir: this.dataDir,
    });
    const invokedSkillId =
      typeof event.payload.invokedSkillId === "string" ? event.payload.invokedSkillId : null;
    const effectiveAllowedSkills = invokedSkillId
      ? Array.from(new Set([...agent.skills, invokedSkillId]))
      : agent.skills;
    const { matchedSkills, skillDirectories } = resolveAgentSkills(
      effectiveAllowedSkills,
      discoveredSkills
    );
    const eventAttachments = Array.isArray(event.payload.attachments)
      ? (event.payload.attachments as MessageAttachment[])
      : [];
    const attachmentDirectories = extractAttachmentDirectories(eventAttachments);
    const extraDirectories = Array.isArray(event.payload.extraDirectories)
      ? (event.payload.extraDirectories as string[]).filter((d) => typeof d === "string" && d.length > 0)
      : [];
    const additionalDirectories = Array.from(
      new Set([...skillDirectories, ...attachmentDirectories, ...extraDirectories])
    );

    const execInput: RuntimeExecutionInput = {
      runId,
      teamId: team.id,
      agentId: agent.id,
      agentName: agent.name,
      agentRole: agent.role,
      sessionId: effectiveSessionId,
      systemPrompt: agent.systemPrompt,
      prompt,
      model: agent.model ?? resolvedProvider?.model ?? null,
      cwd: agent.worktreePath ?? team.repoPath,
      accessMode: agent.accessMode,
      allowNativeSubagents: agent.allowNativeSubagents,
      mcpServerUrl: this.mcp.getUrl(),
      mcpAuthToken: token,
      apiKey: resolvedProvider?.apiKey ?? manualApiKey,
      baseUrl: resolvedProvider?.baseUrl,
      envOverrides: resolvedProvider?.env,
      codexConfig: resolvedProvider?.codexConfig,
      allowedSkills: effectiveAllowedSkills,
      resolvedSkills: matchedSkills,
      attachments: eventAttachments,
      additionalDirectories,
      timeoutSeconds: agent.budgetConfig.timeoutSeconds,
      abortSignal: abortController.signal,
    };

    const adapter = this.getAdapter(agent.runtime);
    const toolSteps: MessageToolStep[] = [];
    let thinkingBuf = "";
    let finalText = "";
    let resolvedSessionId = agent.sessionId;
    let inputTokens = 0;
    let outputTokens = 0;
    let contextUsedTokens: number | null = null;
    let contextWindowTokens: number | null = null;
    let costUsd = 0;
    let runStatus: "completed" | "failed" | "cancelled" | "timeout" = "completed";
    let errorSummary: string | null = null;

    try {
      for await (const ev of adapter.execute(execInput)) {
        if (ev.type === "session_ready") {
          resolvedSessionId = ev.sessionId;
          this.db.updateAgentSession(agent.id, ev.sessionId);
        } else if (ev.type === "thinking_delta") {
          thinkingBuf += ev.text;
          this.emitStream({
            type: "run.stream.delta",
            teamId: team.id,
            runId,
            agentId: agent.id,
            kind: "thinking",
            text: ev.text,
          });
        } else if (ev.type === "text_delta") {
          finalText += ev.text;
          this.emitStream({
            type: "run.stream.delta",
            teamId: team.id,
            runId,
            agentId: agent.id,
            kind: "text",
            text: ev.text,
          });
        } else if (ev.type === "tool_call_start") {
          toolSteps.push({
            callId: ev.callId,
            toolName: ev.toolName,
            argsSummary: ev.argsSummary,
          });
          this.emitStream({
            type: "run.stream.delta",
            teamId: team.id,
            runId,
            agentId: agent.id,
            kind: "tool_start",
            callId: ev.callId,
            toolName: ev.toolName,
            argsSummary: ev.argsSummary,
          });
        } else if (ev.type === "tool_call_end") {
          const step = toolSteps.find((s) => s.callId === ev.callId);
          if (step) {
            step.ok = ev.ok;
            step.outputSummary = ev.outputSummary;
          }
          this.emitStream({
            type: "run.stream.delta",
            teamId: team.id,
            runId,
            agentId: agent.id,
            kind: "tool_end",
            callId: ev.callId,
            toolName: ev.toolName,
            ok: ev.ok,
            outputSummary: ev.outputSummary,
          });
        } else if (ev.type === "approval_required") {
          const approval = this.db.createApproval({
            id: ev.approvalId,
            teamId: team.id,
            agentId: agent.id,
            taskId,
            runId,
            actionType: ev.actionType,
            title: ev.title,
            payload: ev.payload,
          });
          this.transitionAgentState(agent.id, "waiting", "waiting_for_approval", taskId);
          this.emitStream({ type: "approval.requested", teamId: team.id, approval });
          this.emitNotify({
            eventType: "approval_required",
            severity: "high",
            teamId: team.id,
            teamName: team.name,
            agentId: agent.id,
            agentName: agent.name,
            title: `[${team.name}] ${agent.name} 请求高危操作审批`,
            body: approval.title,
            approvalId: approval.id,
            timestamp: new Date().toISOString(),
          });
        } else if (ev.type === "usage_report") {
          if (ev.inputTokens > 0) inputTokens = ev.inputTokens;
          if (ev.outputTokens > 0) outputTokens = ev.outputTokens;
          costUsd = ev.costUsd ?? costUsd;
          if (typeof ev.contextUsedTokens === "number" && ev.contextUsedTokens > 0) {
            contextUsedTokens = ev.contextUsedTokens;
            contextWindowTokens =
              typeof ev.contextWindowTokens === "number" && ev.contextWindowTokens > 0
                ? ev.contextWindowTokens
                : estimateModelContextWindow(agent.runtime, execInput.model);
            const contextUsage: AgentContextUsage = {
              usedTokens: contextUsedTokens,
              windowTokens: contextWindowTokens,
              updatedAt: Date.now(),
            };
            this.db.updateAgentContextUsage(agent.id, contextUsage);
            this.emitStream({
              type: "agent.context.updated",
              teamId: team.id,
              agentId: agent.id,
              contextUsage,
            });
          }
        } else if (ev.type === "completed") {
          finalText = ev.finalText || finalText;
          if (ev.sessionId) {
            resolvedSessionId = ev.sessionId;
            this.db.updateAgentSession(agent.id, ev.sessionId);
          }
        } else if (ev.type === "failed") {
          runStatus = ev.code === "CANCELLED" ? "cancelled" : "failed";
          errorSummary = ev.message;
        }
      }
    } catch (err) {
      runStatus = abortController.signal.aborted ? "cancelled" : "failed";
      errorSummary = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timeoutHandle);
      this.activeRuns.delete(agent.id);
    }

    if (!this.db.getAgent(agent.id)) {
      return;
    }

    this.db.finishExecutionRun(runId, {
      status: runStatus,
      runtimeSessionId: resolvedSessionId,
      inputTokens,
      outputTokens,
      contextUsedTokens,
      contextWindowTokens,
      costUsd,
      errorSummary,
    });

    if (runStatus === "completed") {
      this.db.completeQueueEvent(event.id, "done");

      let createdMessage: Message | null = null;
      if (finalText.trim().length > 0 && !activeState.emittedMessageViaTool) {
        const allAgents = this.db.listAgents(team.id);
        const mentioned = parseMentionedAgents(finalText, allAgents).filter((a) => a.id !== agent.id);
        createdMessage = this.db.appendMessage({
          teamId: team.id,
          senderType: "agent",
          senderAgentId: agent.id,
          content: finalText.trim(),
          mentions: mentioned.map((a) => a.id),
          taskId,
          metadata: {
            thinking: thinkingBuf || undefined,
            toolSteps: toolSteps.length > 0 ? toolSteps : undefined,
            branch: agent.worktreeBranch ?? undefined,
            memoryEvents: activeState.memoryEvents.length > 0 ? activeState.memoryEvents : undefined,
            recalledMemories:
              activeState.recalledMemories.size > 0
                ? Array.from(activeState.recalledMemories.values())
                : undefined,
          },
        });
        this.emitStream({ type: "message.created", teamId: team.id, message: createdMessage });
      }

      // Check budget policy after completion
      const spentToday = this.db.getTeamDailySpentUsd(team.id);
      if (team.budgetPolicy.dailyUsdLimit > 0) {
        const ratio = spentToday / team.budgetPolicy.dailyUsdLimit;
        if (ratio >= 1) {
          this.emitStream({
            type: "guardrail.triggered",
            teamId: team.id,
            guardrailType: "budget_cap",
            detail: `团队今日费用已达 $${spentToday.toFixed(2)}，触发预算上限 $${team.budgetPolicy.dailyUsdLimit}。`,
          });
          this.emitNotify({
            eventType: "guardrail_triggered",
            severity: "high",
            teamId: team.id,
            teamName: team.name,
            agentId: agent.id,
            agentName: agent.name,
            title: `[${team.name}] 已触发日预算上限`,
            body: `今日累计消耗 $${spentToday.toFixed(2)}，相关 Agent 已暂停等待确认。`,
            timestamp: new Date().toISOString(),
          });
          this.transitionAgentState(agent.id, "paused", null, null);
          return;
        } else if (ratio >= 0.8) {
          this.emitStream({
            type: "guardrail.triggered",
            teamId: team.id,
            guardrailType: "budget_warn",
            detail: `团队今日费用已使用 ${(ratio * 100).toFixed(0)}%（$${spentToday.toFixed(2)} / $${team.budgetPolicy.dailyUsdLimit}）。`,
          });
        }
      }

      if (activeState.blockedSelfReason) {
        this.transitionAgentState(
          agent.id,
          "waiting",
          activeState.blockedSelfReason,
          activeState.blockedOnTaskId
        );
      } else {
        if (task && task.status === "in_progress") {
          const completedTask = this.db.updateTask(task.id, {
            status: "completed",
            resultSummary: finalText.slice(0, 300),
          });
          this.emitStream({ type: "task.updated", teamId: team.id, task: completedTask });
        }
        this.transitionAgentState(agent.id, "idle", null, null);

        // If no downstream handoff happened, notify human that work reached a resting completion state
        if (activeState.assignedTargets.size === 0 && createdMessage) {
          this.emitNotify({
            eventType: "task_completed",
            severity: "normal",
            teamId: team.id,
            teamName: team.name,
            agentId: agent.id,
            agentName: agent.name,
            title: `[${team.name}] ${agent.name} 已完成任务`,
            body: finalText.slice(0, 120),
            targetMessageId: createdMessage.id,
            timestamp: new Date().toISOString(),
          });
        }
      }
    } else if (runStatus === "cancelled") {
      this.db.completeQueueEvent(event.id, "cancelled", errorSummary ?? "Cancelled");
      const current = this.db.getAgent(agent.id);
      if (current && current.status !== "paused") {
        this.transitionAgentState(agent.id, "idle", null, null);
      }
    } else {
      this.db.completeQueueEvent(event.id, "failed", errorSummary ?? "Unknown error");
      this.transitionAgentState(agent.id, "error", null, null);
      const errMsg = this.db.appendMessage({
        teamId: team.id,
        senderType: "system",
        content: `${agent.name} 执行异常：${errorSummary ?? "未知错误"}`,
        taskId,
      });
      this.emitStream({ type: "message.created", teamId: team.id, message: errMsg });
      this.emitNotify({
        eventType: "agent_error",
        severity: "normal",
        teamId: team.id,
        teamName: team.name,
        agentId: agent.id,
        agentName: agent.name,
        title: `[${team.name}] ${agent.name} 执行异常`,
        body: (errorSummary ?? "执行失败").slice(0, 120),
        targetMessageId: errMsg.id,
        timestamp: new Date().toISOString(),
      });
    }

    // Continue processing queued work if agent is idle and manager is still running
    if (!this.stopped) {
      const refreshed = this.db.getAgent(agent.id);
      if (refreshed && refreshed.status === "idle") {
        this.kickAgentQueue(agent.id);
      }
    }
  }

  private transitionAgentState(
    agentId: string,
    status: Agent["status"],
    waitingReason: WaitingReason | null,
    waitingTaskId: string | null,
    activeTaskId: string | null = null
  ): Agent {
    const updated = this.db.updateAgentState(agentId, status, waitingReason, waitingTaskId);
    this.emitStream({
      type: "agent.status.updated",
      teamId: updated.teamId,
      agentId: updated.id,
      status: updated.status,
      waitingReason: updated.waitingReason,
      queueDepth: this.db.getQueueDepth(updated.id),
      activeTaskId,
    });
    return updated;
  }

  // ==================== CONTEXT BUILDER ====================

  private buildIncrementalContext(
    team: Team,
    agent: Agent,
    task: Task | null,
    event: QueueEventRow,
    control: { allowAssignTask: boolean; remainingHops: number | null }
  ): { prompt: string; latestSeq: number; recalledMemories: MemoryEntry[] } {
    const newMessages = this.db.listMessages(team.id, { afterSeq: agent.lastReadSeq, limit: 40 });
    const latestSeq = newMessages.length > 0 ? newMessages[newMessages.length - 1]!.seq : agent.lastReadSeq;
    const agentsById = new Map(this.db.listAgents(team.id).map((a) => [a.id, a]));

    const lines: string[] = [];
    if (newMessages.length > 0) {
      lines.push("## 增量群聊记录");
      for (const m of newMessages.slice(-20)) {
        const sender =
          m.senderType === "human"
            ? "人类"
            : m.senderType === "system"
              ? "系统"
              : (() => {
                  const a = m.senderAgentId ? agentsById.get(m.senderAgentId) : undefined;
                  return a ? `${a.name} (${a.runtime === "claude" ? "Claude Code" : "Codex"})` : "Agent";
                })();
        const attSuffix =
          m.metadata.attachments && m.metadata.attachments.length > 0
            ? ` [附件: ${m.metadata.attachments.map((a) => `${a.name}(${a.path})`).join(", ")}]`
            : "";
        lines.push(`- [#${m.seq}] ${sender}: ${m.content}${attSuffix}`);
      }
    }

    if (task) {
      lines.push(
        "",
        "## 当前指派任务",
        `- Task ID: ${task.id}`,
        `- 标题: ${task.title}`,
        `- 详情: ${task.description}`,
        ...(task.acceptanceCriteria ? [`- 验收标准: ${task.acceptanceCriteria}`] : []),
        ...(task.sourceBranch ? [`- 上游交付分支: ${task.sourceBranch}`] : [])
      );
    } else if (typeof event.payload.promptOverride === "string") {
      lines.push("", "## 当前指令", event.payload.promptOverride);
    }

    const hopCount = task?.hopCount ?? 0;
    const maxHops = team.budgetPolicy.maxHops;
    const isDirectHumanMention = event.eventType === "human_message" && event.payload.routingMode === "direct";
    const isQuickMode = event.payload.quickMode === true;

    lines.push("", "## 协作与派单约束");
    lines.push(
      `- 当前链路深度: 第 ${hopCount} 跳 / 团队上限 ${maxHops} 跳${
        control.remainingHops !== null ? ` · 本次剩余可派单次数: ${control.remainingHops}` : ""
      }`
    );
    if (!control.allowAssignTask) {
      lines.push(
        "- ⛔ 单步终结模式：本次任务禁止调用 assign_task 或转派给其他成员，请直接完成当前工作并向人类汇报结论。"
      );
    } else if (agent.isCoordinator && event.eventType === "human_message") {
      lines.push(
        ...(isQuickMode
          ? [
              "- ⚡ 当前为 /quick 轻量直达模式：若你自己能直接回答，请直接回复人类（0 次派单）；若需修改代码或执行验证，请仅调用一次 assign_task 直派给最合适的单个成员并设置 allowHandoff=false。",
            ]
          : [
              "- 请先按复杂度分诊，遵循「最小必要协作」原则，禁止把简单任务无脑走完所有角色：",
              "  1. L0 简单问答/查代码/咨询：直接读取代码或共享记忆后回复人类，不要派单。",
              "  2. L1 单点修改（改文案、修小 Bug、补单测、微调配置）：跳过中间角色，直接 assign_task 给唯一最合适的执行角色并设置 allowHandoff=false。",
              "  3. L2 中等改动（需开发+验证但无架构变更）：直接派给研发工程师并设 maxRemainingHops=1。",
              "  4. L3 复杂需求（新模块、架构/数据库/权限变更）：按需走多角色协作。",
            ]),
        "- 仅调用 assign_task 会唤醒其他 Agent；回复文本中的 @角色 仅作展示，不会自动派单。"
      );
    } else if (isDirectHumanMention) {
      lines.push(
        "- 人类已直接 @你处理本次请求：默认由你独立完成并直接回复人类；仅当任务确实需要其他角色配合或人类明确要求交接时，才调用 assign_task（回复文本中的 @角色 不会自动派单）。"
      );
    } else {
      lines.push(
        "- 请遵循「最小必要协作」原则：若当前工作已闭环或无需下游介入，完成后直接向人类汇报即可；仅在确有必要时才通过 assign_task 交接下一步（纯文本 @角色 不会自动派单）。"
      );
    }

    const eventAttachments = Array.isArray(event.payload.attachments)
      ? (event.payload.attachments as MessageAttachment[])
      : [];
    const attachmentsSection = buildAttachmentsPromptSection(eventAttachments);
    if (attachmentsSection) {
      lines.push(attachmentsSection);
    }

    const memoryQuery = task ? `${task.title} ${task.description}` : String(event.payload.promptOverride ?? "");
    const recalledMemories = this.db.searchMemories(team.id, memoryQuery, {
      topK: 5,
      includePinnedFirst: true,
    });

    if (team.memoryPolicy.injectCorrectionNotice) {
      const corrections = this.db.listMemoryCorrectionsForAgent(team.id, agent.id);
      if (corrections.length > 0) {
        lines.push("", "## 共享记忆勘误通知（人类已纠正，请废弃旧认知）");
        for (const c of corrections) {
          if (c.entry.status !== "active") {
            lines.push(`- 「${c.entry.title}」已被人类停用，请勿继续遵循此前（v${c.recalledVersion}）的旧结论。`);
          } else {
            const note = c.latestChangeSummary ? `（说明：${c.latestChangeSummary}）` : "";
            lines.push(
              `- 「${c.entry.title}」已由人类从 v${c.recalledVersion} 更新至 v${c.entry.version}${note}，最新内容：${c.entry.content}`
            );
          }
        }
      }
    }

    if (recalledMemories.length > 0) {
      lines.push("", "## 项目共享记忆（当前生效版本，人类已核验优先级高于 AI 生成）");
      for (const mem of recalledMemories) {
        const trustTag =
          mem.trustLevel === "human_authored"
            ? "人类编写"
            : mem.trustLevel === "human_verified"
              ? "人类已核验"
              : "AI生成";
        const extraTags = [mem.pinned ? "置顶" : "", mem.locked ? "已锁定" : ""].filter(Boolean).join("·");
        const meta = extraTags ? `${mem.category} · v${mem.version} · ${trustTag} · ${extraTags}` : `${mem.category} · v${mem.version} · ${trustTag}`;
        lines.push(`- [${meta}] ${mem.title}: ${mem.content}`);
      }
    }

    return { prompt: lines.join("\n"), latestSeq, recalledMemories };
  }

  // ==================== HANDOFF & GUARDRAILS ====================

  private async dispatchAgentHandoff(opts: {
    team: Team;
    fromAgent: Agent;
    toAgent: Agent;
    parentTask: Task | null;
    title: string;
    description: string;
    acceptanceCriteria?: string;
    branch?: string;
    commitSha?: string;
    blockSelf: boolean;
    waitingReason?: WaitingReason;
    allowHandoff?: boolean;
    maxRemainingHops?: number;
    activeState?: ActiveRunState;
  }): Promise<{ ok: boolean; task?: Task; error?: string }> {
    const { team, fromAgent, toAgent, parentTask } = opts;

    if (opts.activeState && (!opts.activeState.allowAssignTask || opts.activeState.remainingHops === 0)) {
      return {
        ok: false,
        error: "assign_task is disabled for this turn (single-step terminal mode). Please reply directly to the human operator.",
      };
    }

    const rootRequestId = parentTask?.rootRequestId ?? crypto.randomUUID();
    const nextHop = (parentTask?.hopCount ?? 0) + 1;
    const pingPong = this.db.countPingPong(rootRequestId, fromAgent.id, toAgent.id) + 1;

    if (nextHop > team.budgetPolicy.maxHops) {
      const detail = `任务链调用深度达到上限（${team.budgetPolicy.maxHops} 跳），已自动熔断防止无限循环。`;
      await this.triggerCircuitBreak(team, "max_hops", detail, rootRequestId);
      return { ok: false, error: detail };
    }

    if (pingPong > team.budgetPolicy.maxPingPong) {
      const detail = `${fromAgent.name} 与 ${toAgent.name} 往返打回超过 ${team.budgetPolicy.maxPingPong} 次，已自动熔断。`;
      await this.triggerCircuitBreak(team, "max_ping_pong", detail, rootRequestId);
      return { ok: false, error: detail };
    }

    const parentRemaining = opts.activeState?.remainingHops ?? null;
    const inheritedRemaining = parentRemaining !== null ? Math.max(0, parentRemaining - 1) : null;
    const requestedRemaining =
      opts.allowHandoff === false
        ? 0
        : typeof opts.maxRemainingHops === "number" && Number.isFinite(opts.maxRemainingHops)
          ? Math.max(0, Math.floor(opts.maxRemainingHops))
          : null;

    let childRemainingHops: number | null;
    if (inheritedRemaining !== null && requestedRemaining !== null) {
      childRemainingHops = Math.min(inheritedRemaining, requestedRemaining);
    } else if (requestedRemaining !== null) {
      childRemainingHops = requestedRemaining;
    } else {
      childRemainingHops = inheritedRemaining;
    }
    const childAllowAssignTask = childRemainingHops === null || childRemainingHops > 0;

    const createdTask = this.db.createTask({
      teamId: team.id,
      rootRequestId,
      parentTaskId: parentTask?.id ?? null,
      creatorType: "agent",
      creatorAgentId: fromAgent.id,
      assigneeAgentId: toAgent.id,
      title: opts.title,
      description: opts.description,
      acceptanceCriteria: opts.acceptanceCriteria ?? null,
      blocksCreator: opts.blockSelf,
      hopCount: nextHop,
      pingPongCount: pingPong,
      sourceBranch: opts.branch ?? fromAgent.worktreeBranch ?? null,
    });

    this.emitStream({ type: "task.updated", teamId: team.id, task: createdTask });

    if (opts.activeState) {
      opts.activeState.assignedTargets.add(toAgent.id);
      if (opts.blockSelf) {
        opts.activeState.blockedSelfReason = opts.waitingReason ?? "waiting_for_dependency";
        opts.activeState.blockedOnTaskId = createdTask.id;
      }
    }

    this.db.enqueueAgentEvent({
      teamId: team.id,
      agentId: toAgent.id,
      eventType: "task_assigned",
      priority: 15,
      payload: {
        taskId: createdTask.id,
        rootRequestId,
        allowAssignTask: childAllowAssignTask,
        ...(childRemainingHops !== null ? { remainingHops: childRemainingHops } : {}),
      },
    });
    this.kickAgentQueue(toAgent.id);

    return { ok: true, task: createdTask };
  }

  private async triggerCircuitBreak(
    team: Team,
    guardrailType: "max_hops" | "max_ping_pong",
    detail: string,
    rootRequestId: string
  ): Promise<void> {
    this.emitStream({ type: "guardrail.triggered", teamId: team.id, guardrailType, detail });
    const sysMsg = this.db.appendMessage({
      teamId: team.id,
      senderType: "system",
      content: `⚠️ 熔断保护触发：${detail}`,
      metadata: { guardrailType },
    });
    this.emitStream({ type: "message.created", teamId: team.id, message: sysMsg });

    this.emitNotify({
      eventType: "guardrail_triggered",
      severity: "high",
      teamId: team.id,
      teamName: team.name,
      title: `[${team.name}] 防循环熔断触发`,
      body: detail,
      targetMessageId: sysMsg.id,
      timestamp: new Date().toISOString(),
    });

    // If team has a coordinator, wake it once in summary-only mode to synthesize options for human
    if (team.coordinatorMode !== "manual_only" && team.coordinatorAgentId) {
      this.db.enqueueAgentEvent({
        teamId: team.id,
        agentId: team.coordinatorAgentId,
        eventType: "escalation",
        priority: 50,
        payload: {
          rootRequestId,
          allowAssignTask: false,
          promptOverride: `系统已触发防循环熔断（${detail}）。请勿再派发新任务，请直接总结当前分歧点并给出 2-3 个决策选项供人类拍板。`,
        },
      });
      this.kickAgentQueue(team.coordinatorAgentId);
    }
  }

  // ==================== MCP TOOL HANDLERS ====================

  private async handleMcpListAgents(ctx: McpRunContext): Promise<unknown> {
    const agents = this.db.listAgents(ctx.teamId);
    return {
      agents: agents.map((a) => ({
        id: a.id,
        name: a.name,
        role: a.role,
        isCoordinator: a.isCoordinator,
        runtime: a.runtime,
        status: a.status,
        waitingReason: a.waitingReason,
        skills: a.skills,
        contextUsage: formatMcpContextUsage(a.contextUsage),
      })),
    };
  }

  private async handleMcpGetAgentStatus(ctx: McpRunContext, args: { agentId: string }): Promise<unknown> {
    const agent = this.db.getAgent(args.agentId);
    if (!agent || agent.teamId !== ctx.teamId) {
      return { ok: false, error: "Agent not found in current team" };
    }
    return {
      ok: true,
      id: agent.id,
      name: agent.name,
      status: agent.status,
      waitingReason: agent.waitingReason,
      queueDepth: this.db.getQueueDepth(agent.id),
      contextUsage: formatMcpContextUsage(agent.contextUsage),
    };
  }

  private async handleMcpSendMessage(
    ctx: McpRunContext,
    args: { content: string; mentions?: string[] }
  ): Promise<unknown> {
    const active = this.activeRuns.get(ctx.agentId);
    const allAgents = this.db.listAgents(ctx.teamId);
    const mentioned = parseMentionedAgents(args.content, allAgents).filter((a) => a.id !== ctx.agentId);
    const msg = this.db.appendMessage({
      teamId: ctx.teamId,
      senderType: "agent",
      senderAgentId: ctx.agentId,
      content: args.content,
      mentions: args.mentions ?? mentioned.map((a) => a.id),
      taskId: ctx.taskId,
    });
    if (active) active.emittedMessageViaTool = true;
    this.emitStream({ type: "message.created", teamId: ctx.teamId, message: msg });
    return { ok: true, messageId: msg.id, seq: msg.seq };
  }

  private async handleMcpAssignTask(
    ctx: McpRunContext,
    args: {
      toAgentId: string;
      title: string;
      description: string;
      acceptanceCriteria?: string;
      branch?: string;
      commitSha?: string;
      blockSelf?: boolean;
      waitingReason?: WaitingReason;
      allowHandoff?: boolean;
      maxRemainingHops?: number;
    }
  ): Promise<unknown> {
    const team = this.db.getTeam(ctx.teamId);
    const fromAgent = this.db.getAgent(ctx.agentId);
    const toAgent = this.db.getAgent(args.toAgentId);
    if (!team || !fromAgent || !toAgent || toAgent.teamId !== ctx.teamId) {
      return { ok: false, error: "Invalid target agent" };
    }
    const parentTask = ctx.taskId ? this.db.getTask(ctx.taskId) : null;
    const active = this.activeRuns.get(ctx.agentId);

    return this.dispatchAgentHandoff({
      team,
      fromAgent,
      toAgent,
      parentTask,
      title: args.title,
      description: args.description,
      acceptanceCriteria: args.acceptanceCriteria,
      branch: args.branch,
      commitSha: args.commitSha,
      blockSelf: Boolean(args.blockSelf),
      waitingReason: args.waitingReason,
      allowHandoff: args.allowHandoff,
      maxRemainingHops: args.maxRemainingHops,
      activeState: active,
    });
  }

  private async handleMcpUpdateTaskStatus(
    ctx: McpRunContext,
    args: {
      taskId: string;
      status: "in_progress" | "completed" | "blocked";
      summary: string;
      branch?: string;
      commitSha?: string;
    }
  ): Promise<unknown> {
    const task = this.db.getTask(args.taskId);
    if (!task || task.teamId !== ctx.teamId) {
      return { ok: false, error: "Task not found" };
    }
    const updated = this.db.updateTask(task.id, {
      status: args.status,
      resultSummary: args.summary,
      outputBranch: args.branch ?? null,
      outputCommitSha: args.commitSha ?? null,
    });
    this.emitStream({ type: "task.updated", teamId: ctx.teamId, task: updated });

    // Wake up creator agent if it was blocked waiting on this task (e.g. QA waiting_for_fix)
    if (args.status === "completed" && task.blocksCreator && task.creatorAgentId) {
      const creator = this.db.getAgent(task.creatorAgentId);
      if (creator && creator.status === "waiting" && creator.waitingTaskId === task.id) {
        this.db.enqueueAgentEvent({
          teamId: ctx.teamId,
          agentId: creator.id,
          eventType: "task_callback",
          priority: 25,
          payload: {
            rootRequestId: task.rootRequestId,
            allowAssignTask: true,
            promptOverride: `你等待的子任务「${task.title}」已修复完成（摘要：${args.summary}）。请立即复测验证。`,
          },
        });
        this.transitionAgentState(creator.id, "idle", null, null);
        this.kickAgentQueue(creator.id);
      }
    }

    return { ok: true, task: updated };
  }

  private async handleMcpEscalate(
    ctx: McpRunContext,
    args: { reason: string; summary: string; options?: string[] }
  ): Promise<unknown> {
    const team = this.db.getTeam(ctx.teamId);
    const agent = this.db.getAgent(ctx.agentId);
    if (!team || !agent) return { ok: false, error: "Team or agent not found" };

    const msg = this.db.appendMessage({
      teamId: team.id,
      senderType: "system",
      content: `🔔 ${agent.name} 请求升级决策（${args.reason}）：${args.summary}`,
      metadata: { escalateOptions: args.options },
    });
    this.emitStream({ type: "message.created", teamId: team.id, message: msg });

    this.emitNotify({
      eventType: "agent_escalated",
      severity: "high",
      teamId: team.id,
      teamName: team.name,
      agentId: agent.id,
      agentName: agent.name,
      title: `[${team.name}] ${agent.name} 请求决策升级`,
      body: `${args.reason}: ${args.summary}`.slice(0, 140),
      targetMessageId: msg.id,
      timestamp: new Date().toISOString(),
    });

    if (
      team.coordinatorMode !== "manual_only" &&
      team.coordinatorAgentId &&
      team.coordinatorAgentId !== agent.id
    ) {
      this.db.enqueueAgentEvent({
        teamId: team.id,
        agentId: team.coordinatorAgentId,
        eventType: "escalation",
        priority: 40,
        payload: {
          allowAssignTask: true,
          promptOverride: `${agent.name} 升级了问题（${args.reason}）：${args.summary}`,
        },
      });
      this.kickAgentQueue(team.coordinatorAgentId);
    }

    return { ok: true, messageId: msg.id };
  }

  private async handleMcpReadMemory(
    ctx: McpRunContext,
    args: { query: string; category?: MemoryEntry["category"]; topK?: number }
  ): Promise<unknown> {
    const entries = this.db.searchMemories(ctx.teamId, args.query, {
      category: args.category,
      topK: args.topK ?? 5,
    });
    if (entries.length > 0) {
      this.db.recordMemoryRecalls({
        teamId: ctx.teamId,
        agentId: ctx.agentId,
        runId: ctx.runId,
        channel: "mcp_read",
        entries,
      });
      const activeState = this.activeRuns.get(ctx.agentId);
      if (activeState && activeState.runId === ctx.runId) {
        for (const mem of entries) {
          activeState.recalledMemories.set(mem.id, {
            memoryId: mem.id,
            title: mem.title,
            category: mem.category,
            version: mem.version,
            trustLevel: mem.trustLevel,
          });
        }
      }
    }
    return { entries };
  }

  private async handleMcpWriteMemory(
    ctx: McpRunContext,
    args: {
      category: MemoryEntry["category"];
      title: string;
      content: string;
      memoryId?: string;
      reason?: string;
    }
  ): Promise<unknown> {
    const activeState = this.activeRuns.get(ctx.agentId);
    if (activeState && activeState.runId === ctx.runId && activeState.memoryWritesCount >= 5) {
      return {
        ok: false,
        error: "单轮执行最多写入 5 条共享记忆，请仅沉淀长期关键共识。",
      };
    }

    const result = this.db.proposeOrApplyMemory({
      teamId: ctx.teamId,
      memoryId: args.memoryId ?? null,
      category: args.category,
      title: args.title,
      content: args.content,
      authorAgentId: ctx.agentId,
      reason: args.reason ?? null,
      sourceRunId: ctx.runId,
      sourceTaskId: ctx.taskId,
    });

    if (activeState && activeState.runId === ctx.runId) {
      activeState.memoryWritesCount += 1;
      activeState.memoryEvents.push({
        action: result.status,
        memoryId: result.entry?.id ?? null,
        revisionId: result.revision.id,
        title: result.revision.title,
        category: result.revision.category,
        version: result.entry?.version,
      });
    }

    if (result.applied && result.entry) {
      this.emitMemoryChanged(
        ctx.teamId,
        result.entry.version > 1 ? "entry_updated" : "entry_created",
        { memoryId: result.entry.id, revisionId: result.revision.id }
      );
      return {
        ok: true,
        applied: true,
        status: "applied",
        entry: result.entry,
        revisionId: result.revision.id,
      };
    }

    this.emitMemoryChanged(ctx.teamId, "conflict_created", {
      memoryId: result.entry?.id,
      revisionId: result.revision.id,
    });
    return {
      ok: true,
      applied: false,
      status: "pending_review",
      revisionId: result.revision.id,
      targetMemoryId: result.entry?.id ?? null,
      message:
        "目标记忆已由人类锁定（或团队开启了先审后生效模式），您的修改已提交为待确认建议，待人类确认后生效。",
    };
  }
}

function formatMcpContextUsage(usage: AgentContextUsage | null | undefined) {
  if (!usage || usage.windowTokens <= 0) return null;
  return {
    usedTokens: usage.usedTokens,
    windowTokens: usage.windowTokens,
    usagePercent: getContextUsagePercent(usage),
    updatedAt: usage.updatedAt,
  };
}
