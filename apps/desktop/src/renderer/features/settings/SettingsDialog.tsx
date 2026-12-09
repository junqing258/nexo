import React, { useState } from "react";
import { Bell, BookOpen, Check, KeyRound, Layers, Pencil, Plus, RefreshCw, Send, Trash2, Webhook } from "lucide-react";
import type { NotifyEventType, SkillDefinition } from "@nexo/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatIpcError } from "@/lib/agentTheme";
import { useNexoStore } from "@/stores/useNexoStore";

const ALL_EVENTS: Array<{ key: NotifyEventType; label: string }> = [
  { key: "approval_required", label: "高危审批" },
  { key: "guardrail_triggered", label: "熔断 / 预算" },
  { key: "agent_escalated", label: "升级决策" },
  { key: "task_completed", label: "任务完成" },
  { key: "agent_error", label: "执行异常" },
];

export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const {
    activeTeamId,
    settingsStatus,
    ccSwitchStatus,
    skills,
    notificationChannels,
    notificationLogs,
    refreshSettings,
    refreshCcSwitch,
    refreshSkills,
    refreshNotifications,
  } = useNexoStore();

  const [openAiKey, setOpenAiKey] = useState("");
  const [anthropicKey, setAnthropicKey] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // Skill editor state
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const [skillName, setSkillName] = useState("");
  const [skillSlug, setSkillSlug] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillBody, setSkillBody] = useState("");
  const [skillFeedback, setSkillFeedback] = useState<string | null>(null);

  // New remote webhook form
  const [whType, setWhType] = useState<"ntfy" | "webhook">("ntfy");
  const [whName, setWhName] = useState("手机 ntfy 推送");
  const [whUrl, setWhUrl] = useState("");
  const [whToken, setWhToken] = useState("");
  const [whIdleSec, setWhIdleSec] = useState("180");
  const [testResult, setTestResult] = useState<string | null>(null);

  const handleSaveKeys = async () => {
    if (openAiKey.trim()) {
      await window.nexo.settings.saveApiKey("openai", openAiKey.trim());
      setOpenAiKey("");
    }
    if (anthropicKey.trim()) {
      await window.nexo.settings.saveApiKey("anthropic", anthropicKey.trim());
      setAnthropicKey("");
    }
    await refreshSettings();
    setSavedNotice("API Key 已通过系统钥匙串安全加密保存");
    setTimeout(() => setSavedNotice(null), 3000);
  };

  const handleAddWebhook = async () => {
    if (!whUrl.trim()) return;
    await window.nexo.notifications.upsertChannel({
      name: whName.trim() || (whType === "ntfy" ? "ntfy 推送" : "自定义 Webhook"),
      type: whType,
      enabled: true,
      events: ALL_EVENTS.map((e) => e.key),
      config: {
        url: whUrl.trim(),
        method: "POST",
        onlyWhenIdleSeconds: Number(whIdleSec) || 0,
        redactBody: true,
      },
      secretValue: whToken.trim() || undefined,
    });
    setWhUrl("");
    setWhToken("");
    await refreshNotifications();
  };

  const handleTest = async (channelId: string) => {
    setTestResult("发送测试通知中...");
    const res = await window.nexo.notifications.testChannel(channelId);
    await refreshNotifications();
    setTestResult(res.ok ? "✅ 测试通知发送成功" : `❌ 发送失败：${res.error ?? "未知错误"}`);
  };

  const resetSkillForm = () => {
    setEditingSkillId(null);
    setSkillName("");
    setSkillSlug("");
    setSkillDesc("");
    setSkillBody("");
  };

  const handleEditSkill = (skill: SkillDefinition) => {
    setEditingSkillId(skill.id);
    setSkillName(skill.name);
    setSkillSlug(skill.id);
    setSkillDesc(skill.description);
    setSkillBody(skill.body ?? "");
    setSkillFeedback(null);
  };

  const handleSaveSkill = async () => {
    if (!skillName.trim() || !skillBody.trim()) return;
    setSkillFeedback(null);
    try {
      await window.nexo.skills.upsert({
        id: editingSkillId ?? (skillSlug.trim() || undefined),
        name: skillName.trim(),
        description: skillDesc.trim(),
        body: skillBody.trim(),
      });
      await refreshSkills(activeTeamId ?? undefined);
      resetSkillForm();
      setSkillFeedback("Skill 已保存到本地技能库，可在 Agent 配置中直接勾选启用。");
    } catch (err) {
      setSkillFeedback(formatIpcError(err));
    }
  };

  const handleDeleteSkill = async (skillId: string) => {
    setSkillFeedback(null);
    try {
      await window.nexo.skills.delete(skillId);
      if (editingSkillId === skillId) resetSkillForm();
      await refreshSkills(activeTeamId ?? undefined);
    } catch (err) {
      setSkillFeedback(formatIpcError(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nexo 本地偏好与通知设置</DialogTitle>
          <DialogDescription>
            数据全部存储于本机（{settingsStatus?.dataDir ?? "~/.nexo"}），密钥使用系统钥匙串加密。
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="notifications">
          {/* OpenAI category-chip pill tabs */}
          <TabsList variant="pill" className="w-full gap-2">
            <TabsTrigger value="notifications" className="flex-1 gap-1.5 py-2.5">
              <Bell className="h-3.5 w-3.5" />
              通知与远程 Webhook（ntfy）
            </TabsTrigger>
            <TabsTrigger value="runtime" className="flex-1 gap-1.5 py-2.5">
              <KeyRound className="h-3.5 w-3.5" />
              引擎与 API Keys
            </TabsTrigger>
            <TabsTrigger value="skills" className="flex-1 gap-1.5 py-2.5">
              <BookOpen className="h-3.5 w-3.5" />
              Skills 技能库 ({skills.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="notifications" className="space-y-4">
            {testResult && (
              <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-2.5 text-xs font-medium text-ink">
                {testResult}
              </div>
            )}

            {/* Existing Channels */}
            <div className="space-y-3">
              {notificationChannels.map((ch) => (
                <Card key={ch.id}>
                  <CardHeader className="pb-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {ch.type === "native" ? (
                          <Bell className="h-4 w-4 text-ink" />
                        ) : (
                          <Webhook className="h-4 w-4 text-ink" />
                        )}
                        <CardTitle className="text-[13px]">{ch.name}</CardTitle>
                        <Badge variant="outline" className="text-[10px]">
                          {ch.type === "native" ? "Electron 原生" : ch.type === "ntfy" ? "ntfy" : "JSON Webhook"}
                        </Badge>
                        {ch.lastStatus === "ok" && <Badge variant="secondary">正常</Badge>}
                        {ch.lastStatus === "failed" && <Badge variant="destructive">最近失败</Badge>}
                      </div>

                      <div className="flex items-center gap-2">
                        <Button size="sm" variant="secondary" onClick={() => void handleTest(ch.id)}>
                          <Send className="h-3 w-3" />
                          测试
                        </Button>
                        <Switch
                          checked={ch.enabled}
                          onCheckedChange={async (checked) => {
                            await window.nexo.notifications.upsertChannel({
                              id: ch.id,
                              name: ch.name,
                              type: ch.type,
                              enabled: checked,
                              events: ch.events,
                              config: ch.config,
                            });
                            await refreshNotifications();
                          }}
                        />
                        {ch.type !== "native" && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-steel hover:text-destructive"
                            onClick={async () => {
                              await window.nexo.notifications.deleteChannel(ch.id);
                              await refreshNotifications();
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs text-graphite">
                    {ch.type === "native" ? (
                      <div className="flex items-center justify-between gap-3 rounded-[6px] bg-soft-cloud px-3.5 py-2.5">
                        <span>仅当窗口未聚焦 / 最小化时弹出桌面通知</span>
                        <Switch
                          checked={ch.config.onlyWhenUnfocused ?? true}
                          onCheckedChange={async (checked) => {
                            await window.nexo.notifications.upsertChannel({
                              id: ch.id,
                              name: ch.name,
                              type: ch.type,
                              enabled: ch.enabled,
                              events: ch.events,
                              config: { ...ch.config, onlyWhenUnfocused: checked },
                            });
                            await refreshNotifications();
                          }}
                        />
                      </div>
                    ) : (
                      <div className="space-y-1.5 rounded-[6px] bg-soft-cloud px-3.5 py-2.5">
                        <div className="break-all text-[11px] font-medium text-ink">
                          {ch.config.url}
                        </div>
                        <div className="text-[11px] text-graphite">
                          触发策略：
                          {(ch.config.onlyWhenIdleSeconds ?? 0) > 0
                            ? `离开电脑闲置 ≥ ${ch.config.onlyWhenIdleSeconds} 秒后推送`
                            : "始终同步推送"}
                          {" · "}
                          {ch.config.redactBody === false ? "完整原文" : "脱敏摘要"}
                        </div>
                        {ch.lastError && <div className="text-[11px] text-destructive">错误：{ch.lastError}</div>}
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>

            {/* Add Remote Webhook Form */}
            <Card>
              <CardHeader className="pb-2.5">
                <CardTitle className="flex items-center gap-1.5 text-[13px]">
                  <Plus className="h-3.5 w-3.5" />
                  新增远程 Webhook 推送（支持 ntfy / Bark / 飞书 / Slack 等）
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant={whType === "ntfy" ? "default" : "secondary"}
                    onClick={() => {
                      setWhType("ntfy");
                      setWhName("手机 ntfy 推送");
                    }}
                  >
                    ntfy 预设
                  </Button>
                  <Button
                    size="sm"
                    variant={whType === "webhook" ? "default" : "secondary"}
                    onClick={() => {
                      setWhType("webhook");
                      setWhName("自定义 JSON Webhook");
                    }}
                  >
                    通用 JSON Webhook
                  </Button>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <Input
                    value={whName}
                    onChange={(e) => setWhName(e.target.value)}
                    placeholder="通道名称"
                  />
                  <Input
                    value={whIdleSec}
                    onChange={(e) => setWhIdleSec(e.target.value)}
                    placeholder="闲置多少秒后推送（0=始终）"
                  />
                </div>
                <Input
                  value={whUrl}
                  onChange={(e) => setWhUrl(e.target.value)}
                  placeholder={
                    whType === "ntfy"
                      ? "https://ntfy.sh/nexo-your-topic 或自建 ntfy URL"
                      : "https://your-webhook.example.com/notify"
                  }
                />
                <Input
                  type="password"
                  value={whToken}
                  onChange={(e) => setWhToken(e.target.value)}
                  placeholder="可选 Bearer Token / 鉴权密钥（将经系统钥匙串加密保存）"
                />
                <Button size="sm" onClick={() => void handleAddWebhook()} disabled={!whUrl.trim()}>
                  保存远程通道
                </Button>
              </CardContent>
            </Card>

            {notificationLogs.length > 0 && (
              <div className="overflow-hidden rounded-[6px] border border-hairline bg-canvas">
                <div className="border-b border-hairline bg-soft-cloud px-3.5 py-2 text-[11px] font-medium text-ink">
                  最近推送记录
                </div>
                <div className="max-h-32 divide-y divide-hairline overflow-y-auto text-xs">
                  {notificationLogs.slice(0, 8).map((log) => (
                    <div key={log.id} className="flex items-center justify-between gap-2 px-3.5 py-2">
                      <span className="truncate text-charcoal">{log.title}</span>
                      <Badge variant={log.ok ? "secondary" : "destructive"} className="text-[10px]">
                        {log.ok ? "OK" : log.errorMessage ?? "ERR"}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </TabsContent>

          <TabsContent value="runtime" className="space-y-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-[13px]">执行引擎模式</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center justify-between gap-3">
                <div className="max-w-md text-xs leading-relaxed text-graphite">
                  {settingsStatus?.runtimeMode === "live"
                    ? "Live 模式：直接调用 @openai/codex-sdk 与 @anthropic-ai/claude-agent-sdk"
                    : "Demo 演示模式：免 API Key 本地全链路演练多 Agent 协作、MCP 与通知"}
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant={settingsStatus?.runtimeMode === "demo" ? "default" : "secondary"}
                    onClick={async () => {
                      await window.nexo.settings.setRuntimeMode("demo");
                      await refreshSettings();
                    }}
                  >
                    Demo
                  </Button>
                  <Button
                    size="sm"
                    variant={settingsStatus?.runtimeMode === "live" ? "default" : "secondary"}
                    onClick={async () => {
                      await window.nexo.settings.setRuntimeMode("live");
                      await refreshSettings();
                    }}
                  >
                    Live SDK
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2.5">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-1.5 text-[13px]">
                    <Layers className="h-4 w-4 text-ink" />
                    CC Switch 模型供应商（只读同步）
                  </CardTitle>
                  <div className="flex items-center gap-2">
                    <Badge variant={ccSwitchStatus?.available ? "secondary" : "outline"}>
                      {ccSwitchStatus?.available
                        ? `已发现 ${ccSwitchStatus.providers.length} 个`
                        : "未检测到"}
                    </Badge>
                    <Button size="sm" variant="secondary" onClick={() => void refreshCcSwitch()}>
                      <RefreshCw className="h-3 w-3" />
                      刷新
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="break-all text-graphite">
                  数据源：{ccSwitchStatus?.dbPath ?? "~/.cc-switch/cc-switch.db"}（严格只读，不修改原配置；每个 Agent 可在右侧抽屉独立指定供应商）
                </div>
                {ccSwitchStatus?.available && ccSwitchStatus.providers.length > 0 && (
                  <div className="max-h-44 divide-y divide-hairline overflow-y-auto rounded-[6px] border border-hairline bg-canvas">
                    {ccSwitchStatus.providers.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink">{p.name}</span>
                            <Badge variant="code" className="text-[10px]">
                              {p.runtime === "claude" ? "Claude Code" : "Codex"}
                            </Badge>
                            {p.isCurrent && <Badge variant="default">CC Switch 当前启用</Badge>}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-steel">
                            {p.defaultModel ? `默认模型: ${p.defaultModel}` : "默认模型: 自动"}
                            {p.baseUrl ? ` · ${p.baseUrl}` : ""}
                          </div>
                        </div>
                        <Badge variant="outline">
                          {p.hasCredentials ? "凭证就绪" : "无凭证"}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2.5">
                <CardTitle className="text-[13px]">手动 API Keys 兜底（OS Keychain 加密存储）</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3.5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium text-ink">
                    <span>Anthropic API Key（Claude Code）</span>
                    <Badge variant={settingsStatus?.hasAnthropicKey ? "default" : "outline"}>
                      {settingsStatus?.hasAnthropicKey ? "已配置" : "未配置"}
                    </Badge>
                  </div>
                  <Input
                    type="password"
                    value={anthropicKey}
                    onChange={(e) => setAnthropicKey(e.target.value)}
                    placeholder="sk-ant-..."
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium text-ink">
                    <span>OpenAI API Key（Codex）</span>
                    <Badge variant={settingsStatus?.hasOpenAiKey ? "default" : "outline"}>
                      {settingsStatus?.hasOpenAiKey ? "已配置" : "未配置"}
                    </Badge>
                  </div>
                  <Input
                    type="password"
                    value={openAiKey}
                    onChange={(e) => setOpenAiKey(e.target.value)}
                    placeholder="sk-..."
                  />
                </div>

                <div className="flex items-center gap-3 pt-1">
                  <Button size="sm" onClick={() => void handleSaveKeys()}>
                    <Check className="h-3.5 w-3.5" />
                    保存密钥
                  </Button>
                  {savedNotice && <Badge variant="secondary">{savedNotice}</Badge>}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="skills" className="space-y-4">
            <Card>
              <CardHeader className="pb-2.5">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-1.5 text-[13px]">
                    <BookOpen className="h-4 w-4 text-ink" />
                    已发现本地 Skills（项目 / Nexo / 用户全局）
                  </CardTitle>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void refreshSkills(activeTeamId ?? undefined)}
                  >
                    <RefreshCw className="h-3 w-3" />
                    刷新扫描
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-2.5 text-xs">
                <p className="text-graphite">
                  自动扫描当前仓库与本机的 <code className="rounded bg-soft-cloud px-1">.claude/skills</code>、
                  <code className="rounded bg-soft-cloud px-1">.agents/skills</code>、
                  <code className="rounded bg-soft-cloud px-1">.codex/skills</code> 及 Nexo 技能目录，
                  支持跨 Claude Code 与 Codex 按 Agent 精准启用。
                </p>

                {skills.length === 0 ? (
                  <div className="rounded-[6px] border border-hairline bg-soft-cloud/60 px-4 py-6 text-center text-steel">
                    暂未发现本地 SKILL.md，可在下方新建自定义 Skill。
                  </div>
                ) : (
                  <div className="max-h-52 divide-y divide-hairline overflow-y-auto rounded-[6px] border border-hairline bg-canvas">
                    {skills.map((skill) => (
                      <div
                        key={`${skill.source}:${skill.id}`}
                        className="flex items-start justify-between gap-3 px-3.5 py-2.5"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink">{skill.name}</span>
                            <Badge variant="code" className="text-[10px]">
                              {skill.id}
                            </Badge>
                            <Badge variant={skill.source === "nexo" ? "default" : "secondary"} className="text-[10px]">
                              {skill.source === "project" ? "项目" : skill.source === "nexo" ? "Nexo 自定义" : "用户全局"}
                            </Badge>
                          </div>
                          {skill.description && <div className="text-graphite">{skill.description}</div>}
                          <div className="truncate text-[11px] text-steel">{skill.filePath}</div>
                        </div>

                        {skill.source === "nexo" && (
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 text-steel hover:text-ink"
                              title="编辑 Skill"
                              onClick={() => handleEditSkill(skill)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 text-steel hover:text-destructive"
                              title="删除 Skill"
                              onClick={() => void handleDeleteSkill(skill.id)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2.5">
                <CardTitle className="flex items-center gap-1.5 text-[13px]">
                  <Plus className="h-3.5 w-3.5" />
                  {editingSkillId ? `编辑 Nexo 自定义 Skill · ${editingSkillId}` : "新建 Nexo 自定义 Skill（SKILL.md）"}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {skillFeedback && (
                  <div className="rounded-[6px] border border-hairline bg-soft-cloud px-3.5 py-2 text-xs text-ink">
                    {skillFeedback}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2.5">
                  <Input
                    value={skillName}
                    onChange={(e) => setSkillName(e.target.value)}
                    placeholder="Skill 名称（如：SQL 安全审计）"
                  />
                  <Input
                    value={skillSlug}
                    onChange={(e) => setSkillSlug(e.target.value)}
                    disabled={Boolean(editingSkillId)}
                    placeholder="英文标识（可选，如：sql-audit）"
                  />
                </div>
                <Input
                  value={skillDesc}
                  onChange={(e) => setSkillDesc(e.target.value)}
                  placeholder="简要描述适用场景与触发时机"
                />
                <Textarea
                  rows={4}
                  value={skillBody}
                  onChange={(e) => setSkillBody(e.target.value)}
                  className="text-[13px]"
                  placeholder="编写 Markdown 技能步骤、检查清单与输出规范..."
                />
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    onClick={() => void handleSaveSkill()}
                    disabled={!skillName.trim() || !skillBody.trim()}
                  >
                    <Check className="h-3.5 w-3.5" />
                    {editingSkillId ? "更新 Skill" : "保存 Skill"}
                  </Button>
                  {editingSkillId && (
                    <Button size="sm" variant="secondary" onClick={resetSkillForm}>
                      取消编辑
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
