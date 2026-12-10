import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  EyeOff,
  History,
  Lock,
  LockOpen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { MemoryCategory, MemoryEntry, MemoryHistoryDetail, MemoryRevision } from "@nexo/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useNexoStore } from "@/stores/useNexoStore";
import { MemoryDiffView } from "./MemoryDiffView";
import {
  MEMORY_CATEGORY_LABELS,
  MEMORY_CATEGORY_LIST,
  MemoryFormDialog,
  type MemoryFormMode,
} from "./MemoryFormDialog";

type TrustFilter = "all" | "ai_unverified" | "verified" | "locked";

export function MemoryPanel() {
  const {
    teams,
    activeTeamId,
    agents,
    memories,
    pendingMemoryRevisions,
    focusedMemoryId,
    memorySubTab,
    setFocusedMemoryId,
    setMemorySubTab,
    createMemory,
    updateMemory,
    verifyMemory,
    setMemoryStatus,
    setMemoryFlags,
    rollbackMemory,
    approveMemoryRevision,
    rejectMemoryRevision,
    deleteMemory,
    updateTeam,
  } = useNexoStore();

  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategory | "all">("all");
  const [trustFilter, setTrustFilter] = useState<TrustFilter>("all");
  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<MemoryFormMode | null>(null);
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [historyCache, setHistoryCache] = useState<Record<string, MemoryHistoryDetail>>({});
  const [loadingHistoryId, setLoadingHistoryId] = useState<string | null>(null);
  const [diffRevisionId, setDiffRevisionId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [rejectingRevId, setRejectingRevId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const activeTeam = teams.find((t) => t.id === activeTeamId);
  const agentsById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const memoriesById = useMemo(() => new Map(memories.map((m) => [m.id, m])), [memories]);

  const activeMemories = useMemo(() => memories.filter((m) => m.status === "active"), [memories]);
  const disabledMemories = useMemo(() => memories.filter((m) => m.status !== "active"), [memories]);
  const unverifiedCount = useMemo(
    () => activeMemories.filter((m) => m.trustLevel === "ai_unverified").length,
    [activeMemories]
  );

  useEffect(() => {
    if (!focusedMemoryId) return;
    const target = memoriesById.get(focusedMemoryId);
    if (target) {
      setMemorySubTab(target.status === "active" ? "active" : "disabled");
    }
    const timer = window.setTimeout(() => {
      cardRefs.current[focusedMemoryId]?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [focusedMemoryId, memoriesById, setMemorySubTab]);

  const filteredActive = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeMemories.filter((m) => {
      if (categoryFilter !== "all" && m.category !== categoryFilter) return false;
      if (trustFilter === "ai_unverified" && m.trustLevel !== "ai_unverified") return false;
      if (trustFilter === "verified" && m.trustLevel === "ai_unverified") return false;
      if (trustFilter === "locked" && !m.locked) return false;
      if (q && !m.title.toLowerCase().includes(q) && !m.content.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [activeMemories, categoryFilter, trustFilter, searchQuery]);

  const filteredDisabled = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return disabledMemories.filter((m) => {
      if (categoryFilter !== "all" && m.category !== categoryFilter) return false;
      if (q && !m.title.toLowerCase().includes(q) && !m.content.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [disabledMemories, categoryFilter, searchQuery]);

  const loadHistory = async (memoryId: string, force = false) => {
    if (!force && historyCache[memoryId]) return historyCache[memoryId];
    setLoadingHistoryId(memoryId);
    try {
      const detail = await window.nexo.memory.getHistory(memoryId);
      if (detail) {
        setHistoryCache((prev) => ({ ...prev, [memoryId]: detail }));
      }
      return detail;
    } finally {
      setLoadingHistoryId((cur) => (cur === memoryId ? null : cur));
    }
  };

  const handleToggleHistory = async (memoryId: string) => {
    if (expandedHistoryId === memoryId) {
      setExpandedHistoryId(null);
      setDiffRevisionId(null);
      return;
    }
    setExpandedHistoryId(memoryId);
    setDiffRevisionId(null);
    await loadHistory(memoryId, true);
  };

  const handleOpenEdit = async (entry: MemoryEntry) => {
    const detail = await loadHistory(entry.id, true);
    setFormMode({
      kind: "edit",
      entry,
      affectedAgentIds: detail?.affectedAgentIds ?? [],
    });
    setFormOpen(true);
  };

  const handleFormSubmit = async (values: {
    category: MemoryCategory;
    title: string;
    content: string;
    pinned: boolean;
    locked: boolean;
    reason: string;
    resetAffectedAgentIds: string[];
  }) => {
    if (!activeTeamId || !formMode) return;
    if (formMode.kind === "create") {
      await createMemory(activeTeamId, {
        category: values.category,
        title: values.title,
        content: values.content,
        pinned: values.pinned,
        locked: values.locked,
        reason: values.reason || undefined,
      });
    } else if (formMode.kind === "edit") {
      await updateMemory(formMode.entry.id, {
        category: values.category,
        title: values.title,
        content: values.content,
        reason: values.reason || undefined,
        lockAfterEdit: values.locked,
        resetAffectedAgentIds: values.resetAffectedAgentIds,
      });
      if (values.pinned !== formMode.entry.pinned) {
        await setMemoryFlags(formMode.entry.id, { pinned: values.pinned });
      }
      if (expandedHistoryId === formMode.entry.id) {
        await loadHistory(formMode.entry.id, true);
      }
    } else if (formMode.kind === "approve_with_edits") {
      await approveMemoryRevision(formMode.revision.id, {
        category: values.category,
        title: values.title,
        content: values.content,
        pinned: values.pinned,
        locked: values.locked,
        reviewNote: values.reason || undefined,
      });
    }
  };

  const reviewMode = activeTeam?.memoryPolicy?.reviewMode ?? "auto_apply";

  const handleToggleReviewMode = async () => {
    if (!activeTeam) return;
    const nextMode = reviewMode === "auto_apply" ? "review_required" : "auto_apply";
    await updateTeam(activeTeam.id, {
      memoryPolicy: {
        ...activeTeam.memoryPolicy,
        reviewMode: nextMode,
      },
    });
  };

  return (
    <div className="space-y-3">
      {/* Top Action & Strategy Strip */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-steel" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索记忆标题或正文..."
              className="h-8 pl-8 pr-2.5 text-xs"
            />
          </div>
          <Button
            size="sm"
            variant="default"
            className="h-8 shrink-0 px-2.5 text-xs"
            onClick={() => {
              setFormMode({ kind: "create" });
              setFormOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            新建
          </Button>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-[6px] border border-hairline bg-soft-cloud px-2.5 py-1.5 text-[11px]">
          <div className="min-w-0 truncate text-graphite">
            写入策略：
            <span className="font-medium text-ink">
              {reviewMode === "auto_apply" ? "默认生效（锁定项保护）" : "先审后生效（严格模式）"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleToggleReviewMode()}
            className="shrink-0 rounded-full border border-hairline bg-canvas px-2 py-0.5 text-[10.5px] font-medium text-ink transition-colors hover:bg-soft-cloud cursor-pointer"
          >
            {reviewMode === "auto_apply" ? "切至先审" : "切回默认生效"}
          </button>
        </div>

        {/* Sub-Tabs */}
        <div className="grid grid-cols-3 gap-1 rounded-[6px] border border-hairline bg-soft-cloud p-1 text-[11px]">
          <button
            type="button"
            onClick={() => setMemorySubTab("active")}
            className={cn(
              "rounded-[4px] px-2 py-1 font-medium transition-colors cursor-pointer",
              memorySubTab === "active" ? "bg-canvas text-ink shadow-xs" : "text-graphite hover:text-ink"
            )}
          >
            生效中 ({activeMemories.length})
          </button>
          <button
            type="button"
            onClick={() => setMemorySubTab("conflicts")}
            className={cn(
              "rounded-[4px] px-2 py-1 font-medium transition-colors cursor-pointer",
              memorySubTab === "conflicts"
                ? "bg-canvas text-ink shadow-xs"
                : pendingMemoryRevisions.length > 0
                  ? "text-amber-600 dark:text-amber-400 hover:text-ink"
                  : "text-graphite hover:text-ink"
            )}
          >
            待确认 ({pendingMemoryRevisions.length})
          </button>
          <button
            type="button"
            onClick={() => setMemorySubTab("disabled")}
            className={cn(
              "rounded-[4px] px-2 py-1 font-medium transition-colors cursor-pointer",
              memorySubTab === "disabled" ? "bg-canvas text-ink shadow-xs" : "text-graphite hover:text-ink"
            )}
          >
            已停用 ({disabledMemories.length})
          </button>
        </div>

        {/* Filter chips for active/disabled tabs */}
        {memorySubTab !== "conflicts" && (
          <div className="flex flex-wrap items-center gap-1">
            {memorySubTab === "active" && (
              <>
                {(
                  [
                    ["all", "全部"],
                    ["ai_unverified", `AI 待复核 (${unverifiedCount})`],
                    ["verified", "已核验"],
                    ["locked", "已锁定"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTrustFilter(key)}
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer",
                      trustFilter === key
                        ? "bg-primary text-primary-foreground"
                        : "bg-soft-cloud text-graphite hover:text-ink"
                    )}
                  >
                    {label}
                  </button>
                ))}
              </>
            )}
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as MemoryCategory | "all")}
              aria-label="按分类筛选记忆"
              className="ml-auto h-6 rounded-full border border-hairline bg-canvas px-2 text-[10.5px] text-ink focus:outline-none"
            >
              <option value="all">全部分类</option>
              {MEMORY_CATEGORY_LIST.map((cat) => (
                <option key={cat} value={cat}>
                  {MEMORY_CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* TAB 1: ACTIVE MEMORIES */}
      {memorySubTab === "active" && (
        <div className="space-y-2.5">
          {filteredActive.length === 0 ? (
            <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-8 text-center text-xs leading-relaxed text-steel">
              {activeMemories.length === 0
                ? "暂无生效的共享记忆（Agent 沉淀的共识或您手动新建的规范将在此跨引擎共享）"
                : "当前筛选条件下没有匹配的共享记忆"}
            </div>
          ) : (
            filteredActive.map((mem) => {
              const authorAgent = mem.authorAgentId ? agentsById.get(mem.authorAgentId) : null;
              const isFocused = focusedMemoryId === mem.id;
              const isHistoryOpen = expandedHistoryId === mem.id;
              const historyDetail = historyCache[mem.id];

              return (
                <div
                  key={mem.id}
                  ref={(el) => {
                    cardRefs.current[mem.id] = el;
                  }}
                >
                  <Card
                    className={cn(
                      "transition-colors",
                      isFocused && "border-ink ring-1 ring-ink/25",
                      mem.trustLevel === "ai_unverified" && "border-amber-500/30"
                    )}
                  >
                    <CardHeader className="pb-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5">
                            {mem.pinned && (
                              <span title="置顶优先召回">
                                <Pin className="h-3 w-3 shrink-0 text-ink" />
                              </span>
                            )}
                            {mem.locked && (
                              <span title="已锁定：AI 不可静默覆盖">
                                <Lock className="h-3 w-3 shrink-0 text-ink" />
                              </span>
                            )}
                            <CardTitle
                              className="truncate text-[13px] cursor-pointer"
                              onClick={() => isFocused && setFocusedMemoryId(null)}
                            >
                              {mem.title}
                            </CardTitle>
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge variant="secondary" className="text-[10px]">
                              {MEMORY_CATEGORY_LABELS[mem.category] ?? mem.category} · v{mem.version}
                            </Badge>
                            {mem.trustLevel === "ai_unverified" ? (
                              <Badge
                                variant="outline"
                                className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                              >
                                <Sparkles className="mr-1 h-2.5 w-2.5" />
                                AI 待复核
                              </Badge>
                            ) : (
                              <Badge variant="success" className="text-[10px]">
                                <ShieldCheck className="mr-1 h-2.5 w-2.5" />
                                {mem.trustLevel === "human_authored" ? "人类编写" : "已核验"}
                              </Badge>
                            )}
                            <span className="text-[10px] text-steel">
                              {mem.authorType === "human"
                                ? "由人类创建"
                                : authorAgent
                                  ? `来源：${authorAgent.name}`
                                  : "来源：Agent"}
                              {mem.hitCount > 0 ? ` · 引用 ${mem.hitCount} 次` : ""}
                            </span>
                          </div>
                        </div>
                      </div>
                    </CardHeader>

                    <CardContent className="space-y-2.5 text-xs text-charcoal">
                      <p className="whitespace-pre-wrap break-words leading-[1.6]">{mem.content}</p>

                      {/* Action Bar */}
                      <div className="flex flex-wrap items-center gap-1 border-t border-hairline pt-2">
                        {mem.trustLevel === "ai_unverified" && (
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-6 px-2 text-[11px]"
                            disabled={busyId === mem.id}
                            onClick={async () => {
                              setBusyId(mem.id);
                              try {
                                await verifyMemory(mem.id);
                              } finally {
                                setBusyId(null);
                              }
                            }}
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            标记准确
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-[11px]"
                          onClick={() => void handleOpenEdit(mem)}
                        >
                          <Pencil className="h-3 w-3" />
                          编辑纠正
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1.5 text-[11px] text-graphite hover:text-ink"
                          title={mem.locked ? "解锁（允许 AI 自动更新）" : "锁定（防止 AI 覆盖）"}
                          onClick={() => void setMemoryFlags(mem.id, { locked: !mem.locked })}
                        >
                          {mem.locked ? <Lock className="h-3 w-3" /> : <LockOpen className="h-3 w-3" />}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1.5 text-[11px] text-graphite hover:text-ink"
                          title={mem.pinned ? "取消置顶" : "置顶优先召回"}
                          onClick={() => void setMemoryFlags(mem.id, { pinned: !mem.pinned })}
                        >
                          {mem.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className={cn(
                            "h-6 px-1.5 text-[11px]",
                            isHistoryOpen ? "bg-soft-cloud text-ink" : "text-graphite hover:text-ink"
                          )}
                          title="版本历史与回滚"
                          onClick={() => void handleToggleHistory(mem.id)}
                        >
                          <History className="h-3 w-3" />
                          历史
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1.5 text-[11px] text-graphite hover:text-ink"
                          title="停用（立即移出召回，可随时恢复）"
                          onClick={() => void setMemoryStatus(mem.id, "disabled")}
                        >
                          <EyeOff className="h-3 w-3" />
                          停用
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="ml-auto h-6 px-1.5 text-[11px] text-steel hover:text-destructive"
                          title="删除记忆"
                          onClick={() => setConfirmDeleteId((cur) => (cur === mem.id ? null : mem.id))}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>

                      {confirmDeleteId === mem.id && (
                        <div className="flex items-center justify-between gap-2 rounded-[6px] border border-danger-border bg-danger-soft px-2.5 py-2 text-[11px]">
                          <span className="text-destructive">彻底删除该记忆及全部历史版本？</span>
                          <div className="flex gap-1.5">
                            <Button
                              size="sm"
                              variant="destructive"
                              className="h-6 px-2 text-[10.5px]"
                              onClick={async () => {
                                await deleteMemory(mem.id);
                                setConfirmDeleteId(null);
                              }}
                            >
                              确认删除
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 px-2 text-[10.5px]"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              取消
                            </Button>
                          </div>
                        </div>
                      )}

                      {/* Version History Drawer */}
                      {isHistoryOpen && (
                        <div className="space-y-2 border-t border-hairline pt-2.5 text-[11px]">
                          <div className="flex items-center justify-between">
                            <span className="font-medium text-ink">版本历史与回滚</span>
                            {historyDetail && historyDetail.recentRecalls.length > 0 && (
                              <span className="text-[10px] text-steel">
                                最近被{" "}
                                {Array.from(
                                  new Set(
                                    historyDetail.recentRecalls.map(
                                      (r) => agentsById.get(r.agentId)?.name ?? r.agentId
                                    )
                                  )
                                ).join("、")}{" "}
                                引用
                              </span>
                            )}
                          </div>

                          {loadingHistoryId === mem.id ? (
                            <div className="py-2 text-center text-steel">加载版本历史中…</div>
                          ) : historyDetail ? (
                            <div className="space-y-1.5">
                              {historyDetail.revisions.map((rev) => {
                                const isCurrent = rev.id === mem.activeRevisionId;
                                const proposer = rev.proposerAgentId ? agentsById.get(rev.proposerAgentId) : null;
                                const showDiff = diffRevisionId === rev.id;
                                return (
                                  <div
                                    key={rev.id}
                                    className="space-y-1.5 rounded-[6px] border border-hairline bg-soft-cloud p-2"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex min-w-0 items-center gap-1.5">
                                        <span className="font-mono font-medium text-ink">
                                          {rev.revisionNo ? `v${rev.revisionNo}` : rev.status}
                                        </span>
                                        <span className="truncate text-[10.5px] text-graphite">
                                          {rev.proposerType === "human"
                                            ? "人类"
                                            : proposer?.name ?? "Agent"}{" "}
                                          · {new Date(rev.createdAt).toLocaleString()}
                                        </span>
                                        {isCurrent && (
                                          <Badge variant="default" className="text-[9.5px]">
                                            当前
                                          </Badge>
                                        )}
                                      </div>
                                      {!isCurrent && rev.status !== "rejected" && rev.status !== "superseded" && (
                                        <div className="flex shrink-0 items-center gap-1">
                                          <button
                                            type="button"
                                            onClick={() => setDiffRevisionId(showDiff ? null : rev.id)}
                                            className="rounded px-1.5 py-0.5 text-[10px] text-ink hover:bg-canvas cursor-pointer"
                                          >
                                            {showDiff ? "收起对比" : "对比"}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              await rollbackMemory(mem.id, rev.id);
                                              await loadHistory(mem.id, true);
                                            }}
                                            className="inline-flex items-center gap-0.5 rounded bg-canvas px-1.5 py-0.5 text-[10px] font-medium text-ink hover:bg-primary hover:text-primary-foreground cursor-pointer"
                                          >
                                            <RotateCcw className="h-2.5 w-2.5" />
                                            回滚
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                    {rev.changeSummary && (
                                      <div className="text-[10.5px] text-steel">说明：{rev.changeSummary}</div>
                                    )}
                                    {showDiff && (
                                      <MemoryDiffView
                                        before={mem.content}
                                        after={rev.content}
                                        beforeLabel={`当前 v${mem.version}`}
                                        afterLabel={rev.revisionNo ? `历史 v${rev.revisionNo}` : "历史版本"}
                                      />
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 2: PENDING CONFLICTS / REVIEW PROPOSALS */}
      {memorySubTab === "conflicts" && (
        <div className="space-y-2.5">
          {pendingMemoryRevisions.length === 0 ? (
            <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-8 text-center text-xs leading-relaxed text-steel">
              当前没有待确认的记忆修改。
              <br />
              当 AI 试图修改人类已锁定的记忆（或开启先审模式）时，差异会出现在这里。
            </div>
          ) : (
            pendingMemoryRevisions.map((rev: MemoryRevision) => {
              const target = rev.memoryId ? memoriesById.get(rev.memoryId) : null;
              const proposer = rev.proposerAgentId ? agentsById.get(rev.proposerAgentId) : null;
              const isStale = Boolean(target && rev.baseVersion !== null && target.version > rev.baseVersion);

              return (
                <Card key={rev.id} className="border-amber-500/40">
                  <CardHeader className="pb-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <CardTitle className="text-[13px]">{rev.title}</CardTitle>
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge
                            variant="outline"
                            className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                          >
                            {target ? `锁定冲突 · 修改 v${target.version}` : "待审新增"}
                          </Badge>
                          <Badge variant="secondary" className="text-[10px]">
                            {MEMORY_CATEGORY_LABELS[rev.category] ?? rev.category}
                          </Badge>
                          <span className="text-[10px] text-steel">
                            提出者：{proposer?.name ?? "Agent"}
                          </span>
                        </div>
                      </div>
                    </div>
                  </CardHeader>

                  <CardContent className="space-y-2.5 text-xs">
                    {rev.changeSummary && (
                      <div className="rounded-[6px] bg-soft-cloud px-2.5 py-1.5 text-[11px] text-charcoal">
                        变更理由：{rev.changeSummary}
                      </div>
                    )}

                    {isStale && target && (
                      <div className="rounded-[6px] border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                        注意：该建议基于 v{rev.baseVersion}，当前生效已更新至 v{target.version}，建议核对 Diff 后使用「改后采纳」。
                      </div>
                    )}

                    {target ? (
                      <MemoryDiffView
                        before={target.content}
                        after={rev.content}
                        beforeLabel={`当前生效 v${target.version}`}
                        afterLabel={`${proposer?.name ?? "AI"} 提议`}
                      />
                    ) : (
                      <div className="rounded-[6px] border border-hairline bg-soft-cloud p-2.5 whitespace-pre-wrap break-words leading-[1.6] text-charcoal">
                        {rev.content}
                      </div>
                    )}

                    {rejectingRevId === rev.id ? (
                      <div className="space-y-2 rounded-[6px] border border-hairline bg-soft-cloud p-2.5">
                        <Input
                          value={rejectNote}
                          onChange={(e) => setRejectNote(e.target.value)}
                          placeholder="可选：填写驳回原因（留痕审计）"
                          className="h-8 text-xs"
                        />
                        <div className="flex gap-1.5">
                          <Button
                            size="sm"
                            variant="destructive"
                            className="h-7 px-2.5 text-xs"
                            onClick={async () => {
                              await rejectMemoryRevision(rev.id, rejectNote || undefined);
                              setRejectingRevId(null);
                              setRejectNote("");
                            }}
                          >
                            确认驳回
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-xs"
                            onClick={() => {
                              setRejectingRevId(null);
                              setRejectNote("");
                            }}
                          >
                            取消
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        <Button
                          size="sm"
                          variant="default"
                          className="h-7 px-2.5 text-xs"
                          onClick={() => void approveMemoryRevision(rev.id)}
                        >
                          <Check className="h-3.5 w-3.5" />
                          {target ? "采纳更新" : "确认生效"}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          className="h-7 px-2.5 text-xs"
                          onClick={() => {
                            setFormMode({ kind: "approve_with_edits", revision: rev });
                            setFormOpen(true);
                          }}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          改后采纳
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs text-graphite hover:text-destructive"
                          onClick={() => {
                            setRejectingRevId(rev.id);
                            setRejectNote("");
                          }}
                        >
                          <X className="h-3.5 w-3.5" />
                          驳回
                        </Button>
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: DISABLED / ARCHIVED MEMORIES */}
      {memorySubTab === "disabled" && (
        <div className="space-y-2.5">
          {filteredDisabled.length === 0 ? (
            <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-8 text-center text-xs text-steel">
              暂无已停用的共享记忆
            </div>
          ) : (
            filteredDisabled.map((mem) => (
              <Card key={mem.id} className="opacity-80">
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="truncate text-[13px] line-through">{mem.title}</CardTitle>
                    <Badge variant="outline" className="text-[10px]">
                      已停用 · v{mem.version}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2 text-xs text-steel">
                  <p className="line-clamp-3 whitespace-pre-wrap break-words leading-[1.55]">{mem.content}</p>
                  <div className="flex items-center gap-1.5 border-t border-hairline pt-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => void setMemoryStatus(mem.id, "active")}
                    >
                      <RotateCcw className="h-3 w-3" />
                      重新启用
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto h-6 px-2 text-[11px] text-steel hover:text-destructive"
                      onClick={() => void deleteMemory(mem.id)}
                    >
                      <Trash2 className="h-3 w-3" />
                      彻底删除
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </div>
      )}

      <MemoryFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        mode={formMode}
        agents={agents}
        onSubmit={handleFormSubmit}
      />
    </div>
  );
}
