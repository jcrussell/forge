import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  createContainerNode,
  getWorkspaceAndMonitor,
  setPointer,
  holdDrag,
} from "../mocks/helpers/index.js";
import { Rectangle } from "../mocks/gnome/Meta.js";

/**
 * forge-dq36: with auto-reorient-on-close on, a drop that empties the
 * container the window came from removed that container after the drop had
 * picked the split of the container it landed in. The removal re-oriented the
 * container that lost it by its shape, and when that was the one the window
 * landed in, the drop's split was lost. The window now leaves first, so the
 * re-orientation comes before the drop picks the split.
 */
describe("forge-dq36: a drop keeps the split it picks", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "auto-reorient-on-close": true } });
  });

  afterEach(() => ctx.cleanup());

  it("keeps a vertical split in a landscape container the dropped window's own one left", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    const rect = { x: 0, y: 0, width: 1920, height: 1080 };
    // Landscape, so auto-reorient-on-close would make it a horizontal split
    const container = createContainerNode(monitor, LAYOUT_TYPES.VSPLIT, rect);
    const own = createContainerNode(container, LAYOUT_TYPES.HSPLIT);
    const add = (parent, mode) => {
      const metaWindow = createMockWindow({ rect: new Rectangle(rect) });
      const node = ctx.tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, metaWindow);
      node.mode = mode;
      return node;
    };
    const dragged = add(own, WINDOW_MODES.TILE);
    const target = add(container, WINDOW_MODES.TILE);

    // The bottom edge of the target: below it, in a vertical split
    holdDrag(ctx.windowManager, dragged, target);
    setPointer(960, 1060);
    ctx.windowManager.moveWindowToPointer(dragged, false);

    expect(container.childNodes).toEqual([target, dragged]);
    expect(container.layout).toBe(LAYOUT_TYPES.VSPLIT);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });
});
