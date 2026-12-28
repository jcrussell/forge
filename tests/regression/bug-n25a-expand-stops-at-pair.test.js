import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { Rectangle } from "../mocks/gnome/Meta.js";

// Window minimum sizes come from Meta.Window.get_min_size(), Mutter 50+ (compat.md)
vi.mock("resource:///org/gnome/shell/misc/config.js", () => ({ PACKAGE_VERSION: "50.0" }));

/**
 * forge-n25a: a keyboard expand took its delta from the pair with no bound.
 * Pressed past the pair's edge, the pair's share went to 0 or below, the tree
 * gave it an equal share back, and the node shrank: the opposite of what the
 * key asked for. An expand now stops where the pair reaches its minimum size,
 * at least a pixel, as a pointer resize does.
 */
describe("Bug forge-n25a: a keyboard expand stops at the pair's minimum", () => {
  let ctx;
  const wm = () => ctx.windowManager;

  const tile = (parent, size_hints = null) => {
    const metaWindow = createMockWindow({ rect: new Rectangle({}), size_hints });
    const node = ctx.tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, metaWindow);
    node.mode = WINDOW_MODES.TILE;
    node.percent = 0.5;
    return node;
  };

  function twoTiles(pairHints) {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    monitor.rect = { x: 0, y: 0, width: 1000, height: 800 };
    const a = tile(monitor);
    const b = tile(monitor, pairHints);
    vi.spyOn(wm(), "renderTree").mockImplementation(() => {});
    ctx.display.get_focus_window.mockReturnValue(a.nodeValue);
    return { a, b };
  }

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    wm().calculateGaps = () => 0;
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it.each([
    ["with a minimum size", { min_width: 400, min_height: 0 }, 400],
    ["without one, at 100 px (forge-3cr9)", null, 100],
  ])("repeated expand never shrinks the node and leaves the pair %s", (_, hints, min) => {
    const { a, b } = twoTiles(hints);
    let last = a.percent;
    for (let i = 0; i < 12; i++) {
      wm().expand(150);
      expect(a.percent).toBeGreaterThanOrEqual(last);
      last = a.percent;
    }
    expect(b.percent * 1000).toBeCloseTo(min, 6);
    expect(a.percent + b.percent).toBeCloseTo(1, 9);
  });

  it("does not render when there is nothing left to take", () => {
    const { b } = twoTiles({ min_width: 400, min_height: 0 });
    wm().expand(600);
    const render = vi.mocked(wm().renderTree);
    render.mockClear();
    wm().expand(50);
    expect(render).not.toHaveBeenCalled();
    expect(b.percent * 1000).toBeCloseTo(400, 6);
  });
});
