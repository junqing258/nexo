import React, { useEffect, useRef, useState } from "react";
import {
  Bell,
  BookOpen,
  Check,
  Cloud,
  Cpu,
  Download,
  FolderOpen,
  KeyRound,
  Layers,
  Loader2,
  Mic,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  Trash2,
  Webhook,
  X,
} from "lucide-react";
import type {
  NotifyEventType,
  SkillDefinition,
  VoiceApiPreset,
  VoiceLanguage,
  VoiceModelSource,
} from "@nexo/shared";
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
import {
  BrowserVoiceRecorder,
  listAudioInputDevices,
  type AudioInputDeviceInfo,
} from "@/lib/voiceRecorder";
import { useNexoStore } from "@/stores/useNexoStore";

const ALL_EVENTS: Array<{ key: NotifyEventType; label: string }> = [
  { key: "approval_required", label: "高危审批" },
  { key: "guardrail_triggered", label: "熔断 / 预算" },
  { key: "agent_escalated", label: "升级决策" },
  { key: "task_completed", label: "任务完成" },
  { key: "agent_error", label: "执行异常" },
];

const VOICE_LANGUAGES: Array<{ value: VoiceLanguage; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "zh", label: "中文" },
  { value: "en", label: "English" },
  { value: "yue", label: "粤语" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
];

const VOICE_API_PRESET_DEFAULTS: Record<
  VoiceApiPreset,
  { label: string; endpoint: string; model: string; hint: string }
> = {
  siliconflow: {
    label: "SiliconFlow",
    endpoint: "https://api.siliconflow.cn/v1/audio/transcriptions",
    model: "FunAudioLLM/SenseVoiceSmall",
    hint: "使用硅基流动托管的 FunAudioLLM/SenseVoiceSmall 接口（需配置 API Key）",
  },
  funasr_fastapi: {
    label: "本地 SenseVoice FastAPI",
    endpoint: "http://127.0.0.1:50000/api/v1/asr",
    model: "iic/SenseVoiceSmall",
    hint: "对接官方 FunAudioLLM/SenseVoice api.py 服务（POST multipart files + lang）",
  },
  openai_compatible: {
    label: "OpenAI 兼容 API",
    endpoint: "http://127.0.0.1:8000/v1/audio/transcriptions",
    model: "FunAudioLLM/SenseVoiceSmall",
    hint: "对接任意 OpenAI /v1/audio/transcriptions 兼容的 SenseVoice 代理服务",
  },
};

function formatMegabytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type SettingsTabKey = "notifications" | "runtime" | "skills" | "voice";

