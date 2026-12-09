import React, { useEffect, useState } from "react";
import { Brain, FolderOpen, GitBranch, ListTodo, Pencil, RefreshCw, ShieldAlert, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AgentFormDialog } from "@/features/team/AgentFormDialog";
import { formatIpcError, getAgentVisualIdentity } from "@/lib/agentTheme";
import { cn } from "@/lib/utils";
import { useNexoStore } from "@/stores/useNexoStore";

export function InspectorDrawer() {
  const {
    agents,
    tasks,
    memories,
    pendingApprovals,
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

  const selectedAgent = agents.find((a) => a.id === selectedAgentId) ?? agents[0];
  const agentsById = new Map(agents.map((a) => [a.id, a]));

  useEffect(() => {
    setConfirmDelete(false);
    setDeleteError(null);
    if (!inspectorOpen || inspectorTab !== "diff" || !selectedAgent) return;
    void window.nexo.workspace.getDiff(selectedAgent.id).then(setDiffState);
  }, [inspectorOpen, inspectorTab, selectedAgent?.id]);

  if (!inspectorOpen) return null;

  return (
    <aside className="flex h-full w-[400px] shrink-0 flex-col border-l border-hairline bg-surface-panel">
      <div className="flex items-center justify-between border-b border-hairline bg-canvas px-5 py-3.5">
        <span className="text-[13px] font-medium tracking-[-0.01em] text-ink">工作区详情</span>
        <Button
          variant="secondary"
          size="icon"
          className="h-7 w-7"
          onClick={() => setInspectorOpen(false)}
          aria-label="关闭详情抽屉"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>

      <Tabs
        value={inspectorTab}
        onValueChange={(v) => setInspectorTab(v as typeof inspectorTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        {/* OpenAI Editorial Underline Tabs */}
        <div className="bg-canvas px-4">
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
            <TabsTrigger value="approvals" className="flex-1 gap-1.5">
              <ShieldAlert className="h-3.5 w-3.5" />
              审批 ({pendingApprovals.length})
            </TabsTrigger>
          </TabsList>
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-5">
          <TabsContent value="tasks" className="space-y-3">
            {tasks.length === 0 ? (
              <div className="rounded-[6px] border border-hairline bg-soft-cloud/60 px-4 py-10 text-center text-xs text-steel">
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
                              ? "default"
                              : task.status === "in_progress"
                                ? "secondary"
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
                        <div className="inline-flex items-center rounded-[4px] bg-soft-cloud px-2 py-0.5 text-[11px] text-charcoal">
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
                      <div className="font-medium text-ink">
                        分支：{diffState?.branch ?? selectedAgent.worktreeBranch ?? "main"}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-ink">
                        模型供应商（{selectedAgent.runtime === "claude" ? "Claude Code" : "Codex"}）
                      </label>
                      <select
                        value={selectedAgent.providerId ?? "cc-switch:active"}
                        onChange={(e) => void updateAgentProvider(selectedAgent.id, e.target.value)}
                        className="h-9 w-full rounded-full border border-hairline bg-surface-input px-3.5 text-xs text-ink transition-colors focus:outline-none focus:ring-2 focus:ring-focus-ring"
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
                      <div className="space-y-2 rounded-[6px] border border-destructive/30 bg-soft-cloud p-3 text-xs">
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
                          <Button size="sm" variant="secondary" onClick={() => setConfirmDelete(false)}>
                            取消
                          </Button>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>

                {/* Flat 6px Editorial Diff Panel */}
                <div className="overflow-hidden rounded-[6px] border border-hairline bg-canvas">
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
                      <pre className="max-h-72 overflow-auto text-[11px] leading-relaxed text-charcoal whitespace-pre-wrap">
                        {diffState.diff}
                      </pre>
                    ) : (
                      <p className="py-3 text-center text-xs text-steel">当前工作区干净，暂无未合入 Diff。</p>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-[6px] border border-hairline bg-soft-cloud/60 px-4 py-10 text-center text-xs text-steel">
                请点击底部状态栏选择 Agent
              </div>
            )}
          </TabsContent>

          <TabsContent value="memory" className="space-y-3">
            {memories.length === 0 ? (
              <div className="rounded-[6px] border border-hairline bg-soft-cloud/60 px-4 py-10 text-center text-xs leading-relaxed text-steel">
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
              <div className="rounded-[6px] border border-hairline bg-soft-cloud/60 px-4 py-10 text-center text-xs text-steel">
                当前无待处理审批
              </div>
            ) : (
              pendingApprovals.map((a) => (
                <Card key={a.id} className="border-ink/30">
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-[13px] text-ink">{a.title}</CardTitle>
                      <Badge variant="default">待审批</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <pre className="max-h-36 overflow-auto rounded-[6px] border border-hairline bg-soft-cloud p-2.5 text-[11px] text-charcoal">
                      {JSON.stringify(a.payload, null, 2)}
                    </pre>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void decideApproval(a.id, true)}>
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
