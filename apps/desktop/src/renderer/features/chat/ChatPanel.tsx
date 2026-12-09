import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Bug,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Code2,
  Crown,
  ExternalLink,
  FolderGit2,
  Network,
  Pause,
  Play,
  Send,
  ShieldAlert,
  User,
  Users,
  Wrench,
} from "lucide-react";
import { getAgentStatusLabel, type Agent, type Message } from "@nexo/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useNexoStore } from "@/stores/useNexoStore";

function AgentRoleIcon({ icon, color }: { icon: string; color: string }) {
  const IconComp =
    icon === "clipboard-list"
      ? ClipboardList
      : icon === "network"
        ? Network
        : icon === "code-2"
          ? Code2
          : icon === "bug"
            ? Bug
            : icon === "crown"
              ? Crown
              : Bot;

  return (
    <div
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border"
      style={{
        backgroundColor: `${color}18`,
        borderColor: `${color}38`,
        color,
      }}
    >
      <IconComp className="h-4 w-4" />
    </div>
  );
}

function renderHighlightedMentions(content: string) {
  const parts = content.split(/(@[\p{L}\p{N}_-]+)/gu);
  return parts.map((part, idx) =>
    part.startsWith("@") ? (
      <span key={idx} className="font-medium text-amber-600 dark:text-amber-300">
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
      ? "bg-emerald-500"
      : status === "running"
        ? "bg-blue-500 animate-pulse"
        : status === "waiting"
          ? "bg-amber-500"
          : status === "paused"
            ? "bg-zinc-500"
            : "bg-red-500";
  return <span className={cn("inline-block h-2 w-2 rounded-full", dotClass)} />;
}

function statusTextColor(status: Agent["status"]): string {
  switch (status) {
    case "idle":
      return "text-emerald-600 dark:text-emerald-400";
    case "running":
      return "text-blue-600 dark:text-blue-400";
    case "waiting":
      return "text-amber-600 dark:text-amber-400";
    case "paused":
      return "text-muted-foreground";
    case "error":
      return "text-red-600 dark:text-red-400";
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
    setSelectedAgentId,
    setInspectorTab,
  } = useNexoStore();

  const team = teams.find((t) => t.id === activeTeamId);
  const [draft, setDraft] = useState("");
  const [showMentionMenu, setShowMentionMenu] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const agentsById = new Map(agents.map((a) => [a.id, a]));
  const streamingList = Object.values(streamingByAgent);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamingList.length]);

  if (!team) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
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
    <div className="flex h-full flex-1 flex-col bg-surface-chat">
      {/* Header matching screenshot */}
      <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
            <Users className="h-4.5 w-4.5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold text-foreground">{team.name}</h1>
              <Badge variant="outline" className="text-[10px] font-normal">
                {team.coordinatorMode === "dedicated_chief"
                  ? "Chief 统筹"
                  : team.coordinatorMode === "role_lead"
                    ? "Lead 协调"
                    : "手动 @ 路由"}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              1 位人类 · {agents.length} 位 Agent · {team.repoPath}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void window.nexo.os.openExternal("vscode", team.repoPath)}
            title="在 VS Code 中打开仓库"
          >
            <FolderGit2 className="h-3.5 w-3.5" />
            打开仓库
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void window.nexo.team.openInNewWindow(team.id)}
            title="在新桌面窗体中打开"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            独立窗体
          </Button>
        </div>
      </div>

      {/* Guardrail / Warning Banner */}
      {bannerNotice && (
        <div className="flex items-center justify-between border-b border-amber-500/30 bg-amber-500/10 px-5 py-2 text-xs text-amber-700 dark:text-amber-300">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{bannerNotice}</span>
          </div>
          <Button variant="ghost" size="sm" className="h-6 text-amber-700 dark:text-amber-200" onClick={dismissBanner}>
            关闭
          </Button>
        </div>
      )}

      {/* Message Timeline */}
      <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
        {messages.length === 0 && streamingList.length === 0 && (
          <div className="mx-auto my-12 max-w-md rounded-xl border border-dashed border-border bg-card p-6 text-center">
            <p className="text-sm font-medium text-foreground">团队已就绪（全部候命 · 零推理消耗）</p>
            <p className="mt-1.5 text-xs text-muted-foreground">
              直接输入目标需求由默认协调者拆解，或使用 <span className="text-amber-600 dark:text-amber-300">@角色名</span> 直达指定 Agent。
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={() => setDraft("开发一个支持多租户的 AI 客户管理系统。")}
            >
              填入示例需求：多租户 AI 客户管理系统
            </Button>
          </div>
        )}

        {messages.map((msg) => (
          <MessageRow key={msg.id} message={msg} agent={msg.senderAgentId ? agentsById.get(msg.senderAgentId) : undefined} />
        ))}

        {/* Live streaming bubbles */}
        {streamingList.map((stream) => {
          const agent = agentsById.get(stream.agentId);
          if (!agent) return null;
          return (
            <div key={stream.runId} className="flex items-start gap-3">
              <AgentRoleIcon icon={agent.avatarIcon} color={agent.accentColor} />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{agent.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {agent.runtime === "claude" ? "Claude Code" : "Codex"}
                  </span>
                  <Badge variant="info" className="text-[10px]">
                    实时生成中…
                  </Badge>
                </div>
                <div className="rounded-lg border border-blue-500/30 bg-surface-bubble px-3.5 py-2.5 text-sm text-foreground">
                  {stream.thinking && (
                    <p className="mb-2 text-xs italic text-muted-foreground">{stream.thinking}</p>
                  )}
                  <p className="whitespace-pre-wrap leading-relaxed">
                    {renderHighlightedMentions(stream.text || "正在思考并调用工具…")}
                  </p>
                  {stream.toolSteps.length > 0 && (
                    <div className="mt-2.5 space-y-1 border-t border-border/60 pt-2">
                      {stream.toolSteps.map((step) => (
                        <div key={step.callId} className="flex items-center gap-2 text-[11px] text-muted-foreground">
                          <Wrench className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                          <span className="font-mono text-foreground">{step.toolName}</span>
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
              className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-4 space-y-2.5"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300 text-xs font-semibold">
                  <ShieldAlert className="h-4 w-4" />
                  <span>高危操作待审批 · {agent?.name ?? "Agent"}</span>
                </div>
                <Badge variant="warning">等待审批</Badge>
              </div>
              <p className="text-sm text-foreground">{approval.title}</p>
              <pre className="overflow-x-auto rounded-md border border-border/60 bg-surface-code p-2.5 text-[11px] text-foreground/90">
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

      {/* Bottom Live Agent Status Roster (faithful to screenshot!) */}
      <div className="border-t border-border bg-surface-panel px-5 py-3">
        <div className="space-y-1.5">
          {agents.map((agent) => (
            <div
              key={agent.id}
              onClick={() => {
                setSelectedAgentId(agent.id);
                setInspectorTab("diff");
              }}
              className="group flex cursor-pointer items-center justify-between rounded-md px-2 py-1 transition-colors hover:bg-accent/60"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <StatusDot status={agent.status} />
                <span className="text-xs font-medium text-foreground">{agent.name}</span>
                {agent.isCoordinator && (
                  <Badge variant="outline" className="h-4 px-1 text-[10px] text-amber-700 dark:text-amber-300 border-amber-500/30">
                    {agent.role === "chief" ? "Chief" : "Lead"}
                  </Badge>
                )}
                <span className="text-xs text-muted-foreground">
                  {agent.runtime === "claude" ? "Claude Code" : "Codex"}
                </span>
                {(agent.queueDepth ?? 0) > 0 && (
                  <span className="text-[10px] text-muted-foreground">· 排队 {agent.queueDepth}</span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <div className="hidden items-center gap-1 group-hover:flex">
                  {agent.status === "paused" ? (
                    <button
                      className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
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
                      className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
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
          ))}
        </div>
      </div>

      {/* Message Input Bar with @mention quick picker */}
      <div className="relative border-t border-border bg-surface-chat px-5 py-3">
        {showMentionMenu && (
          <div className="absolute bottom-full left-5 mb-2 w-64 rounded-lg border border-border bg-popover text-popover-foreground p-1.5 shadow-xl">
            <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">直达指定 Agent</div>
            {agents.map((a) => (
              <button
                key={a.id}
                onClick={() => handleInsertMention(a.name)}
                className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs text-foreground hover:bg-accent cursor-pointer"
              >
                <span>@{a.name}</span>
                <span className="text-[10px] text-muted-foreground">
                  {a.runtime === "claude" ? "Claude Code" : "Codex"}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="flex items-end gap-2">
          <Textarea
            value={draft}
            rows={2}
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
          <Button className="h-11 px-4" onClick={() => void handleSend()} disabled={!draft.trim()}>
            <Send className="h-4 w-4" />
            发送
          </Button>
        </div>
      </div>
    </div>
  );
}

function MessageRow({ message, agent }: { message: Message; agent?: Agent }) {
  if (message.senderType === "system") {
    return (
      <div className="rounded-md border border-border/70 bg-muted px-3.5 py-2 text-xs text-foreground/85">
        {message.content}
      </div>
    );
  }

  if (message.senderType === "human") {
    return (
      <div className="flex items-start gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-secondary text-foreground">
          <User className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="text-sm font-medium text-foreground">用户</div>
          <div className="rounded-lg border border-border/80 bg-surface-bubble px-3.5 py-2.5 text-sm text-foreground leading-relaxed whitespace-pre-wrap">
            {renderHighlightedMentions(message.content)}
          </div>
        </div>
      </div>
    );
  }

  const toolSteps = message.metadata.toolSteps ?? [];

  return (
    <div className="flex items-start gap-3">
      <AgentRoleIcon
        icon={agent?.avatarIcon ?? "bot"}
        color={agent?.accentColor ?? "#22c55e"}
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-foreground">{agent?.name ?? "Agent"}</span>
          <span className="text-xs text-muted-foreground">
            {agent?.runtime === "claude" ? "Claude Code" : "Codex"}
          </span>
          {agent?.isCoordinator && (
            <Badge variant="outline" className="h-4 px-1 text-[10px] text-amber-700 dark:text-amber-300 border-amber-500/30">
              {agent.role === "chief" ? "Chief" : "Lead"}
            </Badge>
          )}
        </div>

        <div className="rounded-lg border border-border/80 bg-surface-bubble px-3.5 py-2.5 text-sm text-foreground leading-relaxed">
          <p className="whitespace-pre-wrap">{renderHighlightedMentions(message.content)}</p>

          {toolSteps.length > 0 && (
            <Collapsible className="mt-2.5 border-t border-border/60 pt-2">
              <CollapsibleTrigger className="flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer">
                <ChevronDown className="h-3.5 w-3.5" />
                <span>查看 {toolSteps.length} 步工具调用详情</span>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2 space-y-1.5">
                {toolSteps.map((step) => (
                  <div
                    key={step.callId}
                    className="rounded-md border border-border/60 bg-surface-code px-2.5 py-1.5 text-[11px] text-muted-foreground"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-foreground">{step.toolName}</span>
                      <span className={step.ok === false ? "text-red-600 dark:text-red-400" : "text-emerald-600 dark:text-emerald-400"}>
                        {step.ok === false ? "失败" : "成功"}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate">{step.argsSummary}</p>
                    {step.outputSummary && (
                      <p className="mt-0.5 text-muted-foreground/80">{step.outputSummary}</p>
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
