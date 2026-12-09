import React, { useEffect, useState } from "react";
import { Brain, FolderOpen, GitBranch, ListTodo, RefreshCw, ShieldAlert, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
    decideApproval,
    activeTeamId,
    selectTeam,
  } = useNexoStore();

  const [diffState, setDiffState] = useState<{
    branch: string | null;
    diff: string;
    changedFiles: string[];
  } | null>(null);

  const selectedAgent = agents.find((a) => a.id === selectedAgentId) ?? agents[0];
  const agentsById = new Map(agents.map((a) => [a.id, a]));

  useEffect(() => {
    if (!inspectorOpen || inspectorTab !== "diff" || !selectedAgent) return;
    void window.nexo.workspace.getDiff(selectedAgent.id).then(setDiffState);
  }, [inspectorOpen, inspectorTab, selectedAgent?.id]);

  if (!inspectorOpen) return null;

  return (
    <aside className="flex h-full w-96 shrink-0 flex-col border-l border-border bg-surface-panel">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <span className="text-xs font-semibold text-foreground">工作区详情</span>
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setInspectorOpen(false)}>
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5">
        <Tabs value={inspectorTab} onValueChange={(v) => setInspectorTab(v as typeof inspectorTab)}>
          <TabsList className="w-full justify-between">
            <TabsTrigger value="tasks" className="flex-1 gap-1">
              <ListTodo className="h-3 w-3" />
              任务 ({tasks.length})
            </TabsTrigger>
            <TabsTrigger value="diff" className="flex-1 gap-1">
              <GitBranch className="h-3 w-3" />
              工作区
            </TabsTrigger>
            <TabsTrigger value="memory" className="flex-1 gap-1">
              <Brain className="h-3 w-3" />
              记忆 ({memories.length})
            </TabsTrigger>
            <TabsTrigger value="approvals" className="flex-1 gap-1">
              <ShieldAlert className="h-3 w-3" />
              审批 ({pendingApprovals.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="tasks" className="space-y-2.5">
            {tasks.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">暂无任务流转记录</p>
            ) : (
              tasks.map((task) => {
                const assignee = agentsById.get(task.assigneeAgentId);
                return (
                  <Card key={task.id}>
                    <CardHeader className="pb-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle className="text-xs truncate">{task.title}</CardTitle>
                        <Badge
                          variant={
                            task.status === "completed"
                              ? "success"
                              : task.status === "in_progress"
                                ? "info"
                                : "outline"
                          }
                        >
                          {task.status}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-1 text-[11px] text-muted-foreground">
                      <div>
                        承接人：<span className="text-foreground">{assignee?.name ?? task.assigneeAgentId}</span> · Hop #
                        {task.hopCount}
                      </div>
                      {task.outputBranch && <div className="font-mono text-muted-foreground">分支：{task.outputBranch}</div>}
                      {task.resultSummary && <p className="text-foreground/90">{task.resultSummary}</p>}
                    </CardContent>
                  </Card>
                );
              })
            )}
          </TabsContent>

          <TabsContent value="diff" className="space-y-3">
            {selectedAgent ? (
              <>
                <Card>
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between">
                      <CardTitle className="text-xs">{selectedAgent.name} · Worktree</CardTitle>
                      <Badge variant="outline">{selectedAgent.accessMode}</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-2 text-[11px]">
                    <div className="text-muted-foreground break-all">
                      路径：{selectedAgent.worktreePath ?? "未绑定"}
                    </div>
                    <div className="font-mono text-foreground/90">
                      分支：{diffState?.branch ?? selectedAgent.worktreeBranch ?? "main"}
                    </div>
                    <div className="space-y-1 pt-1">
                      <label className="text-[11px] font-medium text-foreground/85">
                        模型供应商（{selectedAgent.runtime === "claude" ? "Claude Code" : "Codex"}）
                      </label>
                      <select
                        value={selectedAgent.providerId ?? "cc-switch:active"}
                        onChange={(e) => void updateAgentProvider(selectedAgent.id, e.target.value)}
                        className="h-7 w-full rounded-md border border-input bg-surface-input px-2 text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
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
                    <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-surface-input px-2.5 py-2">
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-foreground">允许引擎原生 Subagent</div>
                        <div className="text-[10px] text-muted-foreground">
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
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {selectedAgent.worktreePath && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              void window.nexo.os.openExternal("vscode", selectedAgent.worktreePath!)
                            }
                          >
                            <FolderOpen className="h-3 w-3" />
                            VS Code
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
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
                        <RefreshCw className="h-3 w-3" />
                        重置会话
                      </Button>
                    </div>
                  </CardContent>
                </Card>

                <div className="rounded-lg border border-border bg-surface-code p-3">
                  <div className="mb-2 text-[11px] font-medium text-foreground/85">
                    变更文件（{diffState?.changedFiles.length ?? 0}）
                  </div>
                  {diffState?.diff ? (
                    <pre className="max-h-72 overflow-auto font-mono text-[10px] text-foreground/90 whitespace-pre-wrap">
                      {diffState.diff}
                    </pre>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">当前工作区干净，暂无未合入 Diff。</p>
                  )}
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">请点击底部状态栏选择 Agent</p>
            )}
          </TabsContent>

          <TabsContent value="memory" className="space-y-2.5">
            {memories.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                暂无共享记忆（架构师、PM 等沉淀的共识将在此跨引擎共享）
              </p>
            ) : (
              memories.map((mem) => (
                <Card key={mem.id}>
                  <CardHeader className="pb-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-xs">{mem.title}</CardTitle>
                      <button
                        className="text-muted-foreground hover:text-red-500 cursor-pointer"
                        onClick={async () => {
                          await window.nexo.memory.delete(mem.id);
                          if (activeTeamId) await selectTeam(activeTeamId);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-1.5 text-xs text-foreground/90">
                    <Badge variant="outline" className="text-[10px]">
                      {mem.category} · v{mem.version}
                    </Badge>
                    <p className="leading-relaxed">{mem.content}</p>
                  </CardContent>
                </Card>
              ))
            )}
          </TabsContent>

          <TabsContent value="approvals" className="space-y-2.5">
            {pendingApprovals.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">当前无待处理审批</p>
            ) : (
              pendingApprovals.map((a) => (
                <Card key={a.id} className="border-amber-500/30">
                  <CardHeader className="pb-1.5">
                    <CardTitle className="text-xs text-amber-700 dark:text-amber-300">{a.title}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    <pre className="max-h-32 overflow-auto rounded border border-border/60 bg-surface-code p-2 text-[10px] text-foreground/90">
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
        </Tabs>
      </div>
    </aside>
  );
}
