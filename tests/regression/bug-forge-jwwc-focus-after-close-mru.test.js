import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { Bin } from "../mocks/gnome/St.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-jwwc: closing a focused window focused the first window of its
 * container instead of the one focused before it. The sibling candidates are now
 * ordered by when each window was last focused (i3 focus stack), as stamped by the
 * window's focus handler. Mutter's tab list is not used: it asserts on the closing
 * window while that window is unmanaging.
 */
describe("Bug forge-jwwc: focus after close goes to the previously focused sibling", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true },
      globals: { workspaceManager: { workspaceCount: 2 } },
    });
    vi.spyOn(ctx.windowManager, "renderTree").mockImplementation(() => {});
    vi.spyOn(ctx.windowManager, "queueEvent").mockImplementation(() => {});
    vi.spyOn(ctx.windowManager, "removeWindowOverrides").mockImplementation(() => {});
  });

  // Focus a window through its real focus handler, as Mutter does.
  const focus = (win) => {
    ctx.display.get_focus_window.mockReturnValue(win);
    win.emit("focus", win);
  };
  const bind = (wins) =>
    wins.forEach((w) => ctx.windowManager._bindWindowSignals(w, w.get_compositor_private()));

  afterEach(() => {
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  it("closing B in A B C (focused A, C, B) focuses C, not A", () => {
    // The windows are on workspace 1; workspace 0 is active.
    const { monitor } = getWorkspaceAndMonitor(ctx, 1);
    const wins = ["A", "B", "C"].map((id) => createMockWindow({ id, title: id }));
    const nodes = wins.map((w) => {
      const n = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, w);
      n.mode = WINDOW_MODES.TILE;
      return n;
    });
    const [winA, winB, winC] = wins;
    bind(wins);
    focus(winA);
    focus(winC);
    focus(winB);

    const activateA = vi.spyOn(winA, "activate");
    const activateC = vi.spyOn(winC, "activate");

    const actor = winB.get_compositor_private();
    vi.spyOn(ctx.tree, "findNodeByActor").mockReturnValue(nodes[1]);
    ctx.windowManager.windowDestroy(actor);

    expect(activateC).toHaveBeenCalled();
    expect(activateA).not.toHaveBeenCalled();
  });

  it("ranks a sibling Forge never saw focused without adding a record to it", () => {
    // The sibling may be a finalized wrapper by then (forge-dvce), and an
    // expando set on one makes GJS log a critical.
    const { monitor } = getWorkspaceAndMonitor(ctx, 1);
    const wins = ["A", "B", "C"].map((id) => createMockWindow({ id, title: id }));
    const nodes = wins.map((w) => {
      const n = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, w);
      n.mode = WINDOW_MODES.TILE;
      return n;
    });
    const [winA, winB, winC] = wins;
    bind(wins);
    focus(winB);
    focus(winC);
    const activateB = vi.spyOn(winB, "activate");

    vi.spyOn(ctx.tree, "findNodeByActor").mockReturnValue(nodes[2]);
    ctx.windowManager.windowDestroy(winC.get_compositor_private());

    expect(activateB).toHaveBeenCalled();
    expect(winA._forge).toBeUndefined();
  });

  it("closing C, alone in its container, in A B [C] (focused A, B, C) focuses B, not A", () => {
    // No sibling to hand focus to: the fallback over the workspace's windows also
    // goes by focus order, as Mutter's default focus would.
    const { monitor } = getWorkspaceAndMonitor(ctx, 1);
    const [winA, winB, winC] = ["A", "B", "C"].map((id) => createMockWindow({ id, title: id }));
    const tile = (parent, w) => {
      const n = ctx.tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, w);
      n.mode = WINDOW_MODES.TILE;
      return n;
    };
    tile(monitor, winA);
    tile(monitor, winB);
    const con = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new Bin());
    con.layout = LAYOUT_TYPES.VSPLIT;
    const nodeC = tile(con, winC);
    bind([winA, winB, winC]);
    focus(winA);
    focus(winB);
    focus(winC);

    const activateA = vi.spyOn(winA, "activate");
    const activateB = vi.spyOn(winB, "activate");

    vi.spyOn(ctx.tree, "findNodeByActor").mockReturnValue(nodeC);
    ctx.windowManager.windowDestroy(winC.get_compositor_private());

    expect(activateB).toHaveBeenCalled();
    expect(activateA).not.toHaveBeenCalled();
  });

  it("the capture does not call get_tab_list, which asserts on an unmanaging window", () => {
    // The capture runs while the closing window is unmanaging (still in the
    // workspace's MRU list): get_tab_list -> meta_window_is_focusable on it logs
    // a CRITICAL (g_return_val_if_fail (!window->unmanaging)).
    const { monitor } = getWorkspaceAndMonitor(ctx, 1);
    const [winA, winB] = ["A", "B"].map((id) => createMockWindow({ id, title: id }));
    const nodeA = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, winA);
    nodeA.mode = WINDOW_MODES.TILE;
    ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, winB).mode = WINDOW_MODES.TILE;
    bind([winA, winB]);
    focus(winB);
    focus(winA);

    const restore = ctx.windowManager._captureFocusRestore(nodeA);

    expect(ctx.display.get_tab_list).not.toHaveBeenCalled();
    expect(restore.siblings.map((n) => n.nodeValue)).toEqual([winB]);
  });
});
