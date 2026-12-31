import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { Bin } from "../mocks/gnome/St.js";
import { MotionDirection } from "../mocks/gnome/Meta.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-431n: a container whose last tile minimizes gives up its share
 * (fixShares). A tile that then moved into it, or a window that opened in it,
 * left it at 0, and computeSizes gave it 1/n against siblings that sum to 1:
 * a quarter instead of a third beside two equal siblings.
 *
 * Fix: a container that gave its share up takes one again when a tile joins it
 * (Tree.settle), as it already did when its own tile unminimized.
 */
describe("Bug forge-431n: a container that gave up its share takes it back when a tile joins it", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  const tile = (parent, id) => {
    const win = createMockWindow({ wm_class: "App", id, title: `w${id}`, allows_resize: true });
    const node = ctx.tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, win);
    node.mode = WINDOW_MODES.TILE;
    return node;
  };

  const con = (parent, layout) => {
    const node = ctx.tree.createNode(parent.nodeValue, NODE_TYPES.CON, new Bin());
    node.layout = layout;
    return node;
  };

  // parent holds A, B and the container C, a third each; C's only tile minimizes
  function emptiedThird(parent) {
    const a = tile(parent, 1);
    const b = tile(parent, 2);
    const c = con(parent, LAYOUT_TYPES.VSPLIT);
    const x = tile(c, 3);
    [a, b, c].forEach((n) => (n.percent = 1 / 3));
    x.nodeValue.minimized = true;
    ctx.windowManager._onMinimizeChange("minimize", { metaWindow: x.nodeValue });
    return { a, b, c };
  }

  function expectThirds({ a, b, c }) {
    expect(c.percent).toBeCloseTo(1 / 3);
    expect(a.percent).toBeCloseTo(b.percent);
    expect(a.percent + b.percent + c.percent).toBeCloseTo(1);
  }

  it("when a tile of another container joins it", () => {
    // outer: A | C | S, a third each; S holds Y / Z, and Y joins C
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const outer = con(monitor, LAYOUT_TYPES.HSPLIT);
    const a = tile(outer, 1);
    const c = con(outer, LAYOUT_TYPES.VSPLIT);
    const x = tile(c, 3);
    const s = con(outer, LAYOUT_TYPES.VSPLIT);
    const y = tile(s, 4);
    tile(s, 5);
    [a, c, s].forEach((n) => (n.percent = 1 / 3));
    x.nodeValue.minimized = true;
    ctx.windowManager._onMinimizeChange("minimize", { metaWindow: x.nodeValue });
    expect(c.percent).toBe(0);

    ctx.tree.detach(y);
    ctx.tree.attach(y, c);

    expect(y.parentNode).toBe(c);
    expectThirds({ a, b: s, c });
  });

  it("when a window opens in it", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const outer = con(monitor, LAYOUT_TYPES.HSPLIT);
    const nodes = emptiedThird(outer);
    expect(nodes.c.percent).toBe(0);

    ctx.tree.attachNode = nodes.c;
    const win = createMockWindow({ wm_class: "App", id: 6, title: "new" });
    ctx.windowManager.trackWindow(null, win);
    // The render decides its mode
    ctx.windowManager.processFloats();

    expect(ctx.windowManager.findNodeWindow(win).parentNode).toBe(nodes.c);
    expectThirds(nodes);
  });

  it("when it sits directly under the monitor", () => {
    // monitor: A (0.5) | B (0.25) | C (0.25); C's tile minimizes, then one opens in C
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const { a, b, c } = emptiedThird(monitor);
    a.percent = 0.5;
    b.percent = 0.25;

    ctx.tree.attachNode = c;
    ctx.windowManager.trackWindow(null, createMockWindow({ wm_class: "App", id: 7, title: "n" }));
    ctx.windowManager.processFloats();

    expect(c.percent).toBeCloseTo(1 / 3);
    expect(a.percent / b.percent).toBeCloseTo(2);
    expect(a.percent + b.percent + c.percent).toBeCloseTo(1);
  });
});
