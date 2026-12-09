export type WindowMode = "main" | "detached";

export interface FocusTeamPayload {
  teamId: string;
  messageId?: string;
  approvalId?: string;
}

export interface ManagedWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  close(): void;
  setTitle(title: string): void;
  setBackgroundColor(color: string): void;
  send(channel: string, payload: unknown): void;
  onClosed(cb: () => void): void;
}

export interface CreateManagedWindowOptions {
  mode: WindowMode;
  teamId?: string;
  title: string;
}

export interface WindowManagerOptions {
  createWindow: (opts: CreateManagedWindowOptions) => ManagedWindow;
  getTeamName?: (teamId: string) => string | undefined;
  onDetachedChanged?: (detachedTeamIds: string[]) => void;
}

export function formatTeamWindowTitle(teamName?: string): string {
  const trimmed = teamName?.trim();
  return trimmed ? `${trimmed} · Nexo` : "Nexo";
}

function bringToFront(win: ManagedWindow): void {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) {
    win.restore();
  }
  win.show();
  win.focus();
}

export class WindowManager {
  private mainWindow: ManagedWindow | null = null;
  private readonly teamWindows = new Map<string, ManagedWindow>();

  constructor(private readonly opts: WindowManagerOptions) {}

  getMainWindow(): ManagedWindow | null {
    if (this.mainWindow && this.mainWindow.isDestroyed()) {
      this.mainWindow = null;
    }
    return this.mainWindow;
  }

  getTeamWindow(teamId: string): ManagedWindow | null {
    const win = this.teamWindows.get(teamId);
    if (!win) return null;
    if (win.isDestroyed()) {
      this.teamWindows.delete(teamId);
      return null;
    }
    return win;
  }

  getDetachedTeamIds(): string[] {
    const ids: string[] = [];
    for (const [teamId, win] of this.teamWindows.entries()) {
      if (win.isDestroyed()) {
        this.teamWindows.delete(teamId);
      } else {
        ids.push(teamId);
      }
    }
    return ids;
  }

  getAllWindows(): ManagedWindow[] {
    const list: ManagedWindow[] = [];
    const main = this.getMainWindow();
    if (main) list.push(main);
    for (const [teamId, win] of this.teamWindows.entries()) {
      if (win.isDestroyed()) {
        this.teamWindows.delete(teamId);
      } else {
        list.push(win);
      }
    }
    return list;
  }

  hasAnyWindow(): boolean {
    return this.getAllWindows().length > 0;
  }

  ensureMainWindow(initialTeamId?: string): ManagedWindow {
    const existing = this.getMainWindow();
    if (existing) {
      return existing;
    }

    const win = this.opts.createWindow({
      mode: "main",
      teamId: initialTeamId,
      title: "Nexo",
    });
    this.mainWindow = win;
    win.onClosed(() => {
      if (this.mainWindow === win) {
        this.mainWindow = null;
      }
    });
    return win;
  }

  openTeamWindow(teamId: string): ManagedWindow {
    const existing = this.getTeamWindow(teamId);
    if (existing) {
      bringToFront(existing);
      return existing;
    }

    const title = formatTeamWindowTitle(this.opts.getTeamName?.(teamId));
    const win = this.opts.createWindow({
      mode: "detached",
      teamId,
      title,
    });
    this.teamWindows.set(teamId, win);

    win.onClosed(() => {
      if (this.teamWindows.get(teamId) === win) {
        this.teamWindows.delete(teamId);
        this.emitDetachedChanged();
      }
    });

    this.emitDetachedChanged();
    return win;
  }

  dockTeamToMainWindow(teamId: string): ManagedWindow {
    const existingMain = this.getMainWindow();
    const main = existingMain ?? this.ensureMainWindow(teamId);
    bringToFront(main);
    if (existingMain) {
      main.send("nexo:focus-message", { teamId });
    }

    const detached = this.getTeamWindow(teamId);
    if (detached) {
      detached.close();
    }
    return main;
  }

  closeTeamWindow(teamId: string): void {
    const detached = this.getTeamWindow(teamId);
    if (!detached) return;
    detached.close();
  }

  updateTeamWindowTitle(teamId: string, teamName: string): void {
    const detached = this.getTeamWindow(teamId);
    if (!detached) return;
    detached.setTitle(formatTeamWindowTitle(teamName));
  }

  focusTeamTarget(payload: FocusTeamPayload): ManagedWindow {
    const detached = this.getTeamWindow(payload.teamId);
    if (detached) {
      bringToFront(detached);
      detached.send("nexo:focus-message", payload);
      return detached;
    }

    const existingMain = this.getMainWindow();
    const main = existingMain ?? this.ensureMainWindow(payload.teamId);
    bringToFront(main);
    main.send("nexo:focus-message", payload);
    return main;
  }

  broadcast(channel: string, payload: unknown): void {
    for (const win of this.getAllWindows()) {
      win.send(channel, payload);
    }
  }

  setBackgroundColorAll(color: string): void {
    for (const win of this.getAllWindows()) {
      win.setBackgroundColor(color);
    }
  }

  private emitDetachedChanged(): void {
    this.opts.onDetachedChanged?.(this.getDetachedTeamIds());
  }
}
