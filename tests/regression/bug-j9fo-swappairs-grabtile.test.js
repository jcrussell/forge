import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import {
  createMockWindow,
  createTreeFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-j9fo: swapPairs transfers GRAB_TILE to the stationary swap target.
 *
 * Drag-drop center swap calls swapPairs(draggedNode, referenceNode). swapPairs
 * exchanged the pair's modes, so the stationary referenceNode received the
 * dragged node's GRAB_TILE while the dragged node became TILE. _grabCleanup only
 * resets the dragged node, so the reference node was stranded in GRAB_TILE (excluded
 * from tiling, forces equal splits). Masked today only by forge-te9o's clobber.
 *
 * Fix: swapPairs normalizes GRAB_TILE -> TILE so neither node keeps GRAB_TILE.
 * (It no longer exchanges modes at all: floats are not swappable, forge-no5x.)
 * The drag is now the tree's `dragged` node, not a mode: a swap moves the
 * dragged node and leaves both modes and the drag alone.
 */
describe("Bug forge-j9fo: swapPairs leaves the modes and the drag alone", () => {
  let ctx;

  beforeEach(() => {
    ctx = createTreeFixture({ fullExtWm: true });
  });

  afterEach(() => ctx.cleanup());

  it("keeps both nodes tiled and the dragged node dragged", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const reference = createMockWindow({ id: 2001 });
    const dragged = createMockWindow({ id: 2002 });
    const referenceNode = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, reference);
    const draggedNode = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, dragged);

    referenceNode.mode = WINDOW_MODES.TILE;
    draggedNode.mode = WINDOW_MODES.TILE;
    ctx.tree.dragged = draggedNode;

    ctx.tree.swapPairs(draggedNode, referenceNode, false);

    expect(referenceNode.mode).toBe(WINDOW_MODES.TILE);
    expect(draggedNode.mode).toBe(WINDOW_MODES.TILE);
    expect(ctx.tree.dragged).toBe(draggedNode);
    expect(monitor.childNodes).toEqual([draggedNode, referenceNode]);
  });
});
