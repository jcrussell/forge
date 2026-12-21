import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * forge-svmh: Forge gave a minimized tile's share up on the shell's minimize
 * and unminimize signals, which the shell emits only when it plays the
 * minimize effect: a window minimized on another workspace, or during a
 * workspace switch, kept its share, and one unminimized there took none
 * back. The window's own notify::minimized, which Mutter emits for every
 * minimize and unminimize, now drives it.
 */
describe("forge-svmh: a minimize the shell does not animate still moves the share", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    vi.spyOn(ctx.windowManager, "renderTree").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  function tiles() {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    return [0.7, 0.3].map((share, i) => {
      const metaWindow = createMockWindow({ id: `w${i}`, title: `w${i}` });
      const node = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, metaWindow);
      node.mode = WINDOW_MODES.TILE;
      node.percent = share;
      ctx.windowManager._bindWindowSignals(metaWindow, metaWindow.get_compositor_private());
      return node;
    });
  }

  it("minimized with only notify::minimized, its sibling takes the space, and gives it back", () => {
    const [wide, narrow] = tiles();

    narrow.nodeValue.minimize();

    expect(narrow.percent).toBe(0);
    expect(wide.percent).toBeCloseTo(1);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);

    narrow.nodeValue.unminimize();

    expect(narrow.percent).toBeCloseTo(0.5);
    expect(wide.percent).toBeCloseTo(0.5);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });
});
