import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createContainerNode,
  holdDrag,
} from "../mocks/helpers/index.js";

/**
 * forge-00rh: while a tile is dragged, the layout leaves it out
 * (getTiledChildren), and the share rule read the tiles the same way: a
 * container whose only tile is the dragged one counted as holding none, so
 * the rule failed at its parent, which still gave the container its share.
 * A forced render mid-drag (dev builds check the tree on every render)
 * reported share-sum. The drag takes the tile out of the layout, not out of
 * its place: the share rule, like Tree.settle, counts it.
 */
describe("forge-00rh: the share rule holds mid-drag", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    vi.spyOn(ctx.windowManager, "renderTree").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  function tile(parent, share) {
    const metaWindow = createMockWindow({ title: "w", workspace: ctx.workspaces[0] });
    const node = ctx.tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, metaWindow);
    node.mode = WINDOW_MODES.TILE;
    node.percent = share;
    return node;
  }

  it("a container whose only tile is dragged keeps its share, and the rule holds", () => {
    // MONITOR: A (0.33) | B (0.42) | [D] (0.25)
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    const a = tile(monitor, 0.33);
    tile(monitor, 0.42);
    const con = createContainerNode(monitor, LAYOUT_TYPES.VSPLIT);
    con.percent = 0.25;
    const d = tile(con, 0);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);

    holdDrag(ctx.windowManager, d, a);
    // What a forced render runs before it lays the tree out
    ctx.windowManager.processFloats();

    expect(con.percent).toBe(0.25);
    expect(ctx.tree.verifyIntegrity().map((v) => v.rule)).toEqual([]);
  });
});
