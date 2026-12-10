import React, { useEffect, useState } from "react";
import type { Agent, MemoryCategory, MemoryEntry, MemoryRevision } from "@nexo/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { formatIpcError } from "@/lib/agentTheme";

export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  architecture_decision: "架构决策",
  api_contract: "接口契约",
  bug_postmortem: "故障复盘",
  coding_standard: "编码规范",
  general: "通用共识",
};

export const MEMORY_CATEGORY_LIST: MemoryCategory[] = [
  "architecture_decision",
  "api_contract",
  "coding_standard",
  "bug_postmortem",
  "general",
];

export type MemoryFormMode =
  | { kind: "create" }
  | { kind: "edit"; entry: MemoryEntry; affectedAgentIds?: string[] }
  | { kind: "approve_with_edits"; revision: MemoryRevision };

export function MemoryFormDialog({
  open,
  onOpenChange,
  mode,
  agents,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: MemoryFormMode | null;
  agents: Agent[];
  onSubmit: (values: {
    category: MemoryCategory;
    title: string;
    content: string;
    pinned: boolean;
    locked: boolean;
    reason: string;
    resetAffectedAgentIds: string[];
  }) => Promise<void>;
}) {
  const [category, setCategory] = useState<MemoryCategory>("architecture_decision");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [pinned, setPinned] = useState(false);
  const [locked, setLocked] = useState(true);
  const [reason, setReason] = useState("");
  const [resetAgentIds, setResetAgentIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !mode) return;
    setError(null);
    setResetAgentIds([]);
    if (mode.kind === "create") {
      setCategory("architecture_decision");
      setTitle("");
      setContent("");
      setPinned(false);
      setLocked(true);
      setReason("");
    } else if (mode.kind === "edit") {
      setCategory(mode.entry.category);
      setTitle(mode.entry.title);
      setContent(mode.entry.content);
      setPinned(mode.entry.pinned);
      setLocked(true);
      setReason("");
    } else {
      setCategory(mode.revision.category);
      setTitle(mode.revision.title);
      setContent(mode.revision.content);
      setPinned(false);
      setLocked(true);
      setReason("");
    }
  }, [open, mode]);

  const affectedIdleAgents =
    mode?.kind === "edit" && mode.affectedAgentIds && mode.affectedAgentIds.length > 0
      ? agents.filter((a) => mode.affectedAgentIds!.includes(a.id) && a.status === "idle")
      : [];

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) {
      setError("标题和正文不能为空");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        category,
        title: title.trim(),
        content: content.trim(),
        pinned,
        locked,
        reason: reason.trim(),
        resetAffectedAgentIds: resetAgentIds,
      });
      onOpenChange(false);
    } catch (err) {
      setError(formatIpcError(err));
    } finally {
      setSaving(false);
    }
  };

  const dialogTitle =
    mode?.kind === "edit"
      ? `编辑纠正记忆 · v${mode.entry.version}`
      : mode?.kind === "approve_with_edits"
        ? "编辑后采纳修订建议"
        : "新建团队共享记忆";

  const dialogDesc =
    mode?.kind === "edit"
      ? "保存后将生成新版本并自动标记为「人类已核验」，保留历史版本随时可回滚。"
      : mode?.kind === "approve_with_edits"
        ? "调整内容后采纳为当前生效版本，并自动加锁避免被 AI 静默覆盖。"
        : "人类新建的记忆立即生效且默认锁定，后续 Claude Code 与 Codex 唤醒时将跨引擎遵循。";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
          <DialogDescription>{dialogDesc}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-ink">记忆分类</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as MemoryCategory)}
                className="h-9.5 w-full rounded-[6px] border border-input bg-surface-input px-3 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-focus-ring"
              >
                {MEMORY_CATEGORY_LIST.map((cat) => (
                  <option key={cat} value={cat}>
                    {MEMORY_CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs font-medium text-ink">标题</label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：多租户权限隔离方案 / API 鉴权规范"
                required
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-ink">记忆正文（支持 Markdown）</label>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={7}
              required
              placeholder="写明准确结论、约束条件、字段名称或避坑说明..."
              className="w-full rounded-[6px] border border-input bg-surface-input px-3 py-2 text-xs leading-relaxed text-ink placeholder:text-steel focus:outline-none focus:ring-2 focus:ring-focus-ring"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-ink">
              {mode?.kind === "edit" ? "纠正/修改说明（可选，会随勘误通知同步给 Agent）" : "备注说明（可选）"}
            </label>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                mode?.kind === "edit"
                  ? "例如：租户字段统一为 org_id，废弃 tenant_id"
                  : "例如：项目启动前确定的核心规范"
              }
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-[6px] border border-hairline bg-soft-cloud px-3 py-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-ink">锁定防 AI 覆盖</div>
                <div className="text-[10.5px] text-graphite">开启后 AI 修改须经人类 Diff 确认</div>
              </div>
              <Switch checked={locked} onCheckedChange={setLocked} />
            </div>
            <div className="flex items-center justify-between gap-2 rounded-[6px] border border-hairline bg-soft-cloud px-3 py-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-ink">置顶优先召回</div>
                <div className="text-[10.5px] text-graphite">Agent 唤醒时优先注入上下文</div>
              </div>
              <Switch checked={pinned} onCheckedChange={setPinned} />
            </div>
          </div>

          {affectedIdleAgents.length > 0 && (
            <div className="space-y-2 rounded-[6px] border border-hairline bg-soft-cloud p-3">
              <div className="text-xs font-medium text-ink">
                可选：同时重置曾引用过该记忆的空闲 Agent 会话
              </div>
              <p className="text-[11px] leading-snug text-graphite">
                默认会在下次唤醒时自动注入勘误通知；若担心旧认知残留，可勾选重置对应会话。
              </p>
              <div className="flex flex-wrap gap-2 pt-0.5">
                {affectedIdleAgents.map((ag) => {
                  const checked = resetAgentIds.includes(ag.id);
                  return (
                    <label
                      key={ag.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 py-1 text-[11px] text-ink cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setResetAgentIds((prev) =>
                            e.target.checked ? [...prev, ag.id] : prev.filter((id) => id !== ag.id)
                          );
                        }}
                      />
                      <span>{ag.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-[6px] border border-danger-border bg-danger-soft px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={saving}>
              取消
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? "保存中…" : mode?.kind === "edit" ? "保存纠正" : "保存生效"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
