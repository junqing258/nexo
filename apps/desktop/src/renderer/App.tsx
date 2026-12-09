import React, { useEffect, useState } from "react";
import {
  Bell,
  Moon,
  PanelRight,
  Plus,
  Settings,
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

export function App() {
  const {
    teams,
    activeTeamId,
    metrics,
    pendingApprovals,
    settingsStatus,
    inspectorOpen,
    init,
    selectTeam,
    setInspectorOpen,
    setInspectorTab,
    applyStreamEvent,
  } = useNexoStore();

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
    syncSystemTheme();
    mq?.addEventListener?.("change", syncSystemTheme);
    return () => mq?.removeEventListener?.("change", syncSystemTheme);
  }, []);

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
    void init(initialTeamId);

    const unsubscribeStream = window.nexo.events.subscribe((ev) => {
      applyStreamEvent(ev);
    });
    const unsubscribeFocus = window.nexo.events.onFocusMessage(({ teamId, approvalId }) => {
      if (teamId && teamId !== useNexoStore.getState().activeTeamId) {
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
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      {/* OpenAI-style Monochrome Top Nav */}
      <header className="titlebar-drag flex h-12 shrink-0 items-center justify-between border-b border-hairline bg-surface-titlebar px-4 pl-20">
        <div className="flex items-center gap-2.5">
          <NexoLogo variant="mono" className="h-4 w-4 shrink-0 text-ink" />
          <span className="text-sm font-medium tracking-[-0.02em] text-ink">Nexo</span>
          <Badge variant="secondary" className="text-[11px] text-graphite">
            {settingsStatus?.runtimeMode === "live" ? "Live SDK" : "Demo 演示"}
          </Badge>
        </div>

        <div className="titlebar-no-drag flex items-center gap-2">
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
          <Button
            size="icon"
            variant="secondary"
            className="h-7 w-7"
            title={isDark ? "切换浅色画布" : "切换深色画布"}
            onClick={toggleTheme}
          >
            {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </Button>
          <Button
            size="icon"
            variant="secondary"
            className="h-7 w-7"
            title="通知与设置"
            onClick={() => setSettingsOpen(true)}
          >
            <Bell className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon"
            variant={inspectorOpen ? "default" : "secondary"}
            className="h-7 w-7"
            title="展开/收起详情抽屉"
            onClick={() => setInspectorOpen(!inspectorOpen)}
          >
            <PanelRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </header>

      {/* Three-pane Editorial Workbench */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Navigation Rail on OpenAI Soft Cloud (#f1f1f1) */}
        <aside className="flex w-64 shrink-0 flex-col border-r border-hairline bg-surface-sidebar">
          <div className="flex items-center justify-between px-4 pb-2 pt-4">
            <span className="text-xs font-medium tracking-normal text-steel">
              AI 团队窗体
            </span>
            <Button
              size="icon"
              variant="outline"
              className="h-7 w-7"
              title="新建团队"
              onClick={() => setCreateTeamOpen(true)}
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-1.5 space-y-1">
            {teams.map((t) => {
              const active = t.id === activeTeamId;
              return (
                <button
                  key={t.id}
                  onClick={() => void selectTeam(t.id)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-[6px] px-3 py-2 text-left text-[13px] transition-colors duration-150 cursor-pointer",
                    active
                      ? "bg-canvas text-ink font-medium border border-hairline"
                      : "border border-transparent text-graphite hover:bg-canvas/60 hover:text-ink"
                  )}
                >
                  <Users className={cn("h-3.5 w-3.5 shrink-0", active ? "text-ink" : "text-steel")} />
                  <span className="truncate">{t.name}</span>
                </button>
              );
            })}
          </nav>

          {/* Metrics & Settings Footer — OpenAI Pricing-Table Row Cadence */}
          <div className="border-t border-hairline p-3.5 space-y-3">
            {metrics && (
              <div className="rounded-[6px] border border-hairline bg-canvas px-3.5 py-2.5 text-xs">
                <div className="flex items-center justify-between py-1.5 border-b border-hairline">
                  <span className="text-steel">累计唤醒</span>
                  <span className="font-medium text-ink tabular-nums">{metrics.totalRuns} 次</span>
                </div>
                <div className="flex items-center justify-between py-1.5 border-b border-hairline">
                  <span className="text-steel">Tokens</span>
                  <span className="font-medium text-ink tabular-nums">
                    {((metrics.totalInputTokens + metrics.totalOutputTokens) / 1000).toFixed(1)}k
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1.5">
                  <span className="text-steel">估算费用</span>
                  <span className="font-medium text-ink tabular-nums">
                    ${metrics.totalCostUsd.toFixed(3)}
                  </span>
                </div>
              </div>
            )}

            <Button
              variant="outline"
              size="sm"
              className="w-full justify-start px-3.5"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings className="h-3.5 w-3.5 text-steel" />
              偏好设置 / Webhook 通知
            </Button>
          </div>
        </aside>

        {/* Center Main Group Chat & Status Bar */}
        <ChatPanel />

        {/* Right Context Drawer */}
        <InspectorDrawer />
      </div>

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <CreateTeamDialog open={createTeamOpen} onOpenChange={setCreateTeamOpen} />
    </div>
  );
}
