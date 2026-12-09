import React, { useEffect, useMemo, useState } from "react";
import { AlertCircle } from "lucide-react";
import {
  AGENT_ROLE_PRESETS,
  type AccessMode,
  type Agent,
  type AgentPreset,
  type RuntimeKind,
} from "@nexo/shared";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { AGENT_ICON_OPTIONS, formatIpcError } from "@/lib/agentTheme";
import { cn } from "@/lib/utils";
import { useNexoStore } from "@/stores/useNexoStore";

interface AgentFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teamId: string;
  agent?: Agent | null;
}

function makeUniqueName(baseName: string, existingNames: Set<string>): string {
  if (!existingNames.has(baseName)) return baseName;
  let seq = 2;
  while (existingNames.has(`${baseName} ${seq}`)) {
    seq += 1;
  }
  return `${baseName} ${seq}`;
}

export function AgentFormDialog({ open, onOpenChange, teamId, agent }: AgentFormDialogProps) {
  const { agents, ccSwitchStatus, skills: discoveredSkills, refreshSkills, createAgent, updateAgent } = useNexoStore();
  const isEdit = Boolean(agent);

  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [avatarIcon, setAvatarIcon] = useState("bot");
  const [accentColor, setAccentColor] = useState("#1e9e72");
  const [runtime, setRuntime] = useState<RuntimeKind>("claude");
  const [providerId, setProviderId] = useState<string>("cc-switch:active");
  const [model, setModel] = useState("");
  const [accessMode, setAccessMode] = useState<AccessMode>("read_only");
  const [isCoordinator, setIsCoordinator] = useState(false);
  const [allowNativeSubagents, setAllowNativeSubagents] = useState(true);
  const [skillsText, setSkillsText] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const existingNames = useMemo(() => new Set(agents.map((a) => a.name)), [agents]);
  const hasExistingCoordinator = useMemo(() => agents.some((a) => a.isCoordinator), [agents]);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setSubmitting(false);
    void refreshSkills(teamId);

    if (agent) {
      setName(agent.name);
      setRole(agent.role);
      setAvatarIcon(agent.avatarIcon || "bot");
      setAccentColor(agent.accentColor || "#1e9e72");
      setRuntime(agent.runtime);
      setProviderId(agent.providerId ?? "cc-switch:active");
      setModel(agent.model ?? "");
      setAccessMode(agent.accessMode);
      setIsCoordinator(agent.isCoordinator);
      setAllowNativeSubagents(agent.allowNativeSubagents);
      setSkillsText(agent.skills.join(", "));
      setSystemPrompt(agent.systemPrompt);
    } else {
      setName("");
      setRole("");
      setAvatarIcon("bot");
      setAccentColor("#1e9e72");
      setRuntime("claude");
      setProviderId("cc-switch:active");
      setModel("");
      setAccessMode("read_only");
      setIsCoordinator(!hasExistingCoordinator);
      setAllowNativeSubagents(true);
      setSkillsText("");
      setSystemPrompt("");
    }
  }, [open, agent, hasExistingCoordinator]);

  const matchingProviders = useMemo(
    () => (ccSwitchStatus?.providers ?? []).filter((p) => p.runtime === runtime),
    [ccSwitchStatus, runtime]
  );

  // If runtime changes and the selected cc-switch provider doesn't belong to this runtime, fall back cleanly
  useEffect(() => {
    if (
      providerId !== "cc-switch:active" &&
      providerId !== "nexo:manual" &&
      !matchingProviders.some((p) => p.id === providerId)
    ) {
      setProviderId("cc-switch:active");
    }
  }, [providerId, matchingProviders]);

  const selectedSkillKeys = useMemo(
    () =>
      new Set(
        skillsText
          .split(/[,，\n]/)
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      ),
    [skillsText]
  );

  const toggleDiscoveredSkill = (skillId: string) => {
    const items = skillsText
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const exists = items.some((item) => item.toLowerCase() === skillId.toLowerCase());
    const next = exists
      ? items.filter((item) => item.toLowerCase() !== skillId.toLowerCase())
      : [...items, skillId];
    setSkillsText(next.join(", "));
  };

  const applyPreset = (preset: AgentPreset) => {
    setName(makeUniqueName(preset.name, existingNames));
    setRole(preset.role);
    setAvatarIcon(preset.avatarIcon);
    setAccentColor(preset.accentColor);
    setRuntime(preset.runtime);
    setProviderId("cc-switch:active");
    setModel("");
    setAccessMode(preset.accessMode);
    setIsCoordinator(!hasExistingCoordinator && preset.isCoordinator);
    setAllowNativeSubagents(preset.allowNativeSubagents);
    setSkillsText(preset.skills.join(", "));
    setSystemPrompt(preset.systemPrompt);
    setErrorMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    const trimmedRole = role.trim();
    const trimmedPrompt = systemPrompt.trim();

    if (!trimmedName) {
      setErrorMsg("请输入 Agent 名称");
      return;
    }
    if (!trimmedRole) {
      setErrorMsg("请输入角色标识（用于 @ 路由与分支命名）");
      return;
    }
    if (!trimmedPrompt) {
      setErrorMsg("请输入系统提示词，描述该 Agent 的职责与协作方式");
      return;
    }

    const skills = skillsText
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

    setSubmitting(true);
    setErrorMsg(null);

    try {
      if (isEdit && agent) {
        await updateAgent(agent.id, {
          name: trimmedName,
          role: trimmedRole,
          avatarIcon,
          accentColor,
          runtime,
          providerId,
          model: model.trim() || null,
          accessMode,
          isCoordinator,
          allowNativeSubagents,
          skills,
          systemPrompt: trimmedPrompt,
        });
      } else {
        await createAgent(teamId, {
          name: trimmedName,
          role: trimmedRole,
          avatarIcon,
          accentColor,
          runtime,
          providerId,
          model: model.trim() || null,
          accessMode,
          isCoordinator,
          allowNativeSubagents,
          skills,
          systemPrompt: trimmedPrompt,
        });
      }
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(formatIpcError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const runtimeChangedInEdit = isEdit && agent && agent.runtime !== runtime;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{isEdit ? `编辑 Agent · ${agent?.name}` : "新增团队 Agent"}</DialogTitle>
          <DialogDescription>
            {isEdit
              ? "修改角色设定、执行引擎、仓库权限或系统提示词，保存后立即在当前团队生效。"
              : "从预设角色快速填充，或自定义专属 Agent 加入当前协作团队。"}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {errorMsg && (
            <div className="flex items-center gap-2 rounded-[12px] border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Quick Role Presets (create mode only) */}
          {!isEdit && (
            <div className="space-y-2">
              <label className="text-xs font-medium text-ink">快速填入预设角色（可选）</label>
              <div className="flex flex-wrap gap-1.5">
                {AGENT_ROLE_PRESETS.map((preset) => (
                  <button
                    key={preset.role}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className="rounded-full border border-hairline bg-card px-3 py-1 text-xs font-medium text-charcoal transition-colors hover:border-brand/50 hover:bg-brand-soft hover:text-brand cursor-pointer"
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Name & Role */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-ink" htmlFor="agent-form-name">
                Agent 名称
              </label>
              <Input
                id="agent-form-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：代码审查员"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-ink" htmlFor="agent-form-role">
                角色标识（支持 @ 提及）
              </label>
              <Input
                id="agent-form-role"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="例如：reviewer / frontend"
              />
            </div>
          </div>

          {/* Icon Selector */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-ink">角色图标</label>
            <div className="flex flex-wrap gap-1.5">
              {AGENT_ICON_OPTIONS.map((opt) => {
                const IconComp = opt.icon;
                const selected = avatarIcon === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAvatarIcon(opt.id)}
                    title={opt.label}
                    className={cn(
                      "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors cursor-pointer",
                      selected
                        ? "border-brand/40 bg-brand-soft text-brand font-medium"
                        : "border-hairline bg-card text-graphite hover:bg-soft-cloud hover:text-ink"
                    )}
                  >
                    <IconComp className="h-3.5 w-3.5" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Runtime & Access Mode */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-ink">执行引擎</label>
              <div className="flex gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={runtime === "claude" ? "default" : "secondary"}
                  className="flex-1"
                  onClick={() => setRuntime("claude")}
                >
                  Claude Code
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={runtime === "codex" ? "default" : "secondary"}
                  className="flex-1"
                  onClick={() => setRuntime("codex")}
                >
                  Codex
                </Button>
              </div>
              {runtimeChangedInEdit && (
                <p className="text-[11px] text-accent-ember">切换执行引擎将自动重置该 Agent 的历史会话。</p>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-ink">仓库工作区权限</label>
              <div className="flex gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={accessMode === "read_only" ? "default" : "secondary"}
                  className="flex-1"
                  onClick={() => setAccessMode("read_only")}
                >
                  只读分析
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={accessMode === "read_write" ? "default" : "secondary"}
                  className="flex-1"
                  onClick={() => setAccessMode("read_write")}
                >
                  独立 Worktree
                </Button>
              </div>
            </div>
          </div>

          {/* Provider & Model Override */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-ink" htmlFor="agent-form-provider">
                模型供应商
              </label>
              <select
                id="agent-form-provider"
                value={providerId}
                onChange={(e) => setProviderId(e.target.value)}
                className="h-9.5 w-full rounded-[10px] border border-input bg-surface-input px-3 text-xs text-ink transition-all focus:border-brand/60 focus:outline-none focus:ring-2 focus:ring-focus-ring"
              >
                <option value="cc-switch:active">跟随 CC Switch 当前启用</option>
                {matchingProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    CC Switch · {p.name}
                    {p.isCurrent ? "（当前）" : ""}
                  </option>
                ))}
                <option value="nexo:manual">仅使用 Nexo 手动 API Key</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-ink" htmlFor="agent-form-model">
                指定模型（可选）
              </label>
              <Input
                id="agent-form-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="留空则使用供应商默认模型"
              />
            </div>
          </div>

          {/* Coordinator & Subagent Switches */}
          <div className="grid grid-cols-2 gap-3">
            <div className="flex items-center justify-between gap-2 rounded-[12px] bg-soft-cloud/80 px-3 py-2.5">
              <div className="min-w-0">
                <div className="text-xs font-medium text-ink">设为默认协调者</div>
                <div className="mt-0.5 text-[11px] leading-snug text-graphite">
                  未 @ 时优先唤醒并拆解需求
                </div>
              </div>
              <Switch checked={isCoordinator} onCheckedChange={setIsCoordinator} />
            </div>

            <div className="flex items-center justify-between gap-2 rounded-[12px] bg-soft-cloud/80 px-3 py-2.5">
              <div className="min-w-0">
                <div className="text-xs font-medium text-ink">原生 Subagent</div>
                <div className="mt-0.5 text-[11px] leading-snug text-graphite">
                  允许内部并行派生临时子代理
                </div>
              </div>
              <Switch checked={allowNativeSubagents} onCheckedChange={setAllowNativeSubagents} />
            </div>
          </div>

          {/* Skills */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-ink" htmlFor="agent-form-skills">
              技能（已发现 SKILL.md 可直接勾选，或补充自定义标签）
            </label>
            {discoveredSkills.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pb-1">
                {discoveredSkills.map((skill) => {
                  const active =
                    selectedSkillKeys.has(skill.id.toLowerCase()) ||
                    selectedSkillKeys.has(skill.name.toLowerCase());
                  const sourceLabel =
                    skill.source === "project" ? "项目" : skill.source === "nexo" ? "Nexo" : "全局";
                  return (
                    <button
                      key={`${skill.source}:${skill.id}`}
                      type="button"
                      title={skill.description || skill.filePath}
                      onClick={() => toggleDiscoveredSkill(skill.id)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                        active
                          ? "border-brand/40 bg-brand-soft text-brand"
                          : "border-hairline bg-card text-charcoal hover:border-brand/40 hover:text-ink"
                      )}
                    >
                      <span>{skill.name}</span>
                      <span className="opacity-70">· {sourceLabel}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <Input
              id="agent-form-skills"
              value={skillsText}
              onChange={(e) => setSkillsText(e.target.value)}
              placeholder="例如：code-review, typescript, security-audit"
            />
          </div>

          {/* System Prompt */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-ink" htmlFor="agent-form-prompt">
              系统提示词（职责与协作约定）
            </label>
            <Textarea
              id="agent-form-prompt"
              rows={4}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              className="text-[13px]"
              placeholder="描述该 Agent 的专业角色、输出要求以及交接给其他成员的规则..."
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={submitting}>
              取消
            </Button>
            <Button type="submit" disabled={submitting || !name.trim() || !role.trim() || !systemPrompt.trim()}>
              {submitting ? "保存中..." : isEdit ? "保存修改" : "创建 Agent"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
