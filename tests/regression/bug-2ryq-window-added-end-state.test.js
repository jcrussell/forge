import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-2ryq: what only a workspace's window-added tells Forge.
 *
 * A new window can open on a workspace other than the active one (an app
 * launched for a workspace, _NET_WM_DESKTOP, a dialog of a window there).
 * Mutter emits window-added, workspace-changed and window-entered-monitor while
 * it constructs the window, all before window-created, and trackWindow puts the
 * window's node on the active workspace. The window-added handler re-homes it.
 *
 * With tiling off no render decides the always-on-top pins. A window sent to
 * another workspace is re-homed by its workspace-changed, but only the
 * window-added handler re-decides its pin.
 */
describe("forge-2ryq: end states that need the window-added handler", () => {
  let ctx;
  let wm;

  beforeEach(() => {
    vi.useFakeTimers();
    // Sources run later, as GLib's do: the order of the idles and the timeout matters
    const add = (delay, callback) => {
      const run = () => callback() === GLib.SOURCE_CONTINUE && setTimeout(run, delay);
      return setTimeout(run, delay);
    };
    vi.spyOn(GLib, "timeout_add").mockImplementation((_priority, ms, cb) => add(ms, cb));
    vi.spyOn(GLib, "idle_add").mockImplementation((_priority, cb) => add(0, cb));
    vi.spyOn(GLib.Source, "remove").mockImplementation((id) => clearTimeout(id));
  });

  afterEach(() => {
    ctx.cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const setup = (settings = {}) => {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount: 2 } },
      settings: { "tiling-mode-enabled": true, "float-always-on-top-enabled": true, ...settings },
    });
    wm = ctx.windowManager;
    wm.enable();
    settle();
  };

  const settle = () => vi.advanceTimersByTime(2000);

  /** Mutter's set_workspace_state: add the window to the workspace, then tell the window */
  const setWorkspace = (metaWindow, workspace) => {
    metaWindow.change_workspace(workspace);
    workspace.emit("window-added", workspace, metaWindow);
    metaWindow.emit("workspace-changed", metaWindow);
  };

  /** Mutter's order for a new window: its workspace, its monitor, then window-created */
  const open = (id, workspace) => {
    const metaWindow = createMockWindow({ id, title: id });
    setWorkspace(metaWindow, workspace);
    global.display.emit("window-entered-monitor", global.display, 0, metaWindow);
    global.display.emit("window-created", global.display, metaWindow);
    metaWindow.get_compositor_private().emit("first-frame");
    settle();
    return metaWindow;
  };

  const windowsOn = (index) =>
    ctx.tree
      .workspaceNode(ctx.workspaces[index])
      .getNodeByType(NODE_TYPES.WINDOW)
      .map((node) => node.nodeValue);

  it("a new window that opens on another workspace is in that workspace's tree", () => {
    setup();
    const here = open("here", ctx.workspaces[0]);

    const there = open("there", ctx.workspaces[1]);

    expect(windowsOn(0)).toEqual([here]);
    expect(windowsOn(1)).toEqual([there]);
    // The active workspace keeps no slot for it
    expect(here.get_frame_rect().width).toBe(1920);
  });

  it("with tiling off, a window's pin follows it to and from a skipped workspace", () => {
    setup({ "tiling-mode-enabled": false, "workspace-skip-tile": "1" });
    const metaWindow = open("W", ctx.workspaces[0]);
    expect(metaWindow.is_above()).toBe(false);

    setWorkspace(metaWindow, ctx.workspaces[1]);
    settle();
    expect(metaWindow.is_above()).toBe(true);

    setWorkspace(metaWindow, ctx.workspaces[0]);
    settle();
    expect(metaWindow.is_above()).toBe(false);
  });
});
