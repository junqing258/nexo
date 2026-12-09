import React, { useEffect, useState } from "react";
import {
  Brain,
  ChevronRight,
  FolderOpen,
  GitBranch,
  ListTodo,
  Pencil,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import {
  estimateModelContextWindow,
  formatCompactTokens,
  getContextUsagePercent,
  type RunLogDetail,
} from "@nexo/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AgentFormDialog } from "@/features/team/AgentFormDialog";
import { formatIpcError, getAgentVisualIdentity } from "@/lib/agentTheme";
import { cn } from "@/lib/utils";
import { useNexoStore } from "@/stores/useNexoStore";

export function InspectorDrawer({ headerActions }: { headerActions?: React.ReactNode }) {
  const {
    agents,
    tasks,
    memories,
    pendingApprovals,
    executionRuns,
    ccSwitchStatus,
    selectedAgentId,
    inspectorOpen,
    inspectorTab,
    setInspectorOpen,
    setInspectorTab,
    updateAgentProvider,
    updateAgentSubagents,
    deleteAgent,
    decideApproval,
    refreshRuns,
    activeTeamId,
    selectTeam,
  } = useNexoStore();

  const [diffState, setDiffState] = useState<{
    branch: string | null;
    diff: string;
    changedFiles: string[];
  } | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [logAgentFilter, setLogAgentFilter] = useState<string>("all");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<RunLogDetail | null>(null);
  const [loadingRunDetail, setLoadingRunDetail] = useState(false);

  const selectedAgent = agents.find((a) => a.id === selectedAgentId) ?? agents[0];
  const agentsById = new Map(agents.map((a) => [a.id, a]));

  useEffect(() => {
    setConfirmDelete(false);
    setDeleteError(null);
    if (!inspectorOpen || inspectorTab !== "diff" || !selectedAgent) return;
    void window.nexo.workspace.getDiff(selectedAgent.id).then(setDiffState);
  }, [inspectorOpen, inspectorTab, selectedAgent?.id]);

  useEffect(() => {
    if (!inspectorOpen || inspectorTab !== "logs" || !activeTeamId) return;
    void refreshRuns(activeTeamId);
  }, [inspectorOpen, inspectorTab, activeTeamId]);

  useEffect(() => {
    if (!selectedRunId || !window.nexo.logs?.getRunDetail) {
      setRunDetail(null);
      return;
    }
    setLoadingRunDetail(true);
    void window.nexo.logs
      .getRunDetail(selectedRunId)
      .then(setRunDetail)
      .finally(() => setLoadingRunDetail(false));
  }, [selectedRunId]);

  if (!inspectorOpen) return null;

  const filteredRuns =
    logAgentFilter === "all"
      ? executionRuns
      : executionRuns.filter((r) => r.agentId === logAgentFilter);

  return (
    <aside className="flex h-full w-[440px] shrink-0 flex-col border-l border-hairline bg-surface-panel">
      <header
        data-testid="inspector-panel-header"
        className="titlebar-drag flex h-[var(--workbench-header-height)] shrink-0 items-center justify-between gap-2 border-b border-hairline bg-surface-titlebar px-4"
      >
        <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-ink">工作区详情</span>
        {headerActions ? (
          headerActions
        ) : (
          <button
            type="button"
            className="titlebar-no-drag flex h-7 w-7 items-center justify-center rounded-full text-steel transition-colors hover:bg-soft-cloud hover:text-ink cursor-pointer"
            onClick={() => setInspectorOpen(false)}
            aria-label="关闭详情抽屉"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </header>

      <Tabs
        value={inspectorTab}
        onValueChange={(v) => setInspectorTab(v as typeof inspectorTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        {/* Clean Underline Tabs */}
        <div className="bg-surface-panel px-4">
          <TabsList variant="underline" className="w-full justify-between">
            <TabsTrigger value="tasks" className="flex-1 gap-1.5">
              <ListTodo className="h-3.5 w-3.5" />
              任务 ({tasks.length})
            </TabsTrigger>
            <TabsTrigger value="diff" className="flex-1 gap-1.5">
              <GitBranch className="h-3.5 w-3.5" />
              工作区
            </TabsTrigger>
            <TabsTrigger value="memory" className="flex-1 gap-1.5">
              <Brain className="h-3.5 w-3.5" />
              记忆 ({memories.length})
            </TabsTrigger>
            <TabsTrigger value="approvals" className="flex-1 gap-1 px-1.5 text-[12px]">
              <ShieldAlert className="h-3.5 w-3.5" />
              审批 ({pendingApprovals.length})
            </TabsTrigger>
            <TabsTrigger value="logs" className="flex-1 gap-1 px-1.5 text-[12px]">
              <ScrollText className="h-3.5 w-3.5" />
              日志
            </TabsTrigger>
          </TabsList>
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-5">
          <TabsContent value="tasks" className="space-y-3">
            {tasks.length === 0 ? (
              <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-10 text-center text-xs text-steel">
                暂无任务流转记录
              </div>
            ) : (
              tasks.map((task) => {
                const assignee = agentsById.get(task.assigneeAgentId);
                return (
                  <Card key={task.id}>
                    <CardHeader className="pb-2">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle className="truncate text-[13px]">{task.title}</CardTitle>
                        <Badge
                          variant={
                            task.status === "completed"
                              ? "success"
                              : task.status === "in_progress"
                                ? "default"
                                : "outline"
                          }
                        >
                          {task.status}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-1.5 text-xs text-steel">
                      <div>
                        承接人：<span className="font-medium text-ink">{assignee?.name ?? task.assigneeAgentId}</span> · Hop #
                        {task.hopCount}
                      </div>
                      {task.outputBranch && (
                        <div className="inline-flex items-center rounded-[4px] bg-soft-cloud px-2 py-0.5 font-mono text-[11px] text-charcoal">
                          分支：{task.outputBranch}
                        </div>
                      )}
                      {task.resultSummary && <p className="leading-relaxed text-charcoal">{task.resultSummary}</p>}
                    </CardContent>
                  </Card>
                );
              })
            )}
          </TabsContent>

          <TabsContent value="diff" className="space-y-3.5">
            {selectedAgent ? (
              <>
                <Card>
                  <CardHeader className="pb-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            "h-2.5 w-2.5 shrink-0 rounded-full",
                            getAgentVisualIdentity(selectedAgent).meshClass
                          )}
                        />
                        <CardTitle className="truncate text-[13px]">{selectedAgent.name} · Worktree</CardTitle>
                      </div>
                      <Badge variant="code">{selectedAgent.accessMode}</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <div className="space-y-1 rounded-[6px] bg-soft-cloud p-3 text-[11px]">
                      <div className="break-all text-graphite">
                        路径：{selectedAgent.worktreePath ?? "未绑定"}
                      </div>
                      <div className="font-mono font-medium text-ink">
                        分支：{diffState?.branch ?? selectedAgent.worktreeBranch ?? "main"}
                      </div>
                    </div>

                    {(() => {
                      const usage = selectedAgent.contextUsage ?? null;
                      const pct = getContextUsagePercent(usage);
                      const fallbackWindow = estimateModelContextWindow(
                        selectedAgent.runtime,
                        selectedAgent.model
                      );
                      const barColor =
                        pct !== null && pct >= 85
                          ? "bg-destructive"
                          : pct !== null && pct >= 70
                            ? "bg-amber-500"
                            : "bg-ink/70";
                      const pctTextColor =
                        pct !== null && pct >= 85
                          ? "text-destructive"
                          : pct !== null && pct >= 70
                            ? "text-amber-600"
                            : "text-ink";
                      return (
                        <div className="space-y-1.5 rounded-[6px] bg-soft-cloud p-3 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-ink">上下文容量</span>
                            <span className={cn("font-mono tabular-nums", pctTextColor)}>
                              {usage && pct !== null
                                ? `${formatCompactTokens(usage.usedTokens)} / ${formatCompactTokens(usage.windowTokens)} (${pct}%)`
                                : `新会话 · 0 / ${formatCompactTokens(fallbackWindow)}`}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-hairline">
                            <div
                              className={cn("h-full rounded-full transition-all duration-300", barColor)}
                              style={{ width: `${pct !== null ? Math.max(2, pct) : 0}%` }}
                            />
                          </div>
                          {pct !== null && pct >= 80 && (
                            <p className="text-[10px] leading-snug text-destructive">
                              上下文占用较高，建议点击下方「重置会话」或发送 `/reset` 清理历史上下文。
                            </p>
                          )}
                        </div>
                      );
                    })()}

                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-ink">
                        模型供应商（{selectedAgent.runtime === "claude" ? "Claude Code" : "Codex"}）
                      </label>
                      <select
                        value={selectedAgent.providerId ?? "cc-switch:active"}
                        onChange={(e) => void updateAgentProvider(selectedAgent.id, e.target.value)}
                        className="h-9.5 w-full rounded-full border border-input bg-surface-input px-3.5 text-xs text-ink transition-colors focus:outline-none focus:ring-2 focus:ring-focus-ring"
                      >
                        <option value="cc-switch:active">跟随 CC Switch 当前启用（自动回退手动 Key）</option>
                        {(ccSwitchStatus?.providers ?? [])
                          .filter((p) => p.runtime === selectedAgent.runtime)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              CC Switch · {p.name}
                              {p.isCurrent ? "（当前）" : ""}
                              {p.defaultModel ? ` [${p.defaultModel}]` : ""}
                            </option>
                          ))}
                        <option value="nexo:manual">仅使用 Nexo 手动 API Key / 环境变量</option>
                      </select>
                    </div>

                    <div className="flex items-center justify-between gap-3 rounded-[6px] bg-soft-cloud px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-ink">允许引擎原生 Subagent</div>
                        <div className="mt-0.5 text-[11px] leading-snug text-graphite">
                          {selectedAgent.accessMode === "read_only"
                            ? "只读角色开启后仅允许只读研究型 Subagent"
                            : "允许内部并行派生临时子代理辅助检索与开发"}
                        </div>
                      </div>
                      <Switch
                        checked={selectedAgent.allowNativeSubagents}
                        onCheckedChange={(checked) => void updateAgentSubagents(selectedAgent.id, checked)}
                      />
                    </div>

                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {selectedAgent.worktreePath && (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              void window.nexo.os.openExternal("vscode", selectedAgent.worktreePath!)
                            }
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                            VS Code
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              void window.nexo.os.openExternal("finder", selectedAgent.worktreePath!)
                            }
                          >
                            Finder
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void window.nexo.agent.resetSession(selectedAgent.id)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        重置会话
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setEditDialogOpen(true)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        编辑配置
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-steel hover:text-destructive"
                        onClick={() => {
                          setConfirmDelete((v) => !v);
                          setDeleteError(null);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        删除
                      </Button>
                    </div>

                    {confirmDelete && (
                      <div className="space-y-2 rounded-[6px] border border-danger-border bg-danger-soft p-3 text-xs">
                        <p className="text-charcoal">
                          确认删除「{selectedAgent.name}」？
                          {selectedAgent.accessMode === "read_write" ? "其独立 Git Worktree 将被清理，" : ""}
                          历史群聊消息会保留。
                        </p>
                        {deleteError && <p className="text-destructive">{deleteError}</p>}
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={async () => {
                              try {
                                await deleteAgent(selectedAgent.id);
                                setConfirmDelete(false);
                              } catch (err) {
                                setDeleteError(formatIpcError(err));
                              }
                            }}
                          >
                            确认删除
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setConfirmDelete(false)}>
                            取消
                          </Button>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>

                {/* Flat Editorial Diff Card */}
                <div className="overflow-hidden rounded-[6px] border border-hairline bg-card">
                  <div className="flex items-center justify-between border-b border-hairline bg-soft-cloud px-4 py-2.5">
                    <span className="text-xs font-medium text-ink">
                      变更文件（{diffState?.changedFiles.length ?? 0}）
                    </span>
                    <Badge variant="outline" className="text-[10px]">
                      Git Diff
                    </Badge>
                  </div>
                  <div className="p-3.5">
                    {diffState?.diff ? (
                      <pre className="max-h-72 overflow-auto font-mono text-[11px] leading-relaxed text-charcoal whitespace-pre-wrap">
                        {diffState.diff}
                      </pre>
                    ) : (
                      <p className="py-3 text-center text-xs text-steel">当前工作区干净，暂无未合入 Diff。</p>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-10 text-center text-xs text-steel">
                请点击底部状态栏选择 Agent
              </div>
            )}
          </TabsContent>

          <TabsContent value="memory" className="space-y-3">
            {memories.length === 0 ? (
              <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-10 text-center text-xs leading-relaxed text-steel">
                暂无共享记忆（架构师、PM 等沉淀的共识将在此跨引擎共享）
              </div>
            ) : (
              memories.map((mem) => (
                <Card key={mem.id}>
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-[13px]">{mem.title}</CardTitle>
                      <button
                        className="flex h-7 w-7 items-center justify-center rounded-full bg-soft-cloud text-graphite transition-colors hover:text-destructive cursor-pointer"
                        title="删除记忆"
                        onClick={async () => {
                          await window.nexo.memory.delete(mem.id);
                          if (activeTeamId) await selectTeam(activeTeamId);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs text-charcoal">
                    <Badge variant="secondary" className="text-[10px]">
                      {mem.category} · v{mem.version}
                    </Badge>
                    <p className="leading-[1.6]">{mem.content}</p>
                  </CardContent>
                </Card>
              ))
            )}
          </TabsContent>

          <TabsContent value="approvals" className="space-y-3">
            {pendingApprovals.length === 0 ? (
              <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-10 text-center text-xs text-steel">
                当前无待处理审批
              </div>
            ) : (
              pendingApprovals.map((a) => (
                <Card key={a.id} className="border-danger-border">
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-[13px] text-ink">{a.title}</CardTitle>
                      <Badge variant="destructive">待审批</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <pre className="max-h-36 overflow-auto rounded-[6px] border border-hairline bg-surface-code p-2.5 font-mono text-[11px] text-charcoal">
                      {JSON.stringify(a.payload, null, 2)}
                    </pre>
                    <div className="flex gap-2">
                      <Button size="sm" variant="default" onClick={() => void decideApproval(a.id, true)}>
                        批准
                      </Button>
                      <Button size="sm" variant="destructive" onClick={() => void decideApproval(a.id, false)}>
                        拒绝
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))
            )}
          </TabsContent>

          <TabsContent value="logs" className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setLogAgentFilter("all")}
                  className={cn(
                    "rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                    logAgentFilter === "all"
                      ? "bg-primary text-primary-foreground"
                      : "bg-soft-cloud text-graphite hover:text-ink"
                  )}
                >
                  全部 ({executionRuns.length})
                </button>
                {agents.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setLogAgentFilter(a.id)}
                    className={cn(
                      "rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                      logAgentFilter === a.id
                        ? "bg-primary text-primary-foreground"
                        : "bg-soft-cloud text-graphite hover:text-ink"
                    )}
                  >
                    {a.name}
                  </button>
                ))}
              </div>
              <Button
                size="icon"
                variant="secondary"
                className="h-7 w-7 shrink-0"
                title="刷新执行日志"
                onClick={() => {
                  if (activeTeamId) void refreshRuns(activeTeamId);
                  if (selectedRunId) {
                    setLoadingRunDetail(true);
                    void window.nexo.logs
                      .getRunDetail(selectedRunId)
                      .then(setRunDetail)
                      .finally(() => setLoadingRunDetail(false));
                  }
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </div>

            {filteredRuns.length === 0 ? (
              <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-10 text-center text-xs text-steel">
                暂无执行日志记录
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredRuns.map((run) => {
                  const agent = agentsById.get(run.agentId);
                  const isExpanded = selectedRunId === run.id;
                  const startedStr = new Date(run.startedAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  });
                  const durationStr =
                    run.durationMs !== null ? `${(run.durationMs / 1000).toFixed(1)}s` : "进行中";

                  return (
                    <Card key={run.id} className={cn(isExpanded && "border-ink/40")}>
                      <CardHeader className="pb-2">
                        <button
                          type="button"
                          onClick={() => setSelectedRunId(isExpanded ? null : run.id)}
                          className="flex w-full items-center justify-between gap-2 text-left cursor-pointer"
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            <ChevronRight
                              className={cn(
                                "h-3.5 w-3.5 shrink-0 text-steel transition-transform",
                                isExpanded && "rotate-90 text-ink"
                              )}
                            />
                            <CardTitle className="truncate text-[13px]">
                              {agent?.name ?? run.agentId}
                            </CardTitle>
                            <Badge variant="code" className="text-[10px]">
                              {run.runtime === "claude" ? "Claude" : "Codex"}
                            </Badge>
                          </div>
                          <Badge
                            variant={
                              run.status === "failed" || run.status === "timeout"
                                ? "destructive"
                                : run.status === "completed"
                                  ? "success"
                                  : "outline"
                            }
                            className="text-[10px]"
                          >
                            {run.status}
                          </Badge>
                        </button>
                      </CardHeader>

                      <CardContent className="space-y-2 text-[11px] text-steel">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span>
                            {startedStr} · {durationStr}
                          </span>
                          <span className="font-mono tabular-nums">
                            {(run.inputTokens / 1000).toFixed(1)}k in / {(run.outputTokens / 1000).toFixed(1)}k out
                          </span>
                        </div>

                        {run.contextUsedTokens && run.contextWindowTokens ? (
                          <div className="flex items-center justify-between gap-1 font-mono text-[10px] text-graphite tabular-nums">
                            <span>上下文快照</span>
                            <span>
                              {formatCompactTokens(run.contextUsedTokens)} /{" "}
                              {formatCompactTokens(run.contextWindowTokens)} (
                              {getContextUsagePercent({
                                usedTokens: run.contextUsedTokens,
                                windowTokens: run.contextWindowTokens,
                              })}
                              %)
                            </span>
                          </div>
                        ) : null}

                        {run.runtimeSessionId && (
                          <div className="truncate font-mono text-[10px] text-graphite">
                            Session: {run.runtimeSessionId}
                          </div>
                        )}

                        {run.errorSummary && (
                          <div className="rounded-[6px] border border-danger-border bg-danger-soft px-2.5 py-1.5 text-destructive">
                            {run.errorSummary}
                          </div>
                        )}

                        {isExpanded && (
                          <div className="mt-2 space-y-2.5 border-t border-hairline pt-2.5">
                            {loadingRunDetail ? (
                              <div className="py-2 text-center text-steel">加载原始会话日志中…</div>
                            ) : runDetail && runDetail.run.id === run.id ? (
                              <>
                                {runDetail.logFilePath && (
                                  <div className="space-y-1.5 rounded-[6px] bg-soft-cloud p-2.5">
                                    <div className="break-all font-mono text-[10px] text-graphite">
                                      {runDetail.logFilePath}
                                    </div>
                                    <div className="flex gap-1.5">
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-6 px-2 text-[11px]"
                                        onClick={() =>
                                          void window.nexo.os.openExternal("finder", runDetail.logFilePath!)
                                        }
                                      >
                                        <FolderOpen className="h-3 w-3" />
                                        定位日志
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-6 px-2 text-[11px]"
                                        onClick={() =>
                                          void window.nexo.os.openExternal("vscode", runDetail.logFilePath!)
                                        }
                                      >
                                        VS Code 打开
                                      </Button>
                                    </div>
                                  </div>
                                )}

                                {runDetail.messageToolSteps.length > 0 && (
                                  <div className="space-y-1.5">
                                    <div className="font-medium text-ink">
                                      Nexo 工具调用记录（{runDetail.messageToolSteps.length}）
                                    </div>
                                    <div className="max-h-48 space-y-1 overflow-y-auto">
                                      {runDetail.messageToolSteps.map((step) => (
                                        <div
                                          key={step.callId}
                                          className={cn(
                                            "rounded-[6px] border px-2.5 py-1.5",
                                            step.ok === false
                                              ? "border-danger-border bg-danger-soft text-destructive"
                                              : "border-hairline bg-soft-cloud text-charcoal"
                                          )}
                                        >
                                          <div className="flex items-center justify-between gap-1">
                                            <span className="truncate font-mono font-medium">{step.toolName}</span>
                                            <span>{step.ok === false ? "失败" : "成功"}</span>
                                          </div>
                                          {step.outputSummary && (
                                            <div className="mt-0.5 break-all text-[10px] opacity-90">
                                              {step.outputSummary}
                                            </div>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                <div className="space-y-1.5">
                                  <div className="font-medium text-ink">
                                    底层引擎原始日志（{runDetail.entries.length} 条）
                                  </div>
                                  {runDetail.entries.length === 0 ? (
                                    <div className="rounded-[6px] bg-soft-cloud px-2.5 py-2 text-steel">
                                      {runDetail.logFilePath
                                        ? "未解析到可展示的结构化条目"
                                        : "未在本机找到对应的原始 JSONL 日志（Demo 模式或会话已清理）"}
                                    </div>
                                  ) : (
                                    <div className="max-h-64 space-y-1.5 overflow-y-auto">
                                      {runDetail.entries.map((entry) => (
                                        <div
                                          key={`${entry.lineNumber}-${entry.title}`}
                                          className={cn(
                                            "rounded-[6px] border px-2.5 py-1.5",
                                            entry.kind === "error" || entry.ok === false
                                              ? "border-danger-border bg-danger-soft text-destructive"
                                              : "border-hairline bg-soft-cloud text-charcoal"
                                          )}
                                        >
                                          <div className="flex items-center justify-between gap-1 font-medium">
                                            <span className="truncate">
                                              [L{entry.lineNumber}] {entry.title}
                                            </span>
                                            <span className="shrink-0 text-[10px] opacity-70">{entry.kind}</span>
                                          </div>
                                          {entry.detail && (
                                            <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px] opacity-90">
                                              {entry.detail}
                                            </pre>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </>
                            ) : null}
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>
        </div>
      </Tabs>

      {selectedAgent && activeTeamId && (
        <AgentFormDialog
          open={editDialogOpen}
          onOpenChange={setEditDialogOpen}
          teamId={activeTeamId}
          agent={selectedAgent}
        />
      )}
    </aside>
  );
}
