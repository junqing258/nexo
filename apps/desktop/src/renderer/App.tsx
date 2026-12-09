import React, { useEffect, useState } from "react";
import {
  Bell,
  PanelRight,
  Plus,
  Settings,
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
      {/* Custom macOS/Windows Titlebar */}
      <div className="titlebar-drag flex h-10 shrink-0 items-center justify-between border-b border-border bg-surface-titlebar px-4 pl-20">
        <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-foreground">
          <NexoLogo variant="mark" className="h-4 w-4 shrink-0" />
          <span>NEXO</span>
          <Badge variant="outline" className="text-[10px] font-normal">
            {settingsStatus?.runtimeMode === "live" ? "Live SDK" : "Demo 演示"}
          </Badge>
        </div>

        <div className="titlebar-no-drag flex items-center gap-1.5">
          {pendingApprovals.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="h-6 border-amber-500/40 text-amber-700 dark:text-amber-300"
              onClick={() => setInspectorTab("approvals")}
            >
              待审批 ({pendingApprovals.length})
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            title="通知与设置"
            onClick={() => setSettingsOpen(true)}
          >
            <Bell className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon"
            variant={inspectorOpen ? "secondary" : "ghost"}
            className="h-7 w-7"
            title="展开/收起详情抽屉"
            onClick={() => setInspectorOpen(!inspectorOpen)}
          >
            <PanelRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Three-pane Workbench */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Navigation Sidebar */}
        <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-surface-sidebar">
          <div className="flex items-center justify-between px-3.5 py-3">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              AI 团队窗体
            </span>
            <Button
              size="icon"
              variant="ghost"
              className="h-6 w-6"
              title="新建团队"
              onClick={() => setCreateTeamOpen(true)}
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
          </div>

          <div className="flex-1 overflow-y-auto px-2 space-y-1">
            {teams.map((t) => (
              <button
                key={t.id}
                onClick={() => void selectTeam(t.id)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors cursor-pointer",
                  t.id === activeTeamId
                    ? "bg-accent text-foreground font-medium"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                )}
              >
                <Users className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t.name}</span>
              </button>
            ))}
          </div>

          {/* Metrics & Settings Footer */}
          <div className="border-t border-border p-3 space-y-2.5">
            {metrics && (
              <div className="rounded-md border border-border/60 bg-card px-2.5 py-2 text-[11px] text-muted-foreground space-y-0.5">
                <div className="flex justify-between">
                  <span>累计唤醒</span>
                  <span className="text-foreground">{metrics.totalRuns} 次</span>
                </div>
                <div className="flex justify-between">
                  <span>Tokens</span>
                  <span className="text-foreground">
                    {((metrics.totalInputTokens + metrics.totalOutputTokens) / 1000).toFixed(1)}k
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>估算费用</span>
                  <span className="text-emerald-600 dark:text-emerald-400">${metrics.totalCostUsd.toFixed(3)}</span>
                </div>
              </div>
            )}

            <Button
              variant="outline"
              size="sm"
              className="w-full justify-start"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings className="h-3.5 w-3.5" />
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
