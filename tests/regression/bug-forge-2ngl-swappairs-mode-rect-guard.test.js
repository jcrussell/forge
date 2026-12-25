import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import {
  createMockWindow,
  createTreeFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-2ngl: swapPairs exchanged the pair's modes BEFORE the get_frame_rect
 * null-guard. On the null-rect early-return (Bug #354 added the guard precisely
 * because a live window can transiently return null post sleep/resume) the two
 * nodes kept their EXCHANGED modes while their tree positions were untouched — a
 * FLOAT/TILE pair stranded the wrong window in/out of tiling, since renderTree
 * treats node.mode as authoritative and nothing re-corrected it.
 *
 * Fix: change modes only AFTER both frame rects validate. Floats are no longer
 * swappable (forge-no5x), so the mode change left was the GRAB_TILE -> TILE
 * normalization (forge-j9fo); an aborted swap must not apply it either. A drag
 * is now the tree's `dragged` node, not a mode, so swapPairs changes no mode at
 * all; an aborted swap still leaves the pair where and as it was.
 */
describe("Bug forge-2ngl: swapPairs leaves modes untouched on a null-rect abort", () => {
  let ctx;

  beforeEach(() => {
    ctx = createTreeFixture({ fullExtWm: true });
  });

  afterEach(() => ctx.cleanup());

  it("leaves a dragged pair's modes and places alone when a frame rect is null", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const tileWin = createMockWindow({ id: 3001 });
    const grabWin = createMockWindow({ id: 3002 });
    const tileNode = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, tileWin);
    const grabNode = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, grabWin);

    tileNode.mode = WINDOW_MODES.TILE;
    // A floating partner is rejected up front (forge-no5x); a drag-swap's
    // dragged tile still reaches the exchange.
    grabNode.mode = WINDOW_MODES.TILE;
    ctx.tree.dragged = grabNode;

    // Bug #354's transient failure: one participant returns a null frame rect.
    tileWin.get_frame_rect = () => null;

    ctx.tree.swapPairs(grabNode, tileNode, false);

    // The swap aborted, so both modes and places must be exactly as they were.
    expect(tileNode.mode).toBe(WINDOW_MODES.TILE);
    expect(grabNode.mode).toBe(WINDOW_MODES.TILE);
    expect(ctx.tree.dragged).toBe(grabNode);
    expect(monitor.childNodes).toEqual([tileNode, grabNode]);
  });
});
