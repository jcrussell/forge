import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  createWindowNode,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-vwgc: WindowSwapLastActive called tree.swapPairs with no monitor check, so
 * with the last active window on the other monitor both windows ended up tiled on one
 * monitor. A directional swap does nothing across monitors (sameParentMonitor);
 * swap-last-active now swaps with the most recent window on the focused window's monitor.
 */
describe("Bug forge-vwgc: swap with the last active window stays on one monitor", () => {
  let ctx;
  let a, b, c;
  let leftMon, rightMon;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ globals: { display: { monitorCount: 2 } } });
    const wm = ctx.windowManager;
    wm.move = vi.fn();
    wm.movePointerWith = vi.fn();
    wm.renderTree = vi.fn();

    leftMon = getWorkspaceAndMonitor(ctx, 0, 0).monitor;
    rightMon = getWorkspaceAndMonitor(ctx, 0, 1).monitor;
    leftMon.layout = LAYOUT_TYPES.HSPLIT;
    rightMon.layout = LAYOUT_TYPES.HSPLIT;
    const workspace = ctx.workspaces[0];
    const add = (mon, id, monitor) =>
      createWindowNode(ctx.tree, mon, { windowOverrides: { id, workspace, monitor } }).nodeWindow;
    a = add(leftMon, 9301, 0);
    c = add(leftMon, 9303, 0);
    b = add(rightMon, 9302, 1);
  });

  afterEach(() => ctx.cleanup());

  it("does nothing when no other window is on its monitor", () => {
    ctx.display.get_tab_list = vi.fn(() => [b.nodeValue, a.nodeValue, c.nodeValue]);
    ctx.display.get_focus_window.mockReturnValue(b.nodeValue);

    ctx.windowManager.command({ name: "WindowSwapLastActive" });

    expect(leftMon.childNodes).toEqual([a, c]);
    expect(rightMon.childNodes).toEqual([b]);
    expect(ctx.windowManager.move).not.toHaveBeenCalled();
  });

  it("swaps with the most recent window on its monitor past one on the other monitor", () => {
    ctx.display.get_tab_list = vi.fn(() => [a.nodeValue, b.nodeValue, c.nodeValue]);
    ctx.display.get_focus_window.mockReturnValue(a.nodeValue);

    ctx.windowManager.command({ name: "WindowSwapLastActive" });

    expect(leftMon.childNodes).toEqual([c, a]);
    expect(rightMon.childNodes).toEqual([b]);
  });

  it("still swaps with the last active window on the same monitor", () => {
    ctx.display.get_tab_list = vi.fn(() => [a.nodeValue, c.nodeValue, b.nodeValue]);
    ctx.display.get_focus_window.mockReturnValue(a.nodeValue);

    ctx.windowManager.command({ name: "WindowSwapLastActive" });

    expect(leftMon.childNodes).toEqual([c, a]);
    expect(rightMon.childNodes).toEqual([b]);
  });
});