export function SettingsDialog({
  open,
  onOpenChange,
  activeTab,
  onActiveTabChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  activeTab?: SettingsTabKey;
  onActiveTabChange?: (tab: SettingsTabKey) => void;
}) {
  const {
    activeTeamId,
    settingsStatus,
    ccSwitchStatus,
    voiceStatus,
    skills,
    notificationChannels,
    notificationLogs,
    refreshSettings,
    refreshCcSwitch,
    refreshVoiceStatus,
    updateVoiceConfig,
    refreshSkills,
    refreshNotifications,
  } = useNexoStore();

  const [internalTab, setInternalTab] = useState<SettingsTabKey>("notifications");
  const currentTab = activeTab ?? internalTab;
  const handleTabChange = (val: string) => {
    const next = val as SettingsTabKey;
    setInternalTab(next);
    onActiveTabChange?.(next);
  };

  // Voice API form draft synced from voiceStatus
  const [voiceEndpoint, setVoiceEndpoint] = useState("");
  const [voiceModel, setVoiceModel] = useState("");
  const [voiceApiKey, setVoiceApiKey] = useState("");
  const [voiceFeedback, setVoiceFeedback] = useState<string | null>(null);
  const [voiceTesting, setVoiceTesting] = useState(false);
  const [micDevices, setMicDevices] = useState<AudioInputDeviceInfo[]>([]);
  const [selfTestState, setSelfTestState] = useState<"idle" | "recording" | "transcribing">("idle");
  const [selfTestAudioUrl, setSelfTestAudioUrl] = useState<string | null>(null);
  const [selfTestResult, setSelfTestResult] = useState<string | null>(null);
  const selfTestRecorderRef = useRef<BrowserVoiceRecorder | null>(null);

  const refreshMicDevices = async () => {
    try {
      const devices = await listAudioInputDevices();
      setMicDevices(devices);
    } catch {
      setMicDevices([]);
    }
  };

  useEffect(() => {
    if (open) {
      void refreshVoiceStatus();
      void refreshMicDevices();
    } else {
      void selfTestRecorderRef.current?.cancel();
      setSelfTestState("idle");
    }
  }, [open, refreshVoiceStatus]);

  useEffect(() => {
    return () => {
      void selfTestRecorderRef.current?.cancel();
      if (selfTestAudioUrl) {
        URL.revokeObjectURL(selfTestAudioUrl);
      }
    };
  }, [selfTestAudioUrl]);

  useEffect(() => {
    if (!voiceStatus) return;
    setVoiceEndpoint(voiceStatus.config.apiEndpoint);
    setVoiceModel(voiceStatus.config.apiModel);
  }, [voiceStatus?.config.apiEndpoint, voiceStatus?.config.apiModel]);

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

  const handleSaveVoiceApi = async () => {
    setVoiceFeedback(null);
    try {
      await updateVoiceConfig({
        apiEndpoint: voiceEndpoint.trim(),
        apiModel: voiceModel.trim(),
        ...(voiceApiKey.trim() ? { apiKey: voiceApiKey.trim() } : {}),
      });
      setVoiceApiKey("");
      setVoiceFeedback("✅ SenseVoice API 配置已保存");
    } catch (err) {
      setVoiceFeedback(`❌ 保存失败：${formatIpcError(err)}`);
    }
  };

  const handleApplyVoicePreset = async (preset: VoiceApiPreset) => {
    const presetCfg = VOICE_API_PRESET_DEFAULTS[preset];
    setVoiceEndpoint(presetCfg.endpoint);
    setVoiceModel(presetCfg.model);
    setVoiceFeedback(null);
    await updateVoiceConfig({
      apiPreset: preset,
      apiEndpoint: presetCfg.endpoint,
      apiModel: presetCfg.model,
    });
  };

  const handleDownloadVoiceModel = async (source?: VoiceModelSource) => {
    setVoiceFeedback(null);
    try {
      await window.nexo.voice.downloadModel(source ? { source } : undefined);
      await refreshVoiceStatus();
      setVoiceFeedback("✅ SenseVoiceSmall 本地模型下载完成，可立即使用语音输入");
    } catch (err) {
      await refreshVoiceStatus();
      setVoiceFeedback(`❌ 下载失败：${formatIpcError(err)}`);
    }
  };

  const handlePickVoiceModelDir = async () => {
    setVoiceFeedback(null);
    const picked = await window.nexo.voice.pickModelDir();
    if (!picked) return;
    const next = await updateVoiceConfig({ localModelDir: picked });
    if (next?.localModelReady) {
      setVoiceFeedback(`✅ 已加载本地模型目录：${picked}`);
    } else {
      setVoiceFeedback("⚠️ 所选目录未检测到 model.int8.onnx / model.onnx 与 tokens.txt");
    }
  };

  const handleTestVoice = async () => {
    setVoiceTesting(true);
    setVoiceFeedback("正在测试 SenseVoice 语音识别引擎...");
    try {
      const res = await window.nexo.voice.testConnection();
      setVoiceFeedback(res.ok ? `✅ ${res.message}` : `❌ ${res.message}`);
    } catch (err) {
      setVoiceFeedback(`❌ 测试失败：${formatIpcError(err)}`);
    } finally {
      setVoiceTesting(false);
    }
  };

  const handleCheckMicPermission = async () => {
    setVoiceFeedback(null);
    try {
      const res = await window.nexo.voice.requestMicPermission();
      await refreshMicDevices();
      setVoiceFeedback(
        res.granted
          ? "✅ 麦克风权限已授权，可以正常录音"
          : `⚠️ 麦克风权限状态：${res.status}，请在系统隐私设置中允许 Nexo 访问麦克风`
      );
    } catch (err) {
      setVoiceFeedback(`❌ 权限检查失败：${formatIpcError(err)}`);
    }
  };

  const handleToggleSelfTestRecord = async () => {
    if (selfTestState === "transcribing") return;

    if (selfTestState === "recording") {
      setSelfTestState("transcribing");
      setSelfTestResult("正在使用 SenseVoice 转写测试录音...");
      try {
        const recorded = await selfTestRecorderRef.current!.stop();
        const rawBytes = Uint8Array.from(atob(recorded.wavBase64), (c) => c.charCodeAt(0));
        const nextUrl = URL.createObjectURL(new Blob([rawBytes], { type: "audio/wav" }));
        setSelfTestAudioUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return nextUrl;
        });

        const res = await window.nexo.voice.transcribe({
          wavBase64: recorded.wavBase64,
          sampleRate: recorded.sampleRate,
        });
        const peakPct = Math.round(recorded.peakLevel * 100);
        setSelfTestResult(
          `识别结果：「${res.text || "(空)"}」 · 设备：${recorded.deviceLabel} · 时长 ${(recorded.audioDurationMs / 1000).toFixed(1)}s · 峰值 ${peakPct}% · 耗时 ${res.durationMs}ms`
        );
      } catch (err) {
        setSelfTestResult(`❌ 自测失败：${formatIpcError(err)}`);
      } finally {
        setSelfTestState("idle");
      }
      return;
    }

    setVoiceFeedback(null);
    setSelfTestResult(null);
    try {
      const perm = await window.nexo.voice.requestMicPermission();
      if (!perm.granted) {
        setVoiceFeedback("⚠️ 麦克风权限未授权，请先允许 Nexo 访问麦克风");
        return;
      }
      if (!selfTestRecorderRef.current) {
        selfTestRecorderRef.current = new BrowserVoiceRecorder();
      }
      await selfTestRecorderRef.current.start({
        deviceId: voiceStatus?.config.inputDeviceId ?? null,
      });
      await refreshMicDevices();
      setSelfTestState("recording");
    } catch (err) {
      setSelfTestState("idle");
      setVoiceFeedback(`❌ 启动自测录音失败：${formatIpcError(err)}`);
    }
  };

  const voiceDownload = voiceStatus?.download;
  const isVoiceDownloading =
    voiceDownload?.status === "downloading" || voiceDownload?.status === "extracting";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nexo 本地偏好与通知设置</DialogTitle>
          <DialogDescription>
            数据全部存储于本机（{settingsStatus?.dataDir ?? "~/.nexo"}），密钥使用系统钥匙串加密。
          </DialogDescription>
        </DialogHeader>

        <Tabs value={currentTab} onValueChange={handleTabChange}>
          {/* Segmented Pill Tabs */}
          <TabsList variant="pill" className="w-full">
            <TabsTrigger value="notifications" className="flex-1 gap-1.5 py-2">
              <Bell className="h-3.5 w-3.5" />
              通知推送
            </TabsTrigger>
            <TabsTrigger value="runtime" className="flex-1 gap-1.5 py-2">
              <KeyRound className="h-3.5 w-3.5" />
              引擎与密钥
            </TabsTrigger>
            <TabsTrigger value="skills" className="flex-1 gap-1.5 py-2">
              <BookOpen className="h-3.5 w-3.5" />
              Skills ({skills.length})
            </TabsTrigger>
            <TabsTrigger value="voice" className="flex-1 gap-1.5 py-2">
              <Mic className="h-3.5 w-3.5" />
              语音输入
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
                        {ch.lastStatus === "ok" && <Badge variant="success">正常</Badge>}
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
              <div className="overflow-hidden rounded-[6px] border border-hairline bg-card">
                <div className="border-b border-hairline bg-soft-cloud px-3.5 py-2 text-[11px] font-medium text-ink">
                  最近推送记录
                </div>
                <div className="max-h-32 divide-y divide-hairline overflow-y-auto text-xs">
                  {notificationLogs.slice(0, 8).map((log) => (
                    <div key={log.id} className="flex items-center justify-between gap-2 px-3.5 py-2">
                      <span className="truncate text-charcoal">{log.title}</span>
                      <Badge variant={log.ok ? "success" : "destructive"} className="text-[10px]">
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
                    <Badge variant={ccSwitchStatus?.available ? "default" : "outline"}>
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
                  <div className="max-h-44 divide-y divide-hairline overflow-y-auto rounded-[6px] border border-hairline bg-card">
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

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium text-ink">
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

                <div className="flex items-center gap-3 pt-1">
                  <Button size="sm" onClick={() => void handleSaveKeys()}>
                    <Check className="h-3.5 w-3.5" />
                    保存密钥
                  </Button>
                  {savedNotice && <Badge variant="default">{savedNotice}</Badge>}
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
                  <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-6 text-center text-steel">
                    暂未发现本地 SKILL.md，可在下方新建自定义 Skill。
                  </div>
                ) : (
                  <div className="max-h-52 divide-y divide-hairline overflow-y-auto rounded-[6px] border border-hairline bg-card">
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

          <TabsContent value="voice" className="space-y-4">
            {voiceFeedback && (
              <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-2.5 text-xs font-medium text-ink">
                {voiceFeedback}
              </div>
            )}

            <Card>
              <CardHeader className="pb-2.5">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-1.5 text-[13px]">
                    <Mic className="h-4 w-4 text-ink" />
                    SenseVoice 语音识别引擎
                  </CardTitle>
                  <Badge variant={voiceStatus?.ready ? "success" : "outline"}>
                    {voiceStatus?.ready ? "已就绪" : "待配置"}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-graphite">推理模式</span>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant={voiceStatus?.config.mode !== "api" ? "default" : "secondary"}
                      onClick={() => void updateVoiceConfig({ mode: "local" })}
                    >
                      <Cpu className="h-3.5 w-3.5" />
                      本地离线 (ONNX)
                    </Button>
                    <Button
                      size="sm"
                      variant={voiceStatus?.config.mode === "api" ? "default" : "secondary"}
                      onClick={() => void updateVoiceConfig({ mode: "api" })}
                    >
                      <Cloud className="h-3.5 w-3.5" />
                      HTTP API
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-graphite">识别语种</span>
                  <div className="flex flex-wrap gap-1.5">
                    {VOICE_LANGUAGES.map((item) => (
                      <Button
                        key={item.value}
                        size="sm"
                        className="h-7 px-2.5 text-[11px]"
                        variant={voiceStatus?.config.language === item.value ? "default" : "secondary"}
                        onClick={() => void updateVoiceConfig({ language: item.value })}
                      >
                        {item.label}
                      </Button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3 rounded-[6px] bg-soft-cloud px-3.5 py-2.5">
                    <div>
                      <div className="font-medium text-ink">逆文本标准化 (ITN)</div>
                      <div className="text-[11px] text-graphite">
                        自动将口语数字、日期与标点规整为书面格式
                      </div>
                    </div>
                    <Switch
                      checked={voiceStatus?.config.useItn ?? true}
                      onCheckedChange={(checked) => void updateVoiceConfig({ useItn: checked })}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-[6px] bg-soft-cloud px-3.5 py-2.5">
                    <div>
                      <div className="font-medium text-ink">识别完成后自动发送消息</div>
                      <div className="text-[11px] text-graphite">
                        默认关闭：识别文本先填入聊天输入框，方便修改或配合 @ / 命令发送
                      </div>
                    </div>
                    <Switch
                      checked={voiceStatus?.config.autoSend ?? false}
                      onCheckedChange={(checked) => void updateVoiceConfig({ autoSend: checked })}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-graphite">输入麦克风设备</span>
                    <button
                      type="button"
                      onClick={() => void refreshMicDevices()}
                      className="text-[11px] text-steel transition-colors hover:text-ink cursor-pointer"
                    >
                      刷新设备列表
                    </button>
                  </div>
                  <select
                    value={voiceStatus?.config.inputDeviceId ?? ""}
                    onChange={(e) => void updateVoiceConfig({ inputDeviceId: e.target.value || null })}
                    className="flex h-8 w-full rounded-[6px] border border-hairline bg-canvas px-2.5 text-xs text-ink outline-none focus:border-ink/40"
                  >
                    <option value="">系统默认麦克风</option>
                    {micDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2 rounded-[6px] border border-hairline bg-card px-3.5 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-ink">录音试听与识别自测</div>
                      <div className="text-[11px] text-steel">
                        录制一段测试语音，可回放实际送入 SenseVoice 的 16kHz 音频并查看转写结果
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant={selfTestState === "recording" ? "destructive" : "secondary"}
                      disabled={selfTestState === "transcribing" || !voiceStatus?.ready}
                      onClick={() => void handleToggleSelfTestRecord()}
                    >
                      {selfTestState === "transcribing" ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          识别中...
                        </>
                      ) : selfTestState === "recording" ? (
                        <>
                          <Square className="h-3 w-3 fill-current" />
                          停止并识别
                        </>
                      ) : (
                        <>
                          <Mic className="h-3.5 w-3.5" />
                          开始录音测试
                        </>
                      )}
                    </Button>
                  </div>
                  {selfTestResult && (
                    <div className="rounded-[4px] bg-soft-cloud px-2.5 py-1.5 text-[11px] text-ink">
                      {selfTestResult}
                    </div>
                  )}
                  {selfTestAudioUrl && (
                    <audio controls src={selfTestAudioUrl} className="h-8 w-full" />
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-steel">
                    快捷键：<code className="rounded bg-soft-cloud px-1.5 py-0.5 text-ink">⌘⇧V</code>{" "}
                    开始/停止录音 · <code className="rounded bg-soft-cloud px-1.5 py-0.5 text-ink">Esc</code> 取消
                  </span>
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => void handleCheckMicPermission()}>
                      <ShieldCheck className="h-3.5 w-3.5" />
                      检查麦克风
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={voiceTesting || isVoiceDownloading}
                      onClick={() => void handleTestVoice()}
                    >
                      {voiceTesting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      测试引擎
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>

            {voiceStatus?.config.mode !== "api" ? (
              <Card>
                <CardHeader className="pb-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="flex items-center gap-1.5 text-[13px]">
                      <Cpu className="h-4 w-4 text-ink" />
                      本地 SenseVoiceSmall ONNX 模型（sherpa-onnx）
                    </CardTitle>
                    <Badge variant={voiceStatus?.localModelReady ? "success" : "outline"}>
                      {voiceStatus?.localModelReady ? "模型已安装" : "未下载"}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <div className="rounded-[6px] bg-soft-cloud px-3.5 py-2.5 space-y-1">
                    <div className="text-[11px] text-graphite">
                      模型目录：<span className="break-all font-mono text-ink">{voiceStatus?.resolvedModelDir ?? "~/.nexo/models/sensevoice"}</span>
                    </div>
                    <div className="text-[11px] text-steel">
                      {voiceStatus?.localModelReady
                        ? `已检测到模型文件：${voiceStatus.localModelFile?.split("/").pop() ?? "model.int8.onnx"} + tokens.txt`
                        : "支持 SenseVoiceSmall int8 量化模型（中/英/日/韩/粤多语种，完全离线、免 Python 与 API Key）"}
                    </div>
                    {!voiceStatus ? (
                      <div className="text-[11px] text-destructive">
                        未连接到主进程语音服务（如在开发模式刚更新代码，请重启 pnpm dev 以重新加载主进程与 Preload）。
                      </div>
                    ) : (
                      !voiceStatus.localRuntimeAvailable && (
                        <div className="text-[11px] text-destructive">
                          未检测到本机 sherpa-onnx-node 原生运行时
                          {voiceStatus.localRuntimeError ? `（${voiceStatus.localRuntimeError}）` : ""}
                          ，请检查依赖或切换至 HTTP API 模式。
                        </div>
                      )
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-graphite">下载源</span>
                    <div className="flex gap-1.5">
                      <Button
                        size="sm"
                        className="h-7 px-2.5 text-[11px]"
                        variant={(voiceStatus?.config.modelSource ?? "github") === "github" ? "default" : "secondary"}
                        disabled={isVoiceDownloading}
                        onClick={() => void updateVoiceConfig({ modelSource: "github" })}
                      >
                        GitHub 官方
                      </Button>
                      <Button
                        size="sm"
                        className="h-7 px-2.5 text-[11px]"
                        variant={voiceStatus?.config.modelSource === "hf_mirror" ? "default" : "secondary"}
                        disabled={isVoiceDownloading}
                        onClick={() => void updateVoiceConfig({ modelSource: "hf_mirror" })}
                      >
                        国内镜像 (hf-mirror)
                      </Button>
                    </div>
                  </div>

                  {isVoiceDownloading && voiceDownload && (
                    <div className="space-y-1.5 rounded-[6px] border border-hairline bg-card px-3.5 py-2.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate font-medium text-ink">
                          {voiceDownload.message ?? "正在下载模型..."}
                        </span>
                        <span className="shrink-0 font-mono text-steel tabular-nums">
                          {voiceDownload.percent}%
                          {voiceDownload.totalBytes > 0
                            ? ` · ${formatMegabytes(voiceDownload.downloadedBytes)} / ${formatMegabytes(voiceDownload.totalBytes)}`
                            : voiceDownload.downloadedBytes > 0
                              ? ` · ${formatMegabytes(voiceDownload.downloadedBytes)}`
                              : ""}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-soft-cloud">
                        <div
                          className="h-full rounded-full bg-primary transition-[width] duration-200"
                          style={{ width: `${Math.max(4, voiceDownload.percent)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    {isVoiceDownloading ? (
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => void window.nexo.voice.cancelDownload()}
                      >
                        <X className="h-3.5 w-3.5" />
                        取消下载
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        onClick={() => void handleDownloadVoiceModel(voiceStatus?.config.modelSource)}
                      >
                        <Download className="h-3.5 w-3.5" />
                        {voiceStatus?.localModelReady ? "重新下载模型 (int8)" : "一键下载 SenseVoiceSmall (int8)"}
                      </Button>
                    )}

                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isVoiceDownloading}
                      onClick={() => void handlePickVoiceModelDir()}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      选择本地目录
                    </Button>

                    {voiceStatus?.config.localModelDir && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isVoiceDownloading}
                        onClick={() => void updateVoiceConfig({ localModelDir: null })}
                      >
                        恢复默认目录
                      </Button>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-graphite">推理线程数（CPU）</span>
                    <div className="flex gap-1.5">
                      {[1, 2, 4, 8].map((n) => (
                        <Button
                          key={n}
                          size="sm"
                          className="h-7 w-9 px-0 text-[11px]"
                          variant={voiceStatus?.config.localThreads === n ? "default" : "secondary"}
                          onClick={() => void updateVoiceConfig({ localThreads: n })}
                        >
                          {n}
                        </Button>
                      ))}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <Card>
                <CardHeader className="pb-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="flex items-center gap-1.5 text-[13px]">
                      <Cloud className="h-4 w-4 text-ink" />
                      SenseVoice HTTP API 配置
                    </CardTitle>
                    <Badge variant={voiceStatus?.hasApiKey ? "success" : "outline"}>
                      {voiceStatus?.hasApiKey ? "API Key 已配置" : "未配置 Key"}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <div className="flex flex-wrap gap-1.5">
                    {(Object.keys(VOICE_API_PRESET_DEFAULTS) as VoiceApiPreset[]).map((preset) => (
                      <Button
                        key={preset}
                        size="sm"
                        variant={voiceStatus?.config.apiPreset === preset ? "default" : "secondary"}
                        onClick={() => void handleApplyVoicePreset(preset)}
                      >
                        {VOICE_API_PRESET_DEFAULTS[preset].label}
                      </Button>
                    ))}
                  </div>

                  <p className="text-[11px] text-graphite">
                    {VOICE_API_PRESET_DEFAULTS[voiceStatus?.config.apiPreset ?? "siliconflow"].hint}
                  </p>

                  <div className="space-y-1.5">
                    <label className="font-medium text-ink">接口地址（Endpoint URL）</label>
                    <Input
                      value={voiceEndpoint}
                      onChange={(e) => setVoiceEndpoint(e.target.value)}
                      placeholder="https://api.siliconflow.cn/v1/audio/transcriptions"
                    />
                  </div>

                  {voiceStatus?.config.apiPreset !== "funasr_fastapi" && (
                    <div className="space-y-1.5">
                      <label className="font-medium text-ink">模型名称（Model）</label>
                      <Input
                        value={voiceModel}
                        onChange={(e) => setVoiceModel(e.target.value)}
                        placeholder="FunAudioLLM/SenseVoiceSmall"
                      />
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <label className="font-medium text-ink">
                      API Key（{voiceStatus?.config.apiPreset === "siliconflow" ? "必填" : "可选，自建免鉴权可留空"} · 系统钥匙串加密）
                    </label>
                    <Input
                      type="password"
                      value={voiceApiKey}
                      onChange={(e) => setVoiceApiKey(e.target.value)}
                      placeholder={voiceStatus?.hasApiKey ? "已保存（输入新密钥可覆盖）" : "sk-..."}
                    />
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <Button size="sm" onClick={() => void handleSaveVoiceApi()} disabled={!voiceEndpoint.trim()}>
                      <Check className="h-3.5 w-3.5" />
                      保存 API 配置
                    </Button>
                    {voiceStatus?.hasApiKey && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-steel hover:text-destructive"
                        onClick={async () => {
                          await updateVoiceConfig({ apiKey: "" });
                          setVoiceFeedback("已清除 SenseVoice API Key");
                        }}
                      >
                        清除密钥
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
