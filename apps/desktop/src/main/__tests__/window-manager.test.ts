import { describe, expect, it, vi } from "vitest";
import {
  WindowManager,
  formatTeamWindowTitle,
  type CreateManagedWindowOptions,
  type ManagedWindow,
} from "../window-manager.js";

interface FakeWindow extends ManagedWindow {
  opts: CreateManagedWindowOptions;
  title: string;
  destroyed: boolean;
  minimized: boolean;
  showCount: number;
  focusCount: number;
  restoreCount: number;
  sent: Array<{ channel: string; payload: unknown }>;
  bgColor: string | null;
}

function createFakeWindow(opts: CreateManagedWindowOptions): FakeWindow {
  const closedListeners: Array<() => void> = [];
  const win: FakeWindow = {
    opts,
    title: opts.title,
    destroyed: false,
    minimized: false,
    showCount: 0,
    focusCount: 0,
    restoreCount: 0,
    sent: [],
    bgColor: null,
    isDestroyed: () => win.destroyed,
    isMinimized: () => win.minimized,
    restore: () => {
      win.minimized = false;
      win.restoreCount += 1;
    },
    show: () => {
      win.showCount += 1;
    },
    focus: () => {
      win.focusCount += 1;
    },
    close: () => {
      if (win.destroyed) return;
      win.destroyed = true;
      for (const cb of [...closedListeners]) cb();
    },
    setTitle: (title) => {
      win.title = title;
    },
    setBackgroundColor: (color) => {
      win.bgColor = color;
    },
    send: (channel, payload) => {
      win.sent.push({ channel, payload });
    },
    onClosed: (cb) => {
      closedListeners.push(cb);
    },
  };
  return win;
}

describe("WindowManager", () => {
  it("deduplicates detached team windows, restores minimized window, and tracks detached IDs", () => {
    const created: FakeWindow[] = [];
    const detachedSnapshots: string[][] = [];
    const names: Record<string, string> = {
      "team-1": "AI 软件开发团队",
      "team-2": "移动端团队",
    };

    const manager = new WindowManager({
      createWindow: (opts) => {
        const w = createFakeWindow(opts);
        created.push(w);
        return w;
      },
      getTeamName: (id) => names[id],
      onDetachedChanged: (ids) => detachedSnapshots.push(ids),
    });

    const main = manager.ensureMainWindow() as FakeWindow;
    expect(main.opts.mode).toBe("main");
    expect(manager.getDetachedTeamIds()).toEqual([]);

    const win1 = manager.openTeamWindow("team-1") as FakeWindow;
    expect(win1.opts.mode).toBe("detached");
    expect(win1.opts.teamId).toBe("team-1");
    expect(win1.title).toBe(formatTeamWindowTitle("AI 软件开发团队"));
    expect(manager.getDetachedTeamIds()).toEqual(["team-1"]);
    expect(detachedSnapshots).toEqual([["team-1"]]);

    // Re-opening the same team focuses & restores existing window instead of duplicating
    win1.minimized = true;
    const sameWin = manager.openTeamWindow("team-1");
    expect(sameWin).toBe(win1);
    expect(created).toHaveLength(2);
    expect(win1.restoreCount).toBe(1);
    expect(win1.focusCount).toBe(1);

    // Renaming team updates detached window title
    manager.updateTeamWindowTitle("team-1", "核心平台团队");
    expect(win1.title).toBe("核心平台团队 · Nexo");

    // Closing detached window removes it and broadcasts updated IDs
    win1.close();
    expect(manager.getDetachedTeamIds()).toEqual([]);
    expect(detachedSnapshots).toEqual([["team-1"], []]);
  });

  it("routes notifications to matching detached window first and falls back to main window", () => {
    const manager = new WindowManager({
      createWindow: (opts) => createFakeWindow(opts),
      getTeamName: (id) => `Team ${id}`,
    });

    const main = manager.ensureMainWindow() as FakeWindow;
    const detached = manager.openTeamWindow("team-2") as FakeWindow;

    // Team 2 has a detached window -> focus detached window
    const targetForDetached = manager.focusTeamTarget({ teamId: "team-2", approvalId: "apr-1" });
    expect(targetForDetached).toBe(detached);
    expect(detached.focusCount).toBe(1);
    expect(detached.sent).toEqual([
      { channel: "nexo:focus-message", payload: { teamId: "team-2", approvalId: "apr-1" } },
    ]);

    // Team 1 is not detached -> focus main window
    const targetForMain = manager.focusTeamTarget({ teamId: "team-1", messageId: "msg-9" });
    expect(targetForMain).toBe(main);
    expect(main.focusCount).toBe(1);
    expect(main.sent).toEqual([
      { channel: "nexo:focus-message", payload: { teamId: "team-1", messageId: "msg-9" } },
    ]);
  });

  it("docks a detached window back into existing or recreated main window", () => {
    const onDetachedChanged = vi.fn();
    const manager = new WindowManager({
      createWindow: (opts) => createFakeWindow(opts),
      getTeamName: () => "AI 软件开发团队",
      onDetachedChanged,
    });

    const main = manager.ensureMainWindow() as FakeWindow;
    const detached = manager.openTeamWindow("team-1") as FakeWindow;

    // Dock back when main window is open
    const returnedMain = manager.dockTeamToMainWindow("team-1") as FakeWindow;
    expect(returnedMain).toBe(main);
    expect(main.focusCount).toBe(1);
    expect(main.sent).toEqual([{ channel: "nexo:focus-message", payload: { teamId: "team-1" } }]);
    expect(detached.destroyed).toBe(true);
    expect(manager.getDetachedTeamIds()).toEqual([]);

    // Re-open detached window, close main window, then dock back -> recreates main window targeting team-1
    const detached2 = manager.openTeamWindow("team-1") as FakeWindow;
    main.close();
    expect(manager.getMainWindow()).toBeNull();
    expect(manager.hasAnyWindow()).toBe(true);

    const recreatedMain = manager.dockTeamToMainWindow("team-1") as FakeWindow;
    expect(recreatedMain).not.toBe(main);
    expect(recreatedMain.opts.mode).toBe("main");
    expect(recreatedMain.opts.teamId).toBe("team-1");
    expect(detached2.destroyed).toBe(true);
    expect(manager.getDetachedTeamIds()).toEqual([]);
  });

  it("broadcasts events and background theme changes to all live windows", () => {
    const manager = new WindowManager({
      createWindow: (opts) => createFakeWindow(opts),
    });

    const main = manager.ensureMainWindow() as FakeWindow;
    const detached = manager.openTeamWindow("team-1") as FakeWindow;

    manager.broadcast("nexo:stream-event", { type: "window.detached.changed", detachedTeamIds: ["team-1"] });
    manager.setBackgroundColorAll("#0d0d0d");

    expect(main.sent).toHaveLength(1);
    expect(detached.sent).toHaveLength(1);
    expect(main.bgColor).toBe("#0d0d0d");
    expect(detached.bgColor).toBe("#0d0d0d");
  });
});
