import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  setPointer,
} from "../mocks/helpers/index.js";
import { Rectangle } from "../mocks/gnome/Meta.js";

/** Hold `node` in a tile drag; `target` is the window under the pointer. */
const holdDrag = (wm, node, target) => {
  node.mode = WINDOW_MODES.GRAB_TILE;
  wm.nodeWinAtPointer = target;
};

/**
 * A drop takes the dragged window out of the tree before it lands (Tree.detach),
 * and a drop that wraps the tile under the pointer does so with split(), which
 * refuses a floating window. A drop onto a floating window (a dialog, or a tile
 * floated during the drag) threw after the detach, so the dragged window was in
 * no container: Forge lost it, and its border stayed in window_group (the e2e
 * fuzzer's orphan-decoration). Only a tile is a drop target, as only tiles are
 * when the drag looks for one (_findNodeWindowAtPointer).
 */
describe("forge-l1qb.6: a drop onto a floating window drops nothing", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
  });

  afterEach(() => ctx.cleanup());

  const setup = () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    const add = (mode, rect) => {
      const metaWindow = createMockWindow({ rect: new Rectangle(rect) });
      const node = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, metaWindow);
      node.mode = mode;
      return node;
    };
    const tile = add(WINDOW_MODES.TILE, { x: 0, y: 0, width: 960, height: 1080 });
    const dragged = add(WINDOW_MODES.TILE, { x: 960, y: 0, width: 960, height: 1080 });
    const dialog = add(WINDOW_MODES.FLOAT, { x: 660, y: 340, width: 600, height: 400 });
    return { monitor, tile, dragged, dialog };
  };

  it.each([
    ["center", 960, 540],
    ["bottom edge", 960, 730],
  ])("keeps the dragged window where it was on a drop at the %s", (_zone, x, y) => {
    const { monitor, tile, dragged, dialog } = setup();

    holdDrag(ctx.windowManager, dragged, dialog);
    setPointer(x, y);
    ctx.windowManager.moveWindowToPointer(dragged, false);

    expect(monitor.childNodes).toEqual([tile, dragged, dialog]);
    expect(ctx.tree.findNode(dragged.nodeValue)).toBe(dragged);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });
});
