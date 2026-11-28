import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-ld1u: WindowSwapLastActive asked Mutter for get_tab_next(focused). Mutter
 * looks the focused window up in the workspace's NORMAL tab list, which leaves out
 * skip-taskbar windows (most dialogs), unfocusable windows and windows on another
 * workspace. For those the lookup is NULL: "find_tab_forward: assertion 'start !=
 * NULL' failed" (11 times in one fuzz run), and the swap target was null.
 *
 * Fix: the tab list is in most-recently-used order, so take its first window that
 * isn't the focused one.
 */
describe("Bug forge-ld1u: swap with the last active window when the focused one isn't listed", () => {
  let ctx;
  let a, b, c;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    const wm = ctx.windowManager;
    wm.move = vi.fn();
    wm.movePointerWith = vi.fn();
    wm.renderTree = vi.fn();

    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    const workspace = ctx.workspaces[0];
    const add = (id) =>
      createWindowNode(ctx.tree, monitor, { windowOverrides: { id, workspace } }).nodeWindow;
    a = add(9201);
    b = add(9202);
    c = add(9203);

    // Model Mutter: get_tab_next finds its start window in the tab list or asserts.
    const tabList = [c.nodeValue, b.nodeValue];
    ctx.display.get_tab_list = vi.fn(() => tabList);
    ctx.display.get_tab_next = vi.fn((type, ws, window) => {
      const i = tabList.indexOf(window);
      if (i < 0) return null; // find_tab_forward: assertion 'start != NULL' failed
      return tabList[(i + 1) % tabList.length];
    });
  });

  afterEach(() => ctx.cleanup());

  it("swaps the focused window with the most recently used listed window", () => {
    // A is focused but, like a skip-taskbar window, not in the tab list.
    ctx.display.get_focus_window.mockReturnValue(a.nodeValue);

    ctx.windowManager.command({ name: "WindowSwapLastActive" });

    expect(a.parentNode.childNodes).toEqual([c, b, a]);
    expect(ctx.display.get_tab_next).not.toHaveBeenCalled();
  });

  it("still swaps with the window used before the focused one", () => {
    ctx.display.get_focus_window.mockReturnValue(c.nodeValue);

    ctx.windowManager.command({ name: "WindowSwapLastActive" });

    expect(a.parentNode.childNodes).toEqual([a, c, b]);
  });
});
