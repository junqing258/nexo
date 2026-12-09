import React, { useEffect, useState } from "react";
import {
  Bell,
  ExternalLink,
  Moon,
  PanelRight,
  Settings,
  SquarePen,
  Sun,
  Users,
} from "lucide-react";
import { NexoLogo } from "@/components/NexoLogo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChatPanel } from "@/features/chat/ChatPanel";
import { InspectorDrawer } from "@/features/inspector/InspectorDrawer";
import { SettingsDialog } from "@/features/settings/SettingsDialog";
import { CreateTeamDialog } from "@/features/team/CreateTeamDialog";
import { cn } from "@/lib/utils";
import { useNexoStore } from "@/stores/useNexoStore";

function resolveInitialDark(): boolean {
  if (typeof window === "undefined") return false;
  const saved = window.localStorage.getItem("nexo-theme");
  if (saved === "dark") return true;
  if (saved === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

function resolveInitialWindowMode(): "main" | "detached" {
  if (typeof window === "undefined") return "main";
  const params = new URLSearchParams(window.location.search);
  return params.get("mode") === "detached" ? "detached" : "main";
}

function formatCompactTokens(totalTokens: number): string {
  if (totalTokens >= 1000) {
    return `~${(totalTokens / 1000).toFixed(1)}k tokens`;
  }
  return `~${totalTokens} tokens`;
}

export function App() {
  const initialWindowMode = resolveInitialWindowMode();
  const {
    teams,
    activeTeamId,
    windowMode,
    detachedTeamIds,
    metrics,
    pendingApprovals,
    settingsStatus,
    inspectorOpen,
    init,
    selectTeam,
    openTeamWindow,
    setInspectorOpen,
    setInspectorTab,
    applyStreamEvent,
  } = useNexoStore();

  const isDetached = windowMode === "detached" || initialWindowMode === "detached";
  const activeTeam = teams.find((t) => t.id === activeTeamId);
  const totalTokens = metrics ? metrics.totalInputTokens + metrics.totalOutputTokens : 0;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [createTeamOpen, setCreateTeamOpen] = useState(false);
  const [isDark, setIsDark] = useState<boolean>(resolveInitialDark);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const syncSystemTheme = () => {
      const saved = window.localStorage.getItem("nexo-theme");
      const dark = saved === "dark" || (saved !== "light" && (mq?.matches ?? false));
      setIsDark(dark);
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.classList.toggle("light", !dark);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === "nexo-theme") {
        syncSystemTheme();
      }
    };
    syncSystemTheme();
    mq?.addEventListener?.("change", syncSystemTheme);
    window.addEventListener("storage", onStorage);
    return () => {
      mq?.removeEventListener?.("change", syncSystemTheme);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useEffect(() => {
    if (isDetached) {
      document.title = activeTeam ? `${activeTeam.name} · Nexo` : "Nexo";
    } else {
      document.title = activeTeam ? `Nexo · ${activeTeam.name}` : "Nexo";
    }
  }, [isDetached, activeTeam?.name]);

  const toggleTheme = () => {
    const nextDark = !isDark;
    setIsDark(nextDark);
    const root = document.documentElement;
    root.classList.toggle("dark", nextDark);
    root.classList.toggle("light", !nextDark);
    window.localStorage.setItem("nexo-theme", nextDark ? "dark" : "light");
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialTeamId = params.get("teamId");
    const mode = params.get("mode") === "detached" ? "detached" : "main";
    void init(initialTeamId, { windowMode: mode });

    const unsubscribeStream = window.nexo.events.subscribe((ev) => {
      applyStreamEvent(ev);
    });
    const unsubscribeFocus = window.nexo.events.onFocusMessage(({ teamId, approvalId }) => {
      if (mode === "main" && teamId && teamId !== useNexoStore.getState().activeTeamId) {
        void selectTeam(teamId);
      }
      if (approvalId) {
        setInspectorTab("approvals");
      }
    });

    return () => {
      unsubscribeStream();
      unsubscribeFocus();
    };
  }, []);

  return (
    <div
      data-window-mode={isDetached ? "detached" : "main"}
      className="flex h-screen w-screen overflow-hidden bg-background text-foreground"
    >
      {/* Full-Height Soft-Cloud Left Navigation Rail — Main Window Only */}
      {!isDetached && (
        <aside
          data-testid="team-sidebar"
          className="flex w-[248px] shrink-0 flex-col border-r border-hairline bg-surface-sidebar"
        >
          {/* Integrated macOS Traffic-Light Drag Region */}
          <div className="titlebar-drag flex h-11 shrink-0 items-center justify-end px-3" />

          {/* OpenAI Monochrome Brand Lockup */}
          <div className="flex items-center justify-between px-4 pb-3 pt-0.5">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                <NexoLogo variant="mono" className="h-3.5 w-3.5" />
              </span>
              <span className="text-[15px] font-semibold tracking-[-0.02em] text-ink">nexo</span>
              <Badge
                variant="outline"
                className="px-1.5 py-0 text-[9px] font-medium tracking-wider text-steel uppercase"
              >
                {settingsStatus?.runtimeMode === "live" ? "Live" : "Demo"}
              </Badge>
            </div>
          </div>

          {/* Primary Action Shortcut */}
          <div className="px-3 pb-2">
            <button
              type="button"
              onClick={() => setCreateTeamOpen(true)}
              className="flex w-full items-center gap-2.5 rounded-full px-3 py-2 text-[13px] font-medium text-charcoal transition-colors hover:bg-canvas/75 hover:text-ink cursor-pointer"
            >
              <SquarePen className="h-4 w-4 text-graphite" />
              <span>新建团队</span>
            </button>
          </div>

          {/* Section Label */}
          <div className="px-4 pb-1.5 pt-3">
            <span className="text-[11px] font-medium text-steel">AI 团队窗体</span>
          </div>

          {/* Team List — Paper White Active Pill on Soft-Cloud Rail */}
          <nav className="flex-1 overflow-y-auto px-3 py-0.5 space-y-0.5">
            {teams.map((t) => {
              const active = t.id === activeTeamId;
              const teamDetached = detachedTeamIds.includes(t.id);
              return (
                <div
                  key={t.id}
                  className={cn(
                    "group flex w-full items-center gap-1 rounded-full pr-1.5 transition-colors duration-150",
                    active
                      ? "bg-canvas text-ink font-medium shadow-lift"
                      : "text-charcoal hover:bg-canvas/60 hover:text-ink"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => void selectTeam(t.id)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2 text-left text-[13px] cursor-pointer"
                  >
                    <Users className={cn("h-3.5 w-3.5 shrink-0", active ? "text-ink" : "text-steel")} />
                    <span className="truncate">{t.name}</span>
                    {teamDetached && (
                      <span className="ml-auto shrink-0 rounded-full border border-hairline bg-soft-cloud px-2 py-0.5 text-[10px] font-medium text-ink">
                        独立中
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void openTeamWindow(t.id)}
                    title={teamDetached ? "聚焦独立窗体" : "在独立窗体中打开"}
                    aria-label={teamDetached ? `聚焦 ${t.name} 独立窗体` : `在独立窗体中打开 ${t.name}`}
                    className={cn(
                      "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-steel transition-all hover:bg-soft-cloud hover:text-ink cursor-pointer",
                      teamDetached ? "opacity-100 text-ink" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                    )}
                  >
                    <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </nav>

          {/* Compact Telemetry & Workspace Profile Footer */}
          <div className="mt-auto px-3 pb-3 pt-2 space-y-2.5">
            {metrics && (
              <div className="rounded-[6px] border border-hairline bg-canvas px-3 py-2 text-[11px]">
                <div className="flex items-center justify-between py-1 text-steel">
                  <span>累计唤醒</span>
                  <span className="font-mono font-medium text-ink tabular-nums">{metrics.totalRuns} 次</span>
                </div>
                <div className="flex items-center justify-between py-1 text-steel">
                  <span>Tokens</span>
                  <span className="font-mono font-medium text-ink tabular-nums">
                    {(totalTokens / 1000).toFixed(1)}k
                  </span>
                </div>
                <div className="flex items-center justify-between py-1 text-steel">
                  <span>估算费用</span>
                  <span className="font-mono font-medium text-ink tabular-nums">
                    ${metrics.totalCostUsd.toFixed(3)}
                  </span>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="group flex w-full items-center justify-between gap-2.5 rounded-full px-2 py-1.5 text-left transition-colors hover:bg-canvas/75 cursor-pointer"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-[12px] font-semibold text-primary-foreground">
                  N
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[12.5px] font-medium leading-tight text-ink">偏好设置</div>
                  <div className="truncate text-[11px] leading-tight text-steel">
                    {settingsStatus?.runtimeMode === "live" ? "Live SDK" : "Demo 演示"}
                  </div>
                </div>
              </div>
              <Settings className="mr-1 h-4 w-4 shrink-0 text-steel transition-colors group-hover:text-ink" />
            </button>
          </div>
        </aside>
      )}

      {/* Right Main Workspace Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-surface-chat">
        {/* Seamless Minimal Top Bar */}
        <header
          className={cn(
            "titlebar-drag flex h-11 shrink-0 items-center justify-between gap-3 bg-surface-titlebar px-6",
            isDetached && "border-b border-hairline pl-20"
          )}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {isDetached && (
              <>
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <NexoLogo variant="mono" className="h-3 w-3" />
                </span>
                <span className="shrink-0 text-[13px] font-semibold tracking-[-0.02em] text-ink">nexo</span>
                <span className="text-xs text-ash">/</span>
                <span className="truncate text-[13px] font-medium text-ink" data-testid="detached-window-title">
                  {activeTeam?.name ?? "团队窗体"}
                </span>
                <Badge variant="outline" className="shrink-0 text-[10px]">
                  独立窗体
                </Badge>
                <Badge variant="secondary" className="shrink-0 text-[10px]">
                  {settingsStatus?.runtimeMode === "live" ? "Live SDK" : "Demo 演示"}
                </Badge>
              </>
            )}
          </div>

          <div className="titlebar-no-drag flex shrink-0 items-center gap-1.5">
            {isDetached && metrics ? (
              <div
                data-testid="detached-window-metrics"
                className="hidden items-center gap-2 rounded-full border border-hairline bg-card px-3 py-1 font-mono text-[11px] text-steel tabular-nums sm:flex"
              >
                <span>{metrics.totalRuns} 次唤醒</span>
                <span className="text-hairline">·</span>
                <span>{(totalTokens / 1000).toFixed(1)}k tok</span>
                <span className="text-hairline">·</span>
                <span className="font-medium text-ink">${metrics.totalCostUsd.toFixed(3)}</span>
              </div>
            ) : (
              metrics && (
                <span className="mr-1.5 hidden font-mono text-[12px] text-steel tabular-nums sm:inline">
                  {formatCompactTokens(totalTokens)}
                </span>
              )
            )}

            {pendingApprovals.length > 0 && (
              <Button
                size="sm"
                variant="default"
                className="h-7 px-3 text-xs"
                onClick={() => setInspectorTab("approvals")}
              >
                待审批 ({pendingApprovals.length})
              </Button>
            )}

            <button
              type="button"
              className="flex h-8 w-8 items-center justify-center rounded-full text-graphite transition-colors hover:bg-soft-cloud hover:text-ink cursor-pointer"
              title={isDark ? "切换浅色画布" : "切换深色画布"}
              aria-label={isDark ? "切换浅色画布" : "切换深色画布"}
              onClick={toggleTheme}
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              type="button"
              className="flex h-8 w-8 items-center justify-center rounded-full text-graphite transition-colors hover:bg-soft-cloud hover:text-ink cursor-pointer"
              title="通知与设置"
              aria-label="通知与设置"
              onClick={() => setSettingsOpen(true)}
            >
              <Bell className="h-4 w-4" />
            </button>

            <button
              type="button"
              className={cn(
                "flex h-8 w-8 items-center justify-center rounded-full transition-colors cursor-pointer",
                inspectorOpen
                  ? "bg-primary text-primary-foreground"
                  : "text-graphite hover:bg-soft-cloud hover:text-ink"
              )}
              title="展开/收起详情抽屉"
              aria-label="展开/收起详情抽屉"
              onClick={() => setInspectorOpen(!inspectorOpen)}
            >
              <PanelRight className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Center Chat Workspace + Optional Right Inspector */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <ChatPanel />
          <InspectorDrawer />
        </div>
      </div>

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      {!isDetached && <CreateTeamDialog open={createTeamOpen} onOpenChange={setCreateTeamOpen} />}
    </div>
  );
}
