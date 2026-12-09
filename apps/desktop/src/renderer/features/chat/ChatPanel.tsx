import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  FolderGit2,
  Pause,
  Pencil,
  Play,
  Plus,
  ShieldAlert,
  User,
  UserCog,
  Users,
  Wrench,
} from "lucide-react";
import { getAgentStatusLabel, type Agent, type Message } from "@nexo/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/input";
import { AgentFormDialog } from "@/features/team/AgentFormDialog";
import { TeamAgentsDialog } from "@/features/team/TeamAgentsDialog";
import { getAgentVisualIdentity, resolveAgentIcon } from "@/lib/agentTheme";
import { cn } from "@/lib/utils";
import { useNexoStore } from "@/stores/useNexoStore";

function AgentRoleIcon({ agent, index = 0 }: { agent?: Agent; index?: number }) {
  const IconComp = resolveAgentIcon(agent?.avatarIcon ?? "bot");
  const identity = agent
    ? getAgentVisualIdentity(agent, index)
    : { meshClass: "oai-mesh-obsidian", artworkHex: "#000000", tag: "" };

  return (
    <div
      className={cn(
        "flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
        identity.meshClass
      )}
    >
      <IconComp className="h-4 w-4 text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.2)]" />
    </div>
  );
}

function renderHighlightedMentions(content: string) {
  const parts = content.split(/(@[\p{L}\p{N}_-]+)/gu);
  return parts.map((part, idx) =>
    part.startsWith("@") ? (
      <span
        key={idx}
        className="inline-flex items-center rounded-[4px] bg-soft-cloud px-1.5 py-0.5 text-[13px] font-medium text-ink"
      >
        {part}
      </span>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

function StatusDot({ status }: { status: Agent["status"] }) {
  const dotClass =
    status === "idle"
      ? "bg-emerald-600 dark:bg-emerald-400"
      : status === "running"
        ? "bg-ink animate-pulse"
        : status === "waiting"
          ? "bg-accent-ember"
          : status === "paused"
            ? "bg-ash"
            : "bg-destructive";
  return <span className={cn("inline-block h-1.5 w-1.5 shrink-0 rounded-full", dotClass)} />;
}

function statusTextColor(status: Agent["status"]): string {
  switch (status) {
    case "idle":
      return "text-graphite";
    case "running":
      return "text-ink";
    case "waiting":
      return "text-accent-ember";
    case "paused":
      return "text-ash";
    case "error":
      return "text-destructive";
  }
}

export function ChatPanel() {
  const {
    teams,
    activeTeamId,
    agents,
    messages,
    pendingApprovals,
    streamingByAgent,
    bannerNotice,
    dismissBanner,
    sendHumanMessage,
    decideApproval,
    selectedAgentId,
    inspectorOpen,
    setSelectedAgentId,
    setInspectorTab,
  } = useNexoStore();

  const team = teams.find((t) => t.id === activeTeamId);
  const [draft, setDraft] = useState("");
  const [showMentionMenu, setShowMentionMenu] = useState(false);
  const [teamAgentsOpen, setTeamAgentsOpen] = useState(false);
  const [agentFormOpen, setAgentFormOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const openCreateAgent = () => {
    setEditingAgent(null);
    setAgentFormOpen(true);
  };

  const openEditAgent = (agent: Agent) => {
    setEditingAgent(agent);
    setAgentFormOpen(true);
  };

  const agentsById = new Map(agents.map((a) => [a.id, a]));
  const streamingList = Object.values(streamingByAgent);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamingList.length]);

  if (!team) {
    return (
      <div className="flex flex-1 items-center justify-center bg-surface-chat text-sm text-steel">
        请选择或创建一个 AI 协作团队
      </div>
    );
  }

  const handleSend = async () => {
    if (!draft.trim()) return;
    const text = draft;
    setDraft("");
    setShowMentionMenu(false);
    await sendHumanMessage(text);
  };

  const handleInsertMention = (agentName: string) => {
    const cleaned = draft.endsWith("@") ? draft.slice(0, -1) : draft;
    setDraft(`${cleaned}@${agentName} `);
    setShowMentionMenu(false);
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-surface-chat">
      {/* Editorial Team Header */}
      <div className="flex items-center justify-between gap-4 border-b border-hairline bg-canvas px-6 py-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[6px] bg-soft-cloud text-ink">
            <Users className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[16px] font-medium tracking-[-0.015em] text-ink">
                {team.name}
              </h1>
              <Badge variant="secondary" className="text-[11px] text-graphite">
                {team.coordinatorMode === "dedicated_chief"
                  ? "Chief 统筹"
                  : team.coordinatorMode === "role_lead"
                    ? "Lead 协调"
                    : "手动 @ 路由"}
              </Badge>
            </div>
            <p className="mt-0.5 truncate text-xs text-steel">
              1 位人类 · {agents.length} 位 Agent · {team.repoPath}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setTeamAgentsOpen(true)}
            title="管理团队 Agent 成员（新增、编辑、删除）"
          >
            <UserCog className="h-3.5 w-3.5" />
            成员管理
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void window.nexo.os.openExternal("vscode", team.repoPath)}
            title="在 VS Code 中打开仓库"
          >
            <FolderGit2 className="h-3.5 w-3.5" />
            打开仓库
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void window.nexo.team.openInNewWindow(team.id)}
            title="在新桌面窗体中打开"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            独立窗体
          </Button>
        </div>
      </div>

      {/* Monochrome Guardrail Notice Band */}
      {bannerNotice && (
        <div className="flex items-center justify-between border-b border-hairline bg-soft-cloud px-6 py-2.5 text-xs font-medium text-ink">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-accent-ember" />
            <span>{bannerNotice}</span>
          </div>
          <Button variant="ghost" size="sm" className="h-6 px-2.5 text-xs" onClick={dismissBanner}>
            关闭
          </Button>
        </div>
      )}

      {/* Message Timeline */}
      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-3xl space-y-6">
          {/* OpenAI Editorial Empty State: Tight Display Type + 6px Story Cards with Gradient Mesh Artwork */}
          {messages.length === 0 && streamingList.length === 0 && (
            <div className="py-3 space-y-7">
              <div className="mx-auto max-w-xl text-center space-y-3.5">
                <p className="text-xs font-medium text-steel">
                  Multi-Agent Collaborative Workspace
                </p>
                <h2 className="text-[30px] font-medium leading-[1.16] tracking-[-0.03em] text-ink">
                  团队已就绪（全部候命 · 零推理消耗）
                </h2>
                <p className="text-[15px] leading-[1.6] tracking-[-0.01em] text-graphite">
                  直接输入目标需求由默认协调者拆解，或使用{" "}
                  <span className="inline-flex items-center rounded-[4px] bg-soft-cloud px-1.5 py-0.5 text-[13px] font-medium text-ink">
                    @角色名
                  </span>{" "}
                  直达指定 Agent。
                </p>
                <div className="pt-2 flex items-center justify-center">
                  <Button
                    variant="default"
                    size="lg"
                    onClick={() => setDraft("开发一个支持多租户的 AI 客户管理系统。")}
                  >
                    填入示例需求：多租户 AI 客户管理系统
                    <ArrowUpRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* OpenAI 6px Story Card Grid — Full-bleed Warm Editorial Mesh Art + Crisp Paper Typography */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-steel">团队角色 · 点击快速 @ 提及</span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-steel">{agents.length} 位成员</span>
                    <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={openCreateAgent}>
                      <Plus className="h-3 w-3" />
                      新增 Agent
                    </Button>
                  </div>
                </div>
                {agents.length > 0 ? (
                  <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                    {agents.map((agent, idx) => {
                      const identity = getAgentVisualIdentity(agent, idx);
                      const IconComp = resolveAgentIcon(agent.avatarIcon);
                      return (
                        <button
                          key={agent.id}
                          type="button"
                          onClick={() => handleInsertMention(agent.name)}
                          className="flex flex-col overflow-hidden rounded-[6px] border border-hairline bg-canvas text-left transition-colors duration-150 hover:border-ink/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                        >
                          {/* Full-bleed gradient mesh artwork (only chromatic register in the shell) */}
                          <div
                            className={cn(
                              "relative flex h-[88px] w-full items-start justify-between p-3.5",
                              identity.meshClass
                            )}
                          >
                            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/18 backdrop-blur-[2px]">
                              <IconComp className="h-4 w-4 text-white" />
                            </span>
                            {agent.isCoordinator && (
                              <span className="rounded-full bg-black/30 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-[2px]">
                                {agent.role === "chief" ? "Chief" : "Lead"}
                              </span>
                            )}
                          </div>

                          {/* Paper-clean editorial metadata underneath */}
                          <div className="flex flex-1 flex-col justify-between p-3.5 space-y-1.5">
                            <div className="text-[11px] font-medium leading-none text-steel">
                              {agent.runtime === "claude" ? "Claude Code" : "Codex"}
                            </div>
                            <div className="text-[15px] font-medium leading-snug tracking-[-0.01em] text-ink">
                              {agent.name}
                            </div>
                            <div className="text-xs leading-snug text-graphite">
                              {identity.tag}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-[6px] border border-hairline bg-soft-cloud/60 px-4 py-8 text-center text-xs text-steel">
                    当前团队尚未配置 Agent，请点击右上角「新增 Agent」或「成员管理」添加团队成员。
                  </div>
                )}
              </div>
            </div>
          )}

          {messages.map((msg) => (
            <MessageRow
              key={msg.id}
              message={msg}
              agent={msg.senderAgentId ? agentsById.get(msg.senderAgentId) : undefined}
            />
          ))}

          {/* Live Streaming Bubbles */}
          {streamingList.map((stream) => {
            const agent = agentsById.get(stream.agentId);
            if (!agent) return null;
            return (
              <div key={stream.runId} className="flex items-start gap-3.5">
                <AgentRoleIcon agent={agent} />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-medium text-ink">{agent.name}</span>
                    <span className="text-xs text-steel">
                      {agent.runtime === "claude" ? "Claude Code" : "Codex"}
                    </span>
                    <Badge variant="secondary" className="text-[10px]">
                      实时生成中…
                    </Badge>
                  </div>
                  <div className="rounded-[6px] border border-ink/25 bg-canvas px-4 py-3.5 text-[15px] leading-[1.65] tracking-[-0.01em] text-charcoal">
                    {stream.thinking && (
                      <p className="mb-2.5 rounded-[4px] bg-soft-cloud px-3 py-2 text-xs text-steel">
                        {stream.thinking}
                      </p>
                    )}
                    <p className="whitespace-pre-wrap">
                      {renderHighlightedMentions(stream.text || "正在思考并调用工具…")}
                    </p>
                    {stream.toolSteps.length > 0 && (
                      <div className="mt-3 space-y-1.5 border-t border-hairline pt-2.5">
                        {stream.toolSteps.map((step) => (
                          <div key={step.callId} className="flex items-center gap-2 text-xs text-steel">
                            <Wrench className="h-3 w-3 shrink-0 text-graphite" />
                            <span className="rounded-[4px] bg-soft-cloud px-1.5 py-0.5 text-[11px] font-medium text-ink">
                              {step.toolName}
                            </span>
                            <span className="truncate">{step.argsSummary}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          {/* Inline Approval Cards */}
          {pendingApprovals.map((approval) => {
            const agent = agentsById.get(approval.agentId);
            return (
              <div
                key={approval.id}
                className="rounded-[6px] border border-ink/25 bg-canvas p-5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-ink">
                    <ShieldAlert className="h-4 w-4 text-accent-ember" />
                    <span>高危操作待审批 · {agent?.name ?? "Agent"}</span>
                  </div>
                  <Badge variant="default">等待审批</Badge>
                </div>
                <p className="text-sm font-medium text-ink">{approval.title}</p>
                <pre className="overflow-x-auto rounded-[6px] border border-hairline bg-soft-cloud p-3 text-xs text-charcoal">
                  {JSON.stringify(approval.payload, null, 2)}
                </pre>
                <div className="flex items-center gap-2 pt-1">
                  <Button size="sm" onClick={() => void decideApproval(approval.id, true)}>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    批准继续
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => void decideApproval(approval.id, false, "人类在群聊中拒绝执行")}
                  >
                    拒绝操作
                  </Button>
                </div>
              </div>
            );
          })}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* Bottom Live Agent Status Roster — Quiet Hairline Rows */}
      <div className="border-t border-hairline bg-canvas px-6 py-2.5">
        <div className="mx-auto max-w-3xl space-y-0.5">
          {agents.map((agent) => {
            const isInspected = inspectorOpen && selectedAgentId === agent.id;
            return (
              <div
                key={agent.id}
                onClick={() => {
                  setSelectedAgentId(agent.id);
                  setInspectorTab("diff");
                }}
                className={cn(
                  "group flex cursor-pointer items-center justify-between rounded-[6px] px-3 py-1.5 transition-colors duration-150",
                  isInspected ? "bg-soft-cloud" : "hover:bg-soft-cloud/70"
                )}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <StatusDot status={agent.status} />
                  <span className="text-[13px] font-medium text-ink">{agent.name}</span>
                  {agent.isCoordinator && (
                    <Badge variant="code" className="text-[10px]">
                      {agent.role === "chief" ? "Chief" : "Lead"}
                    </Badge>
                  )}
                  <span className="text-xs text-steel">
                    {agent.runtime === "claude" ? "Claude Code" : "Codex"}
                  </span>
                  {(agent.queueDepth ?? 0) > 0 && (
                    <span className="text-[11px] text-steel">· 排队 {agent.queueDepth}</span>
                  )}
                </div>

                <div className="flex items-center gap-2.5">
                  <div className="hidden items-center gap-1 group-hover:flex">
                    <button
                      className="flex h-6 w-6 items-center justify-center rounded-full bg-canvas text-ink transition-colors hover:bg-hairline cursor-pointer"
                      title="编辑 Agent"
                      aria-label={`编辑 ${agent.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditAgent(agent);
                      }}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    {agent.status === "paused" ? (
                      <button
                        className="flex h-6 w-6 items-center justify-center rounded-full bg-canvas text-ink transition-colors hover:bg-hairline cursor-pointer"
                        title="恢复 Agent"
                        onClick={(e) => {
                          e.stopPropagation();
                          void window.nexo.agent.resume(agent.id);
                        }}
                      >
                        <Play className="h-3 w-3" />
                      </button>
                    ) : (
                      <button
                        className="flex h-6 w-6 items-center justify-center rounded-full bg-canvas text-ink transition-colors hover:bg-hairline cursor-pointer"
                        title="暂停 Agent"
                        onClick={(e) => {
                          e.stopPropagation();
                          void window.nexo.agent.pause(agent.id);
                        }}
                      >
                        <Pause className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                  <span className={cn("text-xs font-medium", statusTextColor(agent.status))}>
                    {getAgentStatusLabel(agent)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* OpenAI Signature Floating Search-Pill Composer */}
      <div className="relative border-t border-hairline bg-canvas px-6 py-4">
        <div className="relative mx-auto max-w-3xl">
          {showMentionMenu && (
            <div className="absolute bottom-full left-0 mb-2.5 w-72 rounded-[6px] border border-hairline bg-popover p-1.5 text-popover-foreground shadow-modal">
              <div className="px-2.5 py-1.5 text-[11px] font-medium text-steel">直达指定 Agent</div>
              <div className="space-y-0.5">
                {agents.map((a, idx) => {
                  const identity = getAgentVisualIdentity(a, idx);
                  return (
                    <button
                      key={a.id}
                      onClick={() => handleInsertMention(a.name)}
                      className="flex w-full items-center justify-between rounded-[4px] px-2.5 py-2 text-xs font-medium text-ink transition-colors hover:bg-soft-cloud cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <span className={cn("h-2.5 w-2.5 rounded-full", identity.meshClass)} />
                        <span>@{a.name}</span>
                      </span>
                      <span className="text-[11px] text-steel">
                        {a.runtime === "claude" ? "Claude Code" : "Codex"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-end gap-2.5 rounded-[28px] border border-hairline bg-surface-input px-4 py-2 shadow-lift transition-shadow duration-150 focus-within:ring-2 focus-within:ring-focus-ring">
            <Textarea
              value={draft}
              rows={2}
              className="border-0 bg-transparent px-1 py-1.5 text-[15px] leading-[1.5] shadow-none focus-visible:ring-0"
              placeholder="输入需求目标（未 @ 时自动交由默认协调者拆解，输入 @ 可直达任意 Agent）..."
              onChange={(e) => {
                const val = e.target.value;
                setDraft(val);
                setShowMentionMenu(val.endsWith("@"));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />
            <Button
              size="default"
              className="h-9 shrink-0 px-4"
              onClick={() => void handleSend()}
              disabled={!draft.trim()}
            >
              <ArrowUp className="h-3.5 w-3.5" />
              发送
            </Button>
          </div>
        </div>
      </div>

      <TeamAgentsDialog
        open={teamAgentsOpen}
        onOpenChange={setTeamAgentsOpen}
        onAddAgent={openCreateAgent}
        onEditAgent={openEditAgent}
      />

      <AgentFormDialog
        open={agentFormOpen}
        onOpenChange={setAgentFormOpen}
        teamId={team.id}
        agent={editingAgent}
      />
    </div>
  );
}

function MessageRow({ message, agent }: { message: Message; agent?: Agent }) {
  if (message.senderType === "system") {
    return (
      <div className="rounded-[6px] border border-hairline bg-soft-cloud/60 px-4 py-2.5 text-xs text-graphite">
        {message.content}
      </div>
    );
  }

  if (message.senderType === "human") {
    return (
      <div className="flex items-start gap-3.5">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <User className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="text-[13px] font-medium text-ink">用户</div>
          <div className="rounded-[6px] bg-soft-cloud px-4 py-3 text-[15px] leading-[1.6] tracking-[-0.01em] text-ink whitespace-pre-wrap">
            {renderHighlightedMentions(message.content)}
          </div>
        </div>
      </div>
    );
  }

  const toolSteps = message.metadata.toolSteps ?? [];

  return (
    <div className="flex items-start gap-3.5">
      <AgentRoleIcon agent={agent} />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-medium text-ink">{agent?.name ?? "Agent"}</span>
          <span className="text-xs text-steel">
            {agent?.runtime === "claude" ? "Claude Code" : "Codex"}
          </span>
          {agent?.isCoordinator && (
            <Badge variant="code" className="text-[10px]">
              {agent.role === "chief" ? "Chief" : "Lead"}
            </Badge>
          )}
        </div>

        <div className="rounded-[6px] border border-hairline bg-canvas px-4 py-3.5 text-[15px] leading-[1.65] tracking-[-0.01em] text-charcoal">
          <p className="whitespace-pre-wrap">{renderHighlightedMentions(message.content)}</p>

          {toolSteps.length > 0 && (
            <Collapsible className="mt-3 border-t border-hairline pt-2.5">
              <CollapsibleTrigger className="flex items-center gap-1.5 text-xs font-medium text-steel transition-colors hover:text-ink cursor-pointer">
                <ChevronDown className="h-3.5 w-3.5" />
                <span>查看 {toolSteps.length} 步工具调用详情</span>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2.5 space-y-2">
                {toolSteps.map((step) => (
                  <div
                    key={step.callId}
                    className="rounded-[6px] border border-hairline bg-soft-cloud/60 px-3 py-2 text-xs text-graphite"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-[4px] bg-canvas px-1.5 py-0.5 text-[11px] font-medium text-ink border border-hairline">
                        {step.toolName}
                      </span>
                      <Badge variant={step.ok === false ? "destructive" : "outline"} className="text-[10px]">
                        {step.ok === false ? "失败" : "成功"}
                      </Badge>
                    </div>
                    <p className="mt-1.5 truncate text-[11px] text-charcoal">{step.argsSummary}</p>
                    {step.outputSummary && (
                      <p className="mt-0.5 text-[11px] text-steel">{step.outputSummary}</p>
                    )}
                  </div>
                ))}
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      </div>
    </div>
  );
}
