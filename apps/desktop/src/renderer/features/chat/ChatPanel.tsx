import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  ArrowUpRight,
  AtSign,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  FolderGit2,
  Image as ImageIcon,
  Loader2,
  Mic,
  PanelLeft,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  Settings2,
  ShieldAlert,
  Square,
  Terminal,
  User,
  UserCog,
  Users,
  Wrench,
  X,
} from "lucide-react";
import {
  estimateModelContextWindow,
  formatCompactTokens,
  getAgentStatusLabel,
  getContextUsagePercent,
  type Agent,
  type Message,
  type MessageAttachment,
  type SlashCommandDefinition,
} from "@nexo/shared";
import { MarkdownContent } from "@/components/MarkdownContent";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/input";
import { AgentFormDialog } from "@/features/team/AgentFormDialog";
import { TeamAgentsDialog } from "@/features/team/TeamAgentsDialog";
import { formatIpcError, getAgentVisualIdentity, resolveAgentIcon } from "@/lib/agentTheme";
import {
  applySlashCommandCompletion,
  extractActiveSlashQuery,
  filterSlashCommands,
} from "@/lib/slashAutocomplete";
import {
  BrowserVoiceRecorder,
  formatRecordingDuration,
  insertTranscriptIntoDraft,
} from "@/lib/voiceRecorder";
import { cn } from "@/lib/utils";
import { useNexoStore } from "@/stores/useNexoStore";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

function AttachmentKindIcon({ kind }: { kind: MessageAttachment["kind"] }) {
  if (kind === "image") return <ImageIcon className="h-3.5 w-3.5 shrink-0 text-ink" />;
  if (kind === "text") return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-graphite" />;
  return <FileText className="h-3.5 w-3.5 shrink-0 text-graphite" />;
}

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

function StatusDot({ status }: { status: Agent["status"] }) {
  const dotClass =
    status === "idle"
      ? "bg-steel/60"
      : status === "running"
        ? "bg-ink animate-pulse"
        : status === "waiting"
          ? "bg-accent-ember"
          : status === "paused"
            ? "bg-ash"
            : "bg-destructive";
  return <span className={cn("inline-block h-1.5 w-1.5 shrink-0 rounded-full", dotClass)} />;
}

function ContextRing({
  percent,
  size = 16,
  strokeWidth = 2,
  title,
  testId,
}: {
  percent: number | null;
  size?: number;
  strokeWidth?: number;
  title?: string;
  testId?: string;
}) {
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);
  const arcColor =
    clamped >= 85
      ? "text-destructive"
      : clamped >= 70
        ? "text-amber-500"
        : "text-ink";

  return (
    <span
      title={title}
      data-testid={testId}
      role="progressbar"
      aria-label={title ?? "上下文容量"}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      className="inline-flex shrink-0 items-center justify-center"
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="text-hairline"
        />
        {clamped > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className={cn("transition-[stroke-dashoffset] duration-300", arcColor)}
          />
        )}
      </svg>
    </span>
  );
}

