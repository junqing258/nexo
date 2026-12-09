import React, { useState } from "react";
import { AlertCircle, Crown, Pencil, Plus, Trash2 } from "lucide-react";
import { getAgentStatusLabel, type Agent, type CoordinatorMode } from "@nexo/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatIpcError, getAgentVisualIdentity, resolveAgentIcon } from "@/lib/agentTheme";
import { cn } from "@/lib/utils";
import { useNexoStore } from "@/stores/useNexoStore";

interface TeamAgentsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAddAgent: () => void;
  onEditAgent: (agent: Agent) => void;
}

const COORDINATOR_MODES: Array<{ value: CoordinatorMode; label: string }> = [
  { value: "role_lead", label: "Lead 角色兼任" },
  { value: "dedicated_chief", label: "独立 Chief 统筹" },
  { value: "manual_only", label: "纯手动 @ 路由" },
];

export function TeamAgentsDialog({ open, onOpenChange, onAddAgent, onEditAgent }: TeamAgentsDialogProps) {
  const { teams, activeTeamId, agents, updateAgent, deleteAgent, updateTeam } = useNexoStore();
  const team = teams.find((t) => t.id === activeTeamId);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!team) return null;

  const handleSetCoordinator = async (agentId: string) => {
    setBusyId(agentId);
    setErrorMsg(null);
    try {
      await updateAgent(agentId, { isCoordinator: true });
    } catch (err) {
      setErrorMsg(formatIpcError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (agentId: string) => {
    setBusyId(agentId);
    setErrorMsg(null);
    try {
      await deleteAgent(agentId);
      setConfirmDeleteId(null);
    } catch (err) {
      setErrorMsg(formatIpcError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleModeChange = async (mode: CoordinatorMode) => {
    setErrorMsg(null);
    try {
      await updateTeam(team.id, { coordinatorMode: mode });
    } catch (err) {
      setErrorMsg(formatIpcError(err));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setConfirmDeleteId(null);
          setErrorMsg(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{team.name} · Agent 成员管理</DialogTitle>
          <DialogDescription>
            当前共 {agents.length} 位 Agent · 仓库路径：{team.repoPath}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {errorMsg && (
            <div className="flex items-center gap-2 rounded-[6px] border border-destructive/30 bg-soft-cloud px-3.5 py-2.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Coordinator mode + Add Agent bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-hairline bg-soft-cloud px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs font-medium text-steel">协调模式</span>
              {COORDINATOR_MODES.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => void handleModeChange(opt.value)}
                  className={cn(
                    "rounded-full px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                    team.coordinatorMode === opt.value
                      ? "bg-primary text-primary-foreground"
                      : "bg-canvas text-graphite hover:text-ink"
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <Button size="sm" onClick={onAddAgent}>
              <Plus className="h-3.5 w-3.5" />
              新增 Agent
            </Button>
          </div>

          {/* Agent list */}
          {agents.length === 0 ? (
            <div className="rounded-[6px] border border-hairline bg-soft-cloud/60 px-4 py-10 text-center space-y-3">
              <p className="text-xs text-steel">当前团队暂无 Agent 成员，点击下方按钮添加第一位协作 Agent。</p>
              <Button size="sm" onClick={onAddAgent}>
                <Plus className="h-3.5 w-3.5" />
                新增 Agent
              </Button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {agents.map((agent, idx) => {
                const IconComp = resolveAgentIcon(agent.avatarIcon);
                const identity = getAgentVisualIdentity(agent, idx);
                const isConfirming = confirmDeleteId === agent.id;
                const isBusy = busyId === agent.id;

                return (
                  <Card key={agent.id}>
                    <CardContent className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <div
                            className={cn(
                              "flex h-9 w-9 shrink-0 items-center justify-center rounded-full",
                              identity.meshClass
                            )}
                          >
                            <IconComp className="h-4 w-4 text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.2)]" />
                          </div>

                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-medium text-ink">{agent.name}</span>
                              <Badge variant="code" className="text-[10px]">
                                @{agent.role}
                              </Badge>
                              {agent.isCoordinator && (
                                <Badge variant="default" className="text-[10px]">
                                  {agent.role === "chief" ? "Chief" : "默认协调者"}
                                </Badge>
                              )}
                              <Badge variant="secondary" className="text-[10px]">
                                {agent.runtime === "claude" ? "Claude Code" : "Codex"}
                              </Badge>
                              <Badge variant="outline" className="text-[10px]">
                                {agent.accessMode === "read_write" ? "独立 Worktree" : "只读"}
                              </Badge>
                              <span className="text-[11px] text-steel">{getAgentStatusLabel(agent)}</span>
                            </div>

                            <p className="line-clamp-2 text-xs leading-relaxed text-graphite">
                              {agent.systemPrompt}
                            </p>

                            {(agent.skills.length > 0 || agent.model) && (
                              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                {agent.model && (
                                  <span className="rounded-[4px] bg-soft-cloud px-1.5 py-0.5 text-[10px] text-charcoal">
                                    模型：{agent.model}
                                  </span>
                                )}
                                {agent.skills.map((skill) => (
                                  <span
                                    key={skill}
                                    className="rounded-[4px] bg-soft-cloud px-1.5 py-0.5 text-[10px] text-steel"
                                  >
                                    {skill}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {!agent.isCoordinator && team.coordinatorMode !== "manual_only" && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2.5 text-xs"
                              disabled={isBusy}
                              onClick={() => void handleSetCoordinator(agent.id)}
                              title="设为团队默认协调者"
                            >
                              <Crown className="h-3 w-3" />
                              设为协调者
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-7 px-2.5 text-xs"
                            disabled={isBusy}
                            onClick={() => onEditAgent(agent)}
                          >
                            <Pencil className="h-3 w-3" />
                            编辑
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-steel hover:text-destructive"
                            disabled={isBusy}
                            title={`删除 ${agent.name}`}
                            aria-label={`删除 ${agent.name}`}
                            onClick={() => setConfirmDeleteId(isConfirming ? null : agent.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>

                      {isConfirming && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-destructive/30 bg-soft-cloud px-3 py-2 text-xs">
                          <span className="text-charcoal">
                            确认删除「{agent.name}」？
                            {agent.accessMode === "read_write" ? "其独立 Git Worktree 将被清理，" : ""}
                            {agent.isCoordinator ? "当前默认协调者将被清空，" : ""}
                            历史群聊消息会保留。
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="secondary"
                              className="h-7 px-2.5 text-xs"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              取消
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              className="h-7 px-2.5 text-xs"
                              disabled={isBusy}
                              onClick={() => void handleDelete(agent.id)}
                            >
                              {isBusy ? "删除中..." : "确认删除"}
                            </Button>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
