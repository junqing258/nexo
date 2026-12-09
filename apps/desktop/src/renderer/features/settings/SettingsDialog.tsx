import React, { useState } from "react";
import { Bell, Check, KeyRound, Layers, Plus, RefreshCw, Send, Trash2, Webhook } from "lucide-react";
import type { NotifyEventType } from "@nexo/shared";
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
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
    settingsStatus,
    ccSwitchStatus,
    notificationChannels,
    notificationLogs,
    refreshSettings,
    refreshCcSwitch,
    refreshNotifications,
  } = useNexoStore();

  const [openAiKey, setOpenAiKey] = useState("");
  const [anthropicKey, setAnthropicKey] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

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
          <TabsList className="w-full">
            <TabsTrigger value="notifications" className="flex-1 gap-1.5">
              <Bell className="h-3.5 w-3.5" />
              通知与远程 Webhook（ntfy）
            </TabsTrigger>
            <TabsTrigger value="runtime" className="flex-1 gap-1.5">
              <KeyRound className="h-3.5 w-3.5" />
              引擎与 API Keys
            </TabsTrigger>
          </TabsList>

          <TabsContent value="notifications" className="space-y-4">
            {testResult && (
              <div className="rounded-md border border-border bg-muted px-3 py-2 text-xs text-foreground">
                {testResult}
              </div>
            )}

            {/* Existing Channels */}
            <div className="space-y-2.5">
              {notificationChannels.map((ch) => (
                <Card key={ch.id}>
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        {ch.type === "native" ? (
                          <Bell className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Webhook className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                        )}
                        <CardTitle className="text-xs">{ch.name}</CardTitle>
                        <Badge variant="outline" className="text-[10px]">
                          {ch.type === "native" ? "Electron 原生" : ch.type === "ntfy" ? "ntfy" : "JSON Webhook"}
                        </Badge>
                        {ch.lastStatus === "ok" && <Badge variant="success">正常</Badge>}
                        {ch.lastStatus === "failed" && <Badge variant="destructive">最近失败</Badge>}
                      </div>

                      <div className="flex items-center gap-2">
                        <Button size="sm" variant="outline" onClick={() => void handleTest(ch.id)}>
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
                            className="h-7 w-7 text-muted-foreground hover:text-red-500"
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
                  <CardContent className="space-y-2 text-[11px] text-muted-foreground">
                    {ch.type === "native" ? (
                      <div className="flex items-center justify-between">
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
                      <div className="space-y-1">
                        <div className="font-mono text-foreground/90 break-all">{ch.config.url}</div>
                        <div>
                          触发策略：
                          {(ch.config.onlyWhenIdleSeconds ?? 0) > 0
                            ? `离开电脑闲置 ≥ ${ch.config.onlyWhenIdleSeconds} 秒后推送`
                            : "始终同步推送"}
                          {" · "}
                          {ch.config.redactBody === false ? "完整原文" : "脱敏摘要"}
                        </div>
                        {ch.lastError && <div className="text-red-600 dark:text-red-400">错误：{ch.lastError}</div>}
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>

            {/* Add Remote Webhook Form */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs flex items-center gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  新增远程 Webhook 推送（支持 ntfy / Bark / 飞书 / Slack 等）
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5">
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant={whType === "ntfy" ? "default" : "outline"}
                    onClick={() => {
                      setWhType("ntfy");
                      setWhName("手机 ntfy 推送");
                    }}
                  >
                    ntfy 预设
                  </Button>
                  <Button
                    size="sm"
                    variant={whType === "webhook" ? "default" : "outline"}
                    onClick={() => {
                      setWhType("webhook");
                      setWhName("自定义 JSON Webhook");
                    }}
                  >
                    通用 JSON Webhook
                  </Button>
                </div>

                <div className="grid grid-cols-2 gap-2">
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
              <div className="space-y-1">
                <div className="text-[11px] font-medium text-muted-foreground">最近推送记录</div>
                <div className="max-h-28 overflow-y-auto rounded-md border border-border bg-surface-code p-2 space-y-1 text-[11px]">
                  {notificationLogs.slice(0, 8).map((log) => (
                    <div key={log.id} className="flex items-center justify-between gap-2">
                      <span className="truncate text-foreground/90">{log.title}</span>
                      <span className={log.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}>
                        {log.ok ? "OK" : log.errorMessage ?? "ERR"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </TabsContent>

          <TabsContent value="runtime" className="space-y-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs">执行引擎模式</CardTitle>
              </CardHeader>
              <CardContent className="flex items-center justify-between">
                <div className="text-xs text-muted-foreground">
                  {settingsStatus?.runtimeMode === "live"
                    ? "Live 模式：直接调用 @openai/codex-sdk 与 @anthropic-ai/claude-agent-sdk"
                    : "Demo 演示模式：免 API Key 本地全链路演练多 Agent 协作、MCP 与通知"}
                </div>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    variant={settingsStatus?.runtimeMode === "demo" ? "default" : "outline"}
                    onClick={async () => {
                      await window.nexo.settings.setRuntimeMode("demo");
                      await refreshSettings();
                    }}
                  >
                    Demo
                  </Button>
                  <Button
                    size="sm"
                    variant={settingsStatus?.runtimeMode === "live" ? "default" : "outline"}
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
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-xs flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    CC Switch 模型供应商（只读同步）
                  </CardTitle>
                  <div className="flex items-center gap-2">
                    <Badge variant={ccSwitchStatus?.available ? "success" : "outline"}>
                      {ccSwitchStatus?.available
                        ? `已发现 ${ccSwitchStatus.providers.length} 个`
                        : "未检测到"}
                    </Badge>
                    <Button size="sm" variant="outline" onClick={() => void refreshCcSwitch()}>
                      <RefreshCw className="h-3 w-3" />
                      刷新
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-2 text-[11px]">
                <div className="text-muted-foreground break-all">
                  数据源：{ccSwitchStatus?.dbPath ?? "~/.cc-switch/cc-switch.db"}（严格只读，不修改原配置；每个 Agent 可在右侧抽屉独立指定供应商）
                </div>
                {ccSwitchStatus?.available && ccSwitchStatus.providers.length > 0 && (
                  <div className="max-h-40 overflow-y-auto space-y-1.5 pt-1">
                    {ccSwitchStatus.providers.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center justify-between rounded-md border border-border/80 bg-surface-input px-2.5 py-1.5"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-foreground">{p.name}</span>
                            <Badge variant="outline" className="text-[10px]">
                              {p.runtime === "claude" ? "Claude Code" : "Codex"}
                            </Badge>
                            {p.isCurrent && <Badge variant="success">CC Switch 当前启用</Badge>}
                          </div>
                          <div className="truncate text-[10px] text-muted-foreground">
                            {p.defaultModel ? `默认模型: ${p.defaultModel}` : "默认模型: 自动"}
                            {p.baseUrl ? ` · ${p.baseUrl}` : ""}
                          </div>
                        </div>
                        <Badge variant={p.hasCredentials ? "outline" : "warning"}>
                          {p.hasCredentials ? "凭证就绪" : "无凭证"}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs">手动 API Keys 兜底（OS Keychain 加密存储）</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span>Anthropic API Key（Claude Code）</span>
                    <Badge variant={settingsStatus?.hasAnthropicKey ? "success" : "outline"}>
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

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span>OpenAI API Key（Codex）</span>
                    <Badge variant={settingsStatus?.hasOpenAiKey ? "success" : "outline"}>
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

                <div className="flex items-center gap-3">
                  <Button size="sm" onClick={() => void handleSaveKeys()}>
                    <Check className="h-3.5 w-3.5" />
                    保存密钥
                  </Button>
                  {savedNotice && <span className="text-xs text-emerald-600 dark:text-emerald-400">{savedNotice}</span>}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