function statusTextColor(status: Agent["status"]): string {
  switch (status) {
    case "idle":
      return "text-steel";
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

export function ChatPanel({
  headerActions,
  onOpenVoiceSettings,
}: {
  headerActions?: React.ReactNode;
  onOpenVoiceSettings?: () => void;
}) {
  const {
    teams,
    activeTeamId,
    windowMode,
    detachedTeamIds,
    agents,
    messages,
    pendingApprovals,
    streamingByAgent,
    slashCommands,
    voiceStatus,
    bannerNotice,
    dismissBanner,
    sendHumanMessage,
    refreshSlashCommands,
    refreshVoiceStatus,
    decideApproval,
    openTeamWindow,
    dockTeamToMainWindow,
    selectedAgentId,
    inspectorOpen,
    setSelectedAgentId,
    setInspectorTab,
  } = useNexoStore();

  const team = teams.find((t) => t.id === activeTeamId);
  const isDetachedWindow = windowMode === "detached";
  const isTeamDetached = Boolean(team && detachedTeamIds.includes(team.id));
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [voiceState, setVoiceState] = useState<"idle" | "recording" | "transcribing">("idle");
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voiceElapsedMs, setVoiceElapsedMs] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceNeedsSetup, setVoiceNeedsSetup] = useState(false);
  const [previewDraft, setPreviewDraft] = useState(false);
  const [rosterCollapsed, setRosterCollapsed] = useState(false);
  const [showMentionMenu, setShowMentionMenu] = useState(false);
  const [slashButtonOpen, setSlashButtonOpen] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashCursorPos, setSlashCursorPos] = useState<number | undefined>(undefined);
  const [activeSlashIndex, setActiveSlashIndex] = useState(0);
  const [teamAgentsOpen, setTeamAgentsOpen] = useState(false);
  const [agentFormOpen, setAgentFormOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
  const [composerHeight, setComposerHeight] = useState(148);
  const [alignedRightSlotWidth, setAlignedRightSlotWidth] = useState<number | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const timelineContentRef = useRef<HTMLDivElement>(null);
  const composerOverlayRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const slashItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const voiceRecorderRef = useRef<BrowserVoiceRecorder | null>(null);
  const voiceActionRef = useRef<() => Promise<void>>(async () => undefined);

  const addAttachments = (incoming: MessageAttachment[]) => {
    if (incoming.length === 0) return;
    setAttachError(null);
    setAttachments((prev) => {
      const seen = new Set(prev.map((a) => a.path));
      const merged = [...prev];
      for (const item of incoming) {
        if (!seen.has(item.path)) {
          seen.add(item.path);
          merged.push(item);
        }
      }
      return merged;
    });
  };

  const ingestFileList = async (files: FileList | File[]) => {
    const fileArray = Array.from(files);
    if (fileArray.length === 0) return;
    setAttachError(null);

    const diskPaths: string[] = [];
    const memoryFiles: File[] = [];

    for (const file of fileArray) {
      const localPath = window.nexo.os.getPathForFile?.(file) ?? "";
      if (localPath) {
        diskPaths.push(localPath);
      } else {
        memoryFiles.push(file);
      }
    }

    try {
      const collected: MessageAttachment[] = [];
      if (diskPaths.length > 0) {
        const inspected = await window.nexo.os.inspectFiles(diskPaths);
        collected.push(...inspected);
      }
      for (const file of memoryFiles) {
        const base64 = await readFileAsBase64(file);
        const saved = await window.nexo.os.saveClipboardAttachment({
          name: file.name || "attachment",
          mimeType: file.type || "application/octet-stream",
          base64,
        });
        collected.push(saved);
      }
      addAttachments(collected);
    } catch (err) {
      setAttachError(formatIpcError(err));
    }
  };

  const handlePickFiles = async () => {
    setAttachError(null);
    try {
      const picked = await window.nexo.os.pickFiles();
      addAttachments(picked);
    } catch (err) {
      setAttachError(formatIpcError(err));
    }
  };

  const handleRemoveAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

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
  const streamingLength = streamingList.reduce((acc, s) => acc + s.text.length, 0);
  const runningCount = agents.filter((a) => a.status === "running").length;
  const waitingCount = agents.filter((a) => a.status === "waiting").length;
  const errorCount = agents.filter((a) => a.status === "error").length;
  const rosterSummary =
    runningCount > 0
      ? `${runningCount} 执行中`
      : waitingCount > 0
        ? `${waitingCount} 等待中`
        : errorCount > 0
          ? `${errorCount} 异常`
          : `${agents.length} 成员`;
  const rosterDotStatus: Agent["status"] =
    runningCount > 0
      ? "running"
      : errorCount > 0
        ? "error"
        : waitingCount > 0
          ? "waiting"
          : agents.length > 0 && agents.every((a) => a.status === "paused")
            ? "paused"
            : "idle";
  const peakContextAgent = agents.reduce<{
    agent: Agent;
    pct: number;
  } | null>((peak, agent) => {
    const pct = getContextUsagePercent(agent.contextUsage);
    if (pct === null) return peak;
    if (!peak || pct > peak.pct) return { agent, pct };
    return peak;
  }, null);
  const maxContextPct = peakContextAgent?.pct ?? null;
  const teamContextTooltip = peakContextAgent?.agent.contextUsage
    ? `最高上下文占用：${peakContextAgent.agent.name} ${formatCompactTokens(peakContextAgent.agent.contextUsage.usedTokens)} / ${formatCompactTokens(peakContextAgent.agent.contextUsage.windowTokens)} (${peakContextAgent.pct}%)`
    : "团队上下文容量：全部为新会话 (0%)";

  const activeSlashQuery = extractActiveSlashQuery(draft, slashCursorPos ?? draft.length);
  const filteredSlashCommands = filterSlashCommands(
    slashCommands,
    activeSlashQuery ? activeSlashQuery.query : ""
  );
  const showSlashMenu =
    !previewDraft &&
    !showMentionMenu &&
    (slashButtonOpen || (Boolean(activeSlashQuery) && !slashDismissed));

  useEffect(() => {
    setActiveSlashIndex(0);
  }, [activeSlashQuery?.query, showSlashMenu]);

  useEffect(() => {
    if (showSlashMenu && activeTeamId) {
      void refreshSlashCommands(activeTeamId);
    }
  }, [showSlashMenu, activeTeamId, refreshSlashCommands]);

  useEffect(() => {
    if (showSlashMenu) {
      slashItemRefs.current[activeSlashIndex]?.scrollIntoView({ block: "nearest" });
    }
  }, [activeSlashIndex, showSlashMenu]);

  useEffect(() => {
    if (voiceState !== "recording") {
      setVoiceElapsedMs(0);
      setVoiceLevel(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setVoiceElapsedMs(Date.now() - started);
    }, 200);
    return () => window.clearInterval(timer);
  }, [voiceState]);

  useEffect(() => {
    return () => {
      void voiceRecorderRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        void voiceActionRef.current();
      } else if (e.key === "Escape" && voiceState === "recording") {
        e.preventDefault();
        void voiceRecorderRef.current?.cancel();
        setVoiceState("idle");
        setVoiceError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [voiceState]);

  useEffect(() => {
    setAttachments([]);
    setAttachError(null);
    setVoiceError(null);
    setVoiceNeedsSetup(false);
    setSlashButtonOpen(false);
    setSlashDismissed(false);
  }, [activeTeamId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamingList.length]);

  useEffect(() => {
    if (streamingLength > 0) {
      bottomRef.current?.scrollIntoView({ behavior: "auto" });
    }
  }, [streamingLength]);

  useEffect(() => {
    const el = composerOverlayRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const syncHeight = () => {
      const next = Math.ceil(el.getBoundingClientRect().height);
      if (next > 0) {
        setComposerHeight((prev) => (prev === next ? prev : next));
      }
    };
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, [team?.id]);

  useEffect(() => {
    if (!headerActions) {
      setAlignedRightSlotWidth(null);
      return;
    }
    const headerEl = headerRef.current;
    const timelineEl = timelineContentRef.current;
    if (!headerEl || !timelineEl || typeof ResizeObserver === "undefined") return;
    const syncDivider = () => {
      const headerRect = headerEl.getBoundingClientRect();
      const timelineRect = timelineEl.getBoundingClientRect();
      const nextWidth = Math.round(headerRect.right - timelineRect.right + 1);
      if (nextWidth > 0) {
        setAlignedRightSlotWidth((prev) => (prev === nextWidth ? prev : nextWidth));
      }
    };
    syncDivider();
    const observer = new ResizeObserver(syncDivider);
    observer.observe(headerEl);
    observer.observe(timelineEl);
    window.addEventListener("resize", syncDivider);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncDivider);
    };
  }, [Boolean(headerActions), team?.id]);

  if (!team) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col bg-surface-chat">
        <header
          data-testid="chat-panel-header"
          className={cn(
            "titlebar-drag flex h-[var(--workbench-header-height)] shrink-0 items-center justify-between gap-3 border-b border-hairline bg-surface-titlebar px-5",
            isDetachedWindow && "pl-[84px]"
          )}
        >
          <span
            data-testid={isDetachedWindow ? "detached-window-title" : undefined}
            className="truncate text-[13px] font-medium text-steel"
          >
            {isDetachedWindow ? "团队窗体" : ""}
          </span>
          {headerActions}
        </header>
        <div className="flex flex-1 items-center justify-center bg-surface-chat text-sm text-steel">
          请选择或创建一个 AI 协作团队
        </div>
      </div>
    );
  }

  const handleSend = async () => {
    if (!draft.trim() && attachments.length === 0) return;
    const text = draft;
    const outgoingAttachments = attachments;
    setDraft("");
    setAttachments([]);
    setAttachError(null);
    setPreviewDraft(false);
    setShowMentionMenu(false);
    setSlashButtonOpen(false);
    setSlashDismissed(false);
    setSlashCursorPos(0);
    await sendHumanMessage(text, { attachments: outgoingAttachments });
  };

  const handleCancelVoice = async () => {
    await voiceRecorderRef.current?.cancel();
    setVoiceState("idle");
    setVoiceLevel(0);
    setVoiceElapsedMs(0);
    setVoiceError(null);
  };

  const handleToggleVoice = async () => {
    if (voiceState === "transcribing") return;

    if (voiceState === "recording") {
      const recorder = voiceRecorderRef.current;
      if (!recorder) {
        setVoiceState("idle");
        return;
      }
      setVoiceState("transcribing");
      setVoiceError(null);
      setVoiceNeedsSetup(false);
      try {
        const recorded = await recorder.stop();
        if (recorded.durationMs < 250 || recorded.audioDurationMs < 200) {
          setVoiceError("说话时间过短，请重试");
          setVoiceState("idle");
          return;
        }
        if (recorded.peakLevel < 0.008) {
          setVoiceError(
            `检测到录音几乎静音（当前设备：${recorded.deviceLabel}），请在语音设置中确认麦克风设备或调高输入音量。`
          );
          setVoiceNeedsSetup(true);
          setVoiceState("idle");
          return;
        }
        const result = await window.nexo.voice.transcribe({
          wavBase64: recorded.wavBase64,
          sampleRate: recorded.sampleRate,
        });
        const recognized = result.text.trim();
        if (!recognized) {
          setVoiceError("未识别到有效语音内容，请靠近麦克风重试");
          return;
        }

        const cursor = textareaRef.current?.selectionStart ?? slashCursorPos ?? draft.length;
        const { nextDraft, nextCursor } = insertTranscriptIntoDraft(draft, recognized, cursor);
        setDraft(nextDraft);
        setSlashCursorPos(nextCursor);
        setPreviewDraft(false);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(nextCursor, nextCursor);
          }
        });
      } catch (err) {
        const msg = formatIpcError(err);
        setVoiceError(msg);
        if (msg.includes("模型") || msg.includes("API") || msg.includes("配置")) {
          setVoiceNeedsSetup(true);
        }
      } finally {
        setVoiceState("idle");
      }
      return;
    }

    // Idle -> Start recording
    setVoiceError(null);
    setVoiceNeedsSetup(false);

    if (!window.nexo.voice) {
      setVoiceError("当前环境未启用 SenseVoice 语音接口");
      return;
    }

    const latestStatus = (await window.nexo.voice.getStatus().catch(() => null)) ?? voiceStatus;
    if (latestStatus) {
      void refreshVoiceStatus();
    }
    if (latestStatus && !latestStatus.ready) {
      const reason =
        latestStatus.config.mode === "local"
          ? latestStatus.localRuntimeAvailable
            ? "本地 SenseVoice 模型尚未下载，请先在「偏好设置 → 语音输入」中一键下载模型或切换为 HTTP API 模式。"
            : "未检测到本地 ONNX 运行时，请在「偏好设置 → 语音输入」中切换至 HTTP API 模式。"
          : "SenseVoice HTTP API 尚未配置完成，请前往「偏好设置 → 语音输入」填写 Endpoint 与 API Key。";
      setVoiceError(reason);
      setVoiceNeedsSetup(true);
      return;
    }

    try {
      const perm = await window.nexo.voice.requestMicPermission();
      if (!perm.granted) {
        setVoiceError("麦克风权限未授权，请在系统设置 → 隐私与安全性 → 麦克风 中允许 Nexo 访问麦克风。");
        return;
      }

      if (!voiceRecorderRef.current) {
        voiceRecorderRef.current = new BrowserVoiceRecorder();
      }
      await voiceRecorderRef.current.start({
        deviceId: latestStatus?.config.inputDeviceId ?? null,
        onLevel: (level) => setVoiceLevel(level),
      });
      setVoiceState("recording");
    } catch (err) {
      setVoiceState("idle");
      setVoiceError(`启动录音失败：${formatIpcError(err)}`);
    }
  };

  voiceActionRef.current = handleToggleVoice;

  const handleSelectSlashCommand = (cmd: SlashCommandDefinition) => {
    const { nextDraft, nextCursor } = applySlashCommandCompletion(draft, activeSlashQuery, cmd);
    setDraft(nextDraft);
    setSlashCursorPos(nextCursor);
    setSlashButtonOpen(false);
    setSlashDismissed(true);
    setShowMentionMenu(false);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const handleToggleSlashButton = () => {
    const nextOpen = !slashButtonOpen;
    setSlashButtonOpen(nextOpen);
    setSlashDismissed(false);
    if (nextOpen) {
      setShowMentionMenu(false);
      setPreviewDraft(false);
      void refreshSlashCommands(team.id);
    }
  };

  const handleInsertMention = (agentName: string) => {
    const cleaned = draft.endsWith("@") ? draft.slice(0, -1) : draft;
    const nextDraft = `${cleaned}@${agentName} `;
    setDraft(nextDraft);
    setSlashCursorPos(nextDraft.length);
    setShowMentionMenu(false);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextDraft.length, nextDraft.length);
      }
    });
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!isDraggingFiles) setIsDraggingFiles(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void ingestFileList(e.dataTransfer.files);
    }
  };

  return (
    <div
      className="relative flex h-full min-w-0 flex-1 flex-col bg-surface-chat"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDraggingFiles && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-surface-chat/85 backdrop-blur-[2px]">
          <div className="rounded-[6px] border-2 border-dashed border-ink/40 bg-canvas px-8 py-6 text-center shadow-modal space-y-1.5">
            <Paperclip className="mx-auto h-5 w-5 text-ink" />
            <div className="text-sm font-medium text-ink">释放鼠标以添加文件附件</div>
            <div className="text-xs text-graphite">支持代码、文档、日志与图片文件</div>
          </div>
        </div>
      )}

      {/* Unified Top Workbench Header — aligned with InspectorDrawer header divider */}
      <header
        ref={headerRef}
        data-testid="chat-panel-header"
        className={cn(
          "titlebar-drag flex h-[var(--workbench-header-height)] shrink-0 items-center justify-between gap-3 border-b border-hairline bg-surface-titlebar pl-5",
          headerActions ? "pr-0" : "pr-5",
          isDetachedWindow && "pl-[84px]"
        )}
      >
        <div className={cn("flex min-w-0 flex-1 items-center justify-between gap-3", headerActions && "pr-3")}>
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] bg-soft-cloud text-ink">
              <Users className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1
                  data-testid={isDetachedWindow ? "detached-window-title" : undefined}
                  className="truncate text-[14px] font-semibold leading-tight tracking-[-0.015em] text-ink"
                >
                  {team.name}
                </h1>
                <Badge variant="secondary" className="shrink-0 px-2 py-0 text-[10px] leading-[18px]">
                  {team.coordinatorMode === "dedicated_chief"
                    ? "Chief 统筹"
                    : team.coordinatorMode === "role_lead"
                      ? "Lead 协调"
                      : "手动 @ 路由"}
                </Badge>
                {isDetachedWindow && !inspectorOpen && (
                  <Badge variant="outline" className="hidden shrink-0 px-2 py-0 text-[10px] leading-[18px] lg:inline-flex">
                    独立窗体
                  </Badge>
                )}
              </div>
              <p className="mt-0.5 truncate text-[11px] leading-tight text-steel">
                1 位人类 · {agents.length} 位 Agent · {team.repoPath}
              </p>
            </div>
          </div>

          <div className="titlebar-no-drag flex shrink-0 items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              onClick={() => setTeamAgentsOpen(true)}
              title="管理团队 Agent 成员（新增、编辑、删除）"
            >
              <UserCog className="h-3.5 w-3.5 text-graphite" />
              成员管理
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              onClick={() => void window.nexo.os.openExternal("vscode", team.repoPath)}
              title="在 VS Code 中打开仓库"
            >
              <FolderGit2 className="h-3.5 w-3.5 text-graphite" />
              打开仓库
            </Button>
            {isDetachedWindow ? (
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => void dockTeamToMainWindow(team.id)}
                title="关闭此独立窗体并返回主窗口"
              >
                <PanelLeft className="h-3.5 w-3.5 text-graphite" />
                收回主窗体
              </Button>
            ) : (
              <Button
                variant={isTeamDetached ? "secondary" : "outline"}
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => void openTeamWindow(team.id)}
                title={isTeamDetached ? "切换到已打开的独立窗体" : "在独立单团队窗体中打开"}
              >
                <ExternalLink className={cn("h-3.5 w-3.5", isTeamDetached ? "text-ink" : "text-graphite")} />
                {isTeamDetached ? "聚焦独立窗体" : "独立窗体"}
              </Button>
            )}
          </div>
        </div>

        {headerActions && (
          <div
            className="flex shrink-0 items-center justify-end pr-3.5"
            style={alignedRightSlotWidth ? { minWidth: alignedRightSlotWidth } : undefined}
          >
            <span
              aria-hidden="true"
              data-testid="chat-header-right-divider"
              className="mr-auto h-4 w-px shrink-0 bg-hairline"
            />
            <div className="pl-2">{headerActions}</div>
          </div>
        )}
      </header>

      {/* Detached Window Status Strip in Main Window */}
      {!isDetachedWindow && isTeamDetached && (
        <div
          data-testid="detached-team-banner"
          className="flex items-center justify-between gap-3 border-b border-hairline bg-soft-cloud px-6 py-2 text-xs text-ink"
        >
          <div className="flex min-w-0 items-center gap-2">
            <ExternalLink className="h-3.5 w-3.5 shrink-0 text-ink" />
            <span className="truncate font-medium text-ink">
              此团队已在独立窗体中打开，消息与 Agent 状态实时同步
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="h-6 px-2.5 text-xs"
              onClick={() => void openTeamWindow(team.id)}
            >
              聚焦窗体
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2.5 text-xs"
              onClick={() => void dockTeamToMainWindow(team.id)}
            >
              收回主窗体
            </Button>
          </div>
        </div>
      )}

      {/* Ember Guardrail Notice Strip */}
      {bannerNotice && (
        <div className="px-6 pt-3">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 rounded-[6px] border border-danger-border bg-danger-soft px-4 py-2.5 text-xs font-medium text-destructive">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{bannerNotice}</span>
            </div>
            <button
              type="button"
              onClick={dismissBanner}
              className="rounded-full bg-destructive/10 px-2.5 py-1 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/15 cursor-pointer"
            >
              关闭
            </button>
          </div>
        </div>
      )}

      {/* Message Timeline with Top-Right Floating Team Status Card */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* Top-Right Floating Live Agent Status Roster */}
        <div className="pointer-events-none absolute right-5 top-3.5 z-20 flex justify-end">
          {rosterCollapsed ? (
            <button
              type="button"
              data-testid="team-status-floating-panel"
              onClick={() => setRosterCollapsed(false)}
              aria-label="展开团队状态浮窗"
              title="展开团队状态浮窗"
              className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-hairline bg-canvas/96 px-3.5 py-1.5 text-xs text-ink shadow-lift backdrop-blur-md transition-colors hover:bg-soft-cloud cursor-pointer"
            >
              <span className="flex items-center gap-1">
                {agents.length > 0 ? (
                  agents.slice(0, 6).map((agent) => <StatusDot key={agent.id} status={agent.status} />)
                ) : (
                  <StatusDot status="idle" />
                )}
              </span>
              <span className="font-medium">团队状态</span>
              <span className="text-steel">· {rosterSummary}</span>
              <span
                title={teamContextTooltip}
                className={cn(
                  "inline-flex h-5 w-5 items-center justify-center rounded-full",
                  maxContextPct !== null && maxContextPct >= 85 && "bg-danger-soft"
                )}
              >
                <ContextRing
                  percent={maxContextPct}
                  size={15}
                  strokeWidth={2}
                  title={teamContextTooltip}
                  testId="team-status-context-ring"
                />
              </span>
              <ChevronDown className="h-3.5 w-3.5 text-steel" />
            </button>
          ) : (
            <div
              data-testid="team-status-floating-panel"
              className="pointer-events-auto w-[312px] max-w-[calc(100%-2rem)] overflow-hidden rounded-[6px] border border-hairline bg-canvas/96 shadow-modal backdrop-blur-md"
            >
              <div className="flex items-center justify-between gap-2 border-b border-hairline px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <StatusDot status={rosterDotStatus} />
                  <span className="text-xs font-semibold text-ink">团队状态</span>
                  <span className="truncate text-[11px] text-steel">{rosterSummary}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span
                    title={teamContextTooltip}
                    className={cn(
                      "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full",
                      maxContextPct !== null && maxContextPct >= 85 && "bg-danger-soft"
                    )}
                  >
                    <ContextRing
                      percent={maxContextPct}
                      size={16}
                      strokeWidth={2}
                      title={teamContextTooltip}
                      testId="team-status-context-ring"
                    />
                  </span>
                  <div className="flex w-12 shrink-0 justify-end">
                    <button
                      type="button"
                      onClick={() => setRosterCollapsed(true)}
                      aria-label="收起团队状态浮窗"
                      title="收起团队状态浮窗"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-steel transition-colors hover:bg-soft-cloud hover:text-ink cursor-pointer"
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="max-h-[240px] overflow-y-auto p-1.5 space-y-0.5">
                {agents.length === 0 ? (
                  <div className="px-2.5 py-2 text-center text-[11px] text-steel">暂无团队成员</div>
                ) : (
                  agents.map((agent) => {
                    const isInspected = inspectorOpen && selectedAgentId === agent.id;
                    const contextPct = getContextUsagePercent(agent.contextUsage);
                    const fallbackWindow = estimateModelContextWindow(agent.runtime, agent.model);
                    const contextDetail =
                      agent.contextUsage && contextPct !== null
                        ? `上下文 ${formatCompactTokens(agent.contextUsage.usedTokens)} / ${formatCompactTokens(agent.contextUsage.windowTokens)} (${contextPct}%)`
                        : `上下文 0 / ${formatCompactTokens(fallbackWindow)} (0% · 新会话)`;
                    return (
                      <div
                        key={agent.id}
                        data-testid={`team-status-agent-row-${agent.id}`}
                        title={`${agent.name} · ${agent.runtime === "claude" ? "Claude Code" : "Codex"} · ${contextDetail} · 点击查看工作区`}
                        onClick={() => {
                          setSelectedAgentId(agent.id);
                          setInspectorTab("diff");
                        }}
                        className={cn(
                          "group flex h-8 cursor-pointer items-center justify-between gap-2 rounded-[6px] px-2.5 transition-colors duration-150",
                          isInspected ? "bg-soft-cloud" : "hover:bg-soft-cloud/70"
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <StatusDot status={agent.status} />
                          <span className="truncate text-xs font-medium text-ink">{agent.name}</span>
                          {agent.isCoordinator && (
                            <Badge variant="default" className="px-1.5 py-0 text-[9px]">
                              {agent.role === "chief" ? "Chief" : "Lead"}
                            </Badge>
                          )}
                          <span className="shrink-0 text-[10px] text-steel">
                            {agent.runtime === "claude" ? "Claude" : "Codex"}
                          </span>
                          {(agent.queueDepth ?? 0) > 0 && (
                            <span className="shrink-0 text-[10px] text-steel">· 排队 {agent.queueDepth}</span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <div className="hidden items-center gap-0.5 group-hover:flex">
                            <button
                              type="button"
                              className="flex h-5 w-5 items-center justify-center rounded-full bg-card text-graphite transition-colors hover:bg-surface-pill hover:text-ink cursor-pointer"
                              title="编辑 Agent"
                              aria-label={`编辑 ${agent.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditAgent(agent);
                              }}
                            >
                              <Pencil className="h-2.5 w-2.5" />
                            </button>
                            {agent.status === "paused" ? (
                              <button
                                type="button"
                                className="flex h-5 w-5 items-center justify-center rounded-full bg-card text-graphite transition-colors hover:bg-surface-pill hover:text-ink cursor-pointer"
                                title="恢复 Agent"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void window.nexo.agent.resume(agent.id);
                                }}
                              >
                                <Play className="h-2.5 w-2.5" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="flex h-5 w-5 items-center justify-center rounded-full bg-card text-graphite transition-colors hover:bg-surface-pill hover:text-ink cursor-pointer"
                                title="暂停 Agent"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void window.nexo.agent.pause(agent.id);
                                }}
                              >
                                <Pause className="h-2.5 w-2.5" />
                              </button>
                            )}
                          </div>
                          <span
                            title={contextDetail}
                            data-testid={`agent-context-usage-${agent.id}`}
                            className={cn(
                              "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full",
                              contextPct !== null && contextPct >= 85 && "bg-danger-soft"
                            )}
                          >
                            <ContextRing
                              percent={contextPct}
                              size={16}
                              strokeWidth={2}
                              title={contextDetail}
                            />
                          </span>
                          <span
                            className={cn(
                              "w-12 shrink-0 whitespace-nowrap text-right text-[11px] font-medium",
                              statusTextColor(agent.status)
                            )}
                          >
                            {getAgentStatusLabel(agent)}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        <div
          className="flex-1 overflow-y-auto px-7 pt-6 [scrollbar-gutter:stable]"
          style={{ paddingBottom: composerHeight + 24 }}
        >
          <div ref={timelineContentRef} data-testid="chat-timeline-content" className="mx-auto max-w-[704px] space-y-5">
            {/* OpenAI Editorial Empty State */}
            {messages.length === 0 && streamingList.length === 0 && (
              <div className="py-6 space-y-8">
                <div className="mx-auto max-w-xl text-center space-y-3">
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-3 py-1 text-[11px] font-medium text-steel">
                    <span className="h-1.5 w-1.5 rounded-full bg-ink" />
                    Multi-Agent Collaborative Workspace
                  </div>
                  <h2 className="text-[28px] font-semibold leading-[1.21] tracking-[-0.02em] text-ink">
                    团队已就绪（全部候命 · 零推理消耗）
                  </h2>
                  <p className="text-[14px] leading-[1.65] text-graphite">
                    直接输入目标需求由默认协调者拆解，或使用{" "}
                    <span className="inline-flex items-center rounded-[4px] bg-soft-cloud px-1.5 py-0.5 text-[12.5px] font-medium text-ink">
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

                {/* OpenAI Story-Card Role Grid — Full-bleed gradient mesh artwork on 6px paper cards */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-steel">团队角色 · 点击快速 @ 提及</span>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-steel">{agents.length} 位成员</span>
                      <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={openCreateAgent}>
                        <Plus className="h-3 w-3 text-ink" />
                        新增 Agent
                      </Button>
                    </div>
                  </div>
                  {agents.length > 0 ? (
                    <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
                      {agents.map((agent, idx) => {
                        const identity = getAgentVisualIdentity(agent, idx);
                        const IconComp = resolveAgentIcon(agent.avatarIcon);
                        return (
                          <button
                            key={agent.id}
                            type="button"
                            onClick={() => handleInsertMention(agent.name)}
                            className="group flex flex-col overflow-hidden rounded-[6px] border border-hairline bg-canvas text-left transition-colors duration-150 hover:border-ink/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                          >
                            {/* Full-bleed OpenAI gradient mesh artwork header */}
                            <div
                              className={cn(
                                "relative flex h-[76px] w-full items-start justify-between p-3",
                                identity.meshClass
                              )}
                            >
                              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/20 backdrop-blur-[2px]">
                                <IconComp className="h-4 w-4 text-white" />
                              </span>
                              {agent.isCoordinator && (
                                <span className="rounded-full bg-canvas/92 px-2 py-0.5 text-[10px] font-medium text-ink">
                                  {agent.role === "chief" ? "Chief" : "Lead"}
                                </span>
                              )}
                            </div>

                            {/* Editorial title + eyebrow on canvas */}
                            <div className="flex flex-1 flex-col justify-between p-3.5 space-y-1.5">
                              <div className="text-[11px] font-medium leading-none text-steel">
                                {agent.runtime === "claude" ? "Claude Code" : "Codex"}
                              </div>
                              <div className="text-[14px] font-medium leading-snug tracking-[-0.01em] text-ink">
                                {agent.name}
                              </div>
                              <div className="text-[11.5px] leading-snug text-graphite">
                                {identity.tag}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-8 text-center text-xs text-steel">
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
                <div key={stream.runId} className="flex items-start gap-3">
                  <AgentRoleIcon agent={agent} />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-[12.5px] font-semibold text-ink">{agent.name}</span>
                      <span className="text-[11px] text-steel">
                        {agent.runtime === "claude" ? "Claude Code" : "Codex"}
                      </span>
                      <Badge variant="default" className="text-[10px]">
                        实时生成中…
                      </Badge>
                    </div>
                    <div className="rounded-[6px] border border-ink/25 bg-card px-4 py-3 text-[13.5px] leading-[1.6] tracking-[-0.005em] text-charcoal">
                      {stream.thinking && (
                        <p className="mb-2.5 rounded-[6px] bg-soft-cloud px-3 py-2 text-xs text-steel whitespace-pre-wrap">
                          {stream.thinking}
                        </p>
                      )}
                      {stream.text ? (
                        <MarkdownContent content={stream.text} streaming />
                      ) : (
                        <p className="text-steel">正在思考并调用工具…</p>
                      )}
                      {stream.toolSteps.length > 0 && (
                        <div className="mt-3 space-y-1.5 border-t border-hairline pt-2.5">
                          {stream.toolSteps.map((step) => (
                            <div key={step.callId} className="flex items-center gap-2 text-xs text-steel">
                              <Wrench className="h-3 w-3 shrink-0 text-graphite" />
                              <span className="rounded-[4px] bg-soft-cloud px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink">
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
                  className="rounded-[6px] border border-danger-border bg-card p-5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                      <ShieldAlert className="h-4 w-4 text-destructive" />
                      <span>高危操作待审批 · {agent?.name ?? "Agent"}</span>
                    </div>
                    <Badge variant="destructive">等待审批</Badge>
                  </div>
                  <p className="text-[13px] font-medium text-ink">{approval.title}</p>
                  <pre className="overflow-x-auto rounded-[6px] border border-hairline bg-surface-code p-3 font-mono text-xs text-charcoal">
                    {JSON.stringify(approval.payload, null, 2)}
                  </pre>
                  <div className="flex items-center gap-2 pt-1">
                    <Button size="sm" variant="default" onClick={() => void decideApproval(approval.id, true)}>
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

        {/* Floating Prompt Composer — ChatGPT-style split backdrop: upper half transparent, lower half opaque */}
        <div
          ref={composerOverlayRef}
          data-testid="chat-composer-backdrop"
          className="pointer-events-none absolute bottom-0 left-0 right-[6px] z-20 bg-transparent px-6 pb-5 pt-2"
        >
          <div
            aria-hidden="true"
            data-testid="chat-composer-lower-mask"
            className="pointer-events-none absolute inset-x-0 bottom-0 top-1/2 bg-surface-chat"
          />
          <div className="relative mx-auto max-w-[712px]">
            {showSlashMenu && (
              <div
                data-testid="slash-command-menu"
                className="pointer-events-auto absolute bottom-full left-0 z-30 mb-2.5 w-full max-w-[460px] rounded-[6px] border border-hairline bg-popover p-1.5 text-popover-foreground shadow-modal"
              >
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] text-steel">
                <span className="font-medium text-ink">Slash Commands</span>
                <span>↑↓ 选择 · Tab/Enter 补全 · Esc 关闭</span>
              </div>
              {filteredSlashCommands.length === 0 ? (
                <div className="px-2.5 py-3 text-center text-xs text-steel">
                  没有匹配的命令{activeSlashQuery?.query ? `（/${activeSlashQuery.query}）` : ""}
                </div>
              ) : (
                <div className="max-h-64 overflow-y-auto space-y-0.5">
                  {filteredSlashCommands.map((cmd, idx) => {
                    const isActive = idx === activeSlashIndex;
                    const kindLabel =
                      cmd.kind === "builtin"
                        ? "内置"
                        : cmd.kind === "skill"
                          ? "Skill"
                          : cmd.source === "project"
                            ? "项目"
                            : cmd.source === "nexo"
                              ? "Nexo"
                              : "用户";
                    return (
                      <button
                        key={`${cmd.kind}:${cmd.name}`}
                        ref={(el) => {
                          slashItemRefs.current[idx] = el;
                        }}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectSlashCommand(cmd);
                        }}
                        onMouseEnter={() => setActiveSlashIndex(idx)}
                        className={cn(
                          "flex w-full flex-col gap-0.5 rounded-[6px] px-2.5 py-2 text-left transition-colors cursor-pointer",
                          isActive ? "bg-soft-cloud" : "hover:bg-soft-cloud/60"
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="font-mono text-xs font-semibold text-ink">
                              /{cmd.name}
                            </span>
                            {cmd.argumentHint && (
                              <span className="truncate font-mono text-[11px] text-steel">
                                {cmd.argumentHint}
                              </span>
                            )}
                          </div>
                          <Badge
                            variant={cmd.kind === "builtin" ? "default" : "secondary"}
                            className="shrink-0 px-1.5 py-0 text-[10px]"
                          >
                            {kindLabel}
                          </Badge>
                        </div>
                        <p className="truncate text-[11.5px] text-graphite">{cmd.description}</p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {showMentionMenu && (
            <div className="pointer-events-auto absolute bottom-full left-0 z-30 mb-2.5 w-72 rounded-[6px] border border-hairline bg-popover p-1.5 text-popover-foreground shadow-modal">
              <div className="px-2.5 py-1.5 text-[11px] font-medium text-steel">直达指定 Agent</div>
              <div className="space-y-0.5">
                {agents.map((a, idx) => {
                  const identity = getAgentVisualIdentity(a, idx);
                  return (
                    <button
                      key={a.id}
                      onClick={() => handleInsertMention(a.name)}
                      className="flex w-full items-center justify-between rounded-[6px] px-2.5 py-2 text-xs font-medium text-ink transition-colors hover:bg-soft-cloud cursor-pointer"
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

          {voiceError && (
            <div
              data-testid="voice-error-banner"
              role="alert"
              className="pointer-events-auto mb-2.5 flex items-center justify-between gap-3 rounded-[16px] border border-hairline bg-popover px-3.5 py-2.5 text-popover-foreground shadow-modal"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-danger-soft text-destructive"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                </span>
                <span className="min-w-0 flex-1 text-[12.5px] leading-[1.5] text-charcoal">{voiceError}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {voiceNeedsSetup && onOpenVoiceSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      setVoiceError(null);
                      onOpenVoiceSettings();
                    }}
                    className="inline-flex h-7 items-center gap-1.5 rounded-full border border-hairline bg-soft-cloud px-3 text-[11.5px] font-medium text-ink transition-colors hover:bg-surface-pill focus:outline-none cursor-pointer"
                  >
                    <Settings2 className="h-3 w-3 text-graphite" />
                    前往语音设置
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setVoiceError(null);
                    setVoiceNeedsSetup(false);
                  }}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-steel transition-colors hover:bg-soft-cloud hover:text-ink focus:outline-none cursor-pointer"
                  aria-label="关闭语音错误提示"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {attachError && (
            <div
              role="alert"
              className="pointer-events-auto mb-2.5 flex items-center justify-between gap-3 rounded-[16px] border border-hairline bg-popover px-3.5 py-2.5 text-popover-foreground shadow-modal"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-danger-soft text-destructive"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                </span>
                <span className="min-w-0 flex-1 text-[12.5px] leading-[1.5] text-charcoal">{attachError}</span>
              </div>
              <button
                type="button"
                onClick={() => setAttachError(null)}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-steel transition-colors hover:bg-soft-cloud hover:text-ink focus:outline-none cursor-pointer"
                aria-label="关闭附件错误提示"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div
            data-testid="chat-composer-card"
            className="pointer-events-auto rounded-[24px] border border-hairline bg-surface-input px-4 pb-3 pt-3 shadow-composer transition-colors duration-150"
          >
            {attachments.length > 0 && (
              <div className="mb-2.5 flex flex-wrap gap-1.5 border-b border-hairline pb-2.5">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    title={att.path}
                    className="inline-flex max-w-[240px] items-center gap-1.5 rounded-full border border-hairline bg-soft-cloud px-2.5 py-1 text-xs text-ink"
                  >
                    <AttachmentKindIcon kind={att.kind} />
                    <span className="truncate font-medium">{att.name}</span>
                    <span className="shrink-0 text-[10px] text-steel">{formatBytes(att.size)}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveAttachment(att.id)}
                      className="ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-steel transition-colors hover:bg-surface-pill hover:text-ink cursor-pointer"
                      aria-label={`移除附件 ${att.name}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Top Input Area */}
            {previewDraft ? (
              <div className="min-h-[50px] max-h-56 overflow-y-auto px-1 py-1 text-[13.5px] leading-[1.6] text-ink">
                {draft.trim() ? (
                  <MarkdownContent content={draft} />
                ) : (
                  <span className="text-mute">暂无可预览的 Markdown 内容</span>
                )}
              </div>
            ) : (
              <Textarea
                ref={textareaRef}
                value={draft}
                rows={2}
                className="min-h-[48px] border-0 bg-transparent px-1 py-1 text-[13.5px] leading-[1.55] shadow-none focus-visible:border-0 focus-visible:ring-0"
                placeholder="输入需求目标（支持 / 命令、@ 直达 Agent、Markdown 与文件拖拽/粘贴）..."
                onChange={(e) => {
                  const val = e.target.value;
                  const pos = e.target.selectionStart ?? val.length;
                  setDraft(val);
                  setSlashCursorPos(pos);
                  setSlashDismissed(false);
                  setSlashButtonOpen(false);
                  setShowMentionMenu(val.endsWith("@"));
                }}
                onClick={(e) => {
                  setSlashCursorPos(e.currentTarget.selectionStart ?? draft.length);
                }}
                onKeyUp={(e) => {
                  if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                    setSlashCursorPos(e.currentTarget.selectionStart ?? draft.length);
                  }
                }}
                onPaste={(e) => {
                  if (e.clipboardData.files && e.clipboardData.files.length > 0) {
                    e.preventDefault();
                    void ingestFileList(e.clipboardData.files);
                  }
                }}
                onKeyDown={(e) => {
                  if (showSlashMenu) {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setSlashButtonOpen(false);
                      setSlashDismissed(true);
                      return;
                    }
                    if (filteredSlashCommands.length > 0) {
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setActiveSlashIndex((prev) => (prev + 1) % filteredSlashCommands.length);
                        return;
                      }
                      if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setActiveSlashIndex(
                          (prev) => (prev - 1 + filteredSlashCommands.length) % filteredSlashCommands.length
                        );
                        return;
                      }
                      const chosen = filteredSlashCommands[activeSlashIndex];
                      if (e.key === "Tab" && chosen) {
                        e.preventDefault();
                        handleSelectSlashCommand(chosen);
                        return;
                      }
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && chosen) {
                        const isExactNoArgCommand =
                          Boolean(activeSlashQuery) &&
                          activeSlashQuery!.query.toLowerCase() === chosen.name.toLowerCase() &&
                          !chosen.argumentHint;
                        if (!isExactNoArgCommand) {
                          e.preventDefault();
                          handleSelectSlashCommand(chosen);
                          return;
                        }
                      }
                    }
                  }
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
              />
            )}

            {/* Bottom Action Bar — Monochrome Pill Controls */}
            <div className="mt-2 flex items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handlePickFiles()}
                  title="添加文件附件（也支持拖拽或粘贴文件/截图）"
                  aria-label="添加文件"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-graphite transition-colors hover:bg-soft-cloud hover:text-ink cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowMentionMenu((prev) => !prev);
                    setSlashButtonOpen(false);
                  }}
                  title="选择 @ 提及的 Agent"
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer",
                    showMentionMenu
                      ? "bg-primary text-primary-foreground"
                      : "text-graphite hover:bg-soft-cloud hover:text-ink"
                  )}
                >
                  <AtSign className="h-3.5 w-3.5" />
                  <span>提及</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleSlashButton}
                  title="选择 Slash Command（也可直接输入 /）"
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer",
                    showSlashMenu
                      ? "bg-primary text-primary-foreground"
                      : "text-graphite hover:bg-soft-cloud hover:text-ink"
                  )}
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>命令</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setPreviewDraft((prev) => !prev);
                    setShowMentionMenu(false);
                  }}
                  disabled={!draft.trim() && !previewDraft}
                  title={previewDraft ? "返回编辑" : "预览 Markdown"}
                  aria-label={previewDraft ? "返回编辑" : "预览 Markdown"}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-40",
                    previewDraft
                      ? "bg-primary text-primary-foreground"
                      : "text-graphite hover:bg-soft-cloud hover:text-ink"
                  )}
                >
                  {previewDraft ? <Pencil className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  <span>{previewDraft ? "编辑" : "预览"}</span>
                </button>

                {attachments.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-soft-cloud px-2.5 py-1 text-[11px] font-medium text-ink">
                    <Paperclip className="h-3 w-3" />
                    {attachments.length} 个附件
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {voiceState === "recording" && (
                  <div
                    data-testid="voice-recording-pill"
                    className="inline-flex h-8 items-center gap-2 rounded-full border border-hairline bg-soft-cloud pl-2.5 pr-1 text-xs text-ink"
                  >
                    <span className="relative flex h-2 w-2 shrink-0 items-center justify-center" aria-hidden="true">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500/55" />
                      <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-red-500" />
                    </span>
                    <span className="flex h-4 items-center gap-[2px]" aria-hidden="true">
                      {[0.38, 0.72, 1, 0.82, 0.96, 0.62, 0.35].map((weight, i) => {
                        const minH = i % 2 === 0 ? 3 : 5;
                        const heightPx = Math.max(minH, Math.min(14, Math.round(minH + voiceLevel * 11 * weight)));
                        return (
                          <span
                            key={i}
                            style={{ height: `${heightPx}px` }}
                            className="w-[2px] rounded-full bg-ink/70 transition-[height] duration-75"
                          />
                        );
                      })}
                    </span>
                    <span className="font-mono text-[11px] font-medium tracking-[-0.02em] text-charcoal tabular-nums">
                      {formatRecordingDuration(voiceElapsedMs)}
                    </span>
                    <span aria-hidden="true" className="h-3.5 w-px bg-hairline" />
                    <button
                      type="button"
                      onClick={() => void handleCancelVoice()}
                      aria-label="取消录音"
                      title="取消录音 (Esc)"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-steel transition-colors hover:bg-canvas hover:text-ink focus:outline-none cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {voiceState === "transcribing" && (
                  <span
                    data-testid="voice-transcribing-badge"
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border border-hairline bg-soft-cloud px-3 text-[11.5px] font-medium text-charcoal"
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-graphite" />
                    <span>正在转写...</span>
                  </span>
                )}

                <button
                  type="button"
                  data-testid="voice-input-button"
                  onClick={() => void handleToggleVoice()}
                  disabled={voiceState === "transcribing"}
                  aria-label={voiceState === "recording" ? "停止录音并转写" : "SenseVoice 语音输入"}
                  title={
                    voiceState === "recording"
                      ? "点击停止并转写（快捷键 ⌘⇧V，Esc 取消）"
                      : voiceStatus?.ready
                        ? `SenseVoice 语音输入（${voiceStatus.config.mode === "local" ? "本地离线" : "HTTP API"} · 快捷键 ⌘⇧V）`
                        : "SenseVoice 语音输入（点击配置或开始录音 · ⌘⇧V）"
                  }
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors focus:outline-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-50",
                    voiceState === "recording"
                      ? "bg-primary text-primary-foreground shadow-lift hover:opacity-85 active:opacity-75"
                      : "text-graphite hover:bg-soft-cloud hover:text-ink"
                  )}
                >
                  {voiceState === "transcribing" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : voiceState === "recording" ? (
                    <Square className="h-3 w-3 rounded-[2px] fill-current" />
                  ) : (
                    <Mic className="h-4 w-4" />
                  )}
                </button>

                <Button
                  size="icon"
                  className="h-8 w-8 shrink-0 rounded-full p-0"
                  aria-label="发送"
                  title="发送"
                  onClick={() => void handleSend()}
                  disabled={!draft.trim() && attachments.length === 0}
                >
                  <ArrowUp className="h-4 w-4" />
                </Button>
              </div>
              </div>
            </div>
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
      <div className="rounded-[6px] border border-hairline bg-soft-cloud px-4 py-3 text-xs text-graphite">
        <MarkdownContent content={message.content} className="text-[12.5px] leading-[1.55]" />
      </div>
    );
  }

  if (message.senderType === "human") {
    const msgAttachments = message.metadata.attachments ?? [];
    const slashMeta = message.metadata.slashCommand;
    return (
      <div className="flex items-start gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <User className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="text-[12.5px] font-semibold text-ink">用户</span>
            {slashMeta && (
              <Badge variant="secondary" className="font-mono text-[10px]">
                /{slashMeta.name}
              </Badge>
            )}
          </div>
          <div className="rounded-[12px] bg-surface-bubble px-4 py-2.5 text-[13.5px] leading-[1.6] tracking-[-0.005em] text-ink space-y-2.5">
            {message.content && <MarkdownContent content={message.content} variant="human" />}
            {msgAttachments.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {msgAttachments.map((att) => (
                  <button
                    key={att.id}
                    type="button"
                    title={`点击定位文件：${att.path}`}
                    onClick={() => void window.nexo.os.openExternal("finder", att.path)}
                    className="inline-flex max-w-[260px] items-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 py-1 text-xs text-ink transition-colors hover:border-ink/40 cursor-pointer"
                  >
                    <AttachmentKindIcon kind={att.kind} />
                    <span className="truncate font-medium">{att.name}</span>
                    <span className="shrink-0 text-[10px] text-steel">{formatBytes(att.size)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const toolSteps = message.metadata.toolSteps ?? [];
  const memoryEvents = message.metadata.memoryEvents ?? [];
  const recalledMemories = message.metadata.recalledMemories ?? [];
  const openMemoryInspector = useNexoStore((s) => s.openMemoryInspector);

  return (
    <div className="flex items-start gap-3">
      <AgentRoleIcon agent={agent} />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="text-[12.5px] font-semibold text-ink">{agent?.name ?? "Agent"}</span>
          <span className="text-[11px] text-steel">
            {agent?.runtime === "claude" ? "Claude Code" : "Codex"}
          </span>
          {agent?.isCoordinator && (
            <Badge variant="default" className="text-[10px]">
              {agent.role === "chief" ? "Chief" : "Lead"}
            </Badge>
          )}
        </div>

        <div className="rounded-[6px] border border-hairline bg-card px-4 py-3 text-[13.5px] leading-[1.6] tracking-[-0.005em] text-charcoal">
          <MarkdownContent content={message.content} />

          {(memoryEvents.length > 0 || recalledMemories.length > 0) && (
            <div className="mt-3 space-y-1.5 border-t border-hairline pt-2.5">
              {memoryEvents.map((ev) => (
                <div
                  key={ev.revisionId}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11px]",
                    ev.action === "pending_review"
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                      : "border-hairline bg-soft-cloud text-charcoal"
                  )}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Brain className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {ev.action === "pending_review"
                        ? `锁定保护 · 提议修改「${ev.title}」（待确认）`
                        : `已写入共享记忆「${ev.title}」${ev.version ? ` (v${ev.version})` : ""}`}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      openMemoryInspector({
                        memoryId: ev.memoryId,
                        subTab: ev.action === "pending_review" ? "conflicts" : "active",
                      })
                    }
                    className="shrink-0 rounded-full border border-hairline bg-canvas px-2 py-0.5 text-[10.5px] font-medium text-ink transition-colors hover:bg-soft-cloud cursor-pointer"
                  >
                    {ev.action === "pending_review" ? "查看 Diff" : "复核 / 纠正"}
                  </button>
                </div>
              ))}

              {recalledMemories.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-steel">
                  <Brain className="h-3 w-3 shrink-0" />
                  <span>参考记忆：</span>
                  {recalledMemories.map((rm) => (
                    <button
                      key={`${rm.memoryId}-${rm.version}`}
                      type="button"
                      title="点击在记忆面板查看、编辑或停用"
                      onClick={() => openMemoryInspector({ memoryId: rm.memoryId, subTab: "active" })}
                      className="inline-flex max-w-[200px] items-center gap-1 rounded-full border border-hairline bg-soft-cloud px-2 py-0.5 text-[10.5px] text-charcoal transition-colors hover:border-ink/40 hover:text-ink cursor-pointer"
                    >
                      <span className="truncate">{rm.title}</span>
                      <span className="shrink-0 font-mono text-[9.5px] text-steel">v{rm.version}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {toolSteps.length > 0 && (
            <Collapsible className="mt-3 border-t border-hairline pt-2.5">
              <CollapsibleTrigger className="flex items-center gap-1.5 text-xs font-medium text-ink transition-opacity hover:opacity-75 cursor-pointer">
                <ChevronDown className="h-3.5 w-3.5" />
                <span>查看 {toolSteps.length} 步工具调用详情</span>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2.5 space-y-2">
                {toolSteps.map((step) => (
                  <div
                    key={step.callId}
                    className="rounded-[6px] border border-hairline bg-soft-cloud px-3 py-2 text-xs text-graphite"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-[4px] border border-hairline bg-canvas px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink">
                        {step.toolName}
                      </span>
                      <Badge variant={step.ok === false ? "destructive" : "success"} className="text-[10px]">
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
