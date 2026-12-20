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

/** What a drop leaves for the layout that follows it. */
describe("after a drop", () => {
  let ctx, monitor;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "dnd-center-layout": "tabbed" } });
    monitor = getWorkspaceAndMonitor(ctx).monitor;
    monitor.layout = LAYOUT_TYPES.HSPLIT;
  });

  afterEach(() => ctx.cleanup());

  const addTile = (parent, rect = { x: 0, y: 0, width: 640, height: 1080 }) => {
    const metaWindow = createMockWindow({ rect: new Rectangle(rect) });
    const node = ctx.tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, metaWindow);
    node.mode = WINDOW_MODES.TILE;
    return node;
  };

  const drop = (dragged, target, x, y) => {
    holdDrag(ctx.windowManager, dragged, target);
    setPointer(x, y);
    ctx.windowManager.moveWindowToPointer(dragged, false);
  };

  it("forge-7w97: a group a center drop made has no split to go back to", () => {
    const dragged = addTile(monitor);
    addTile(monitor);
    const target = addTile(monitor);

    drop(dragged, target, 320, 540);

    const group = target.parentNode;
    expect(group.childNodes).toEqual([target, dragged]);
    expect(group.layout).toBe(LAYOUT_TYPES.TABBED);
    group.restoreSplitLayout(LAYOUT_TYPES.HSPLIT);
    expect(group.layout).toBe(LAYOUT_TYPES.HSPLIT);
  });

  it("forge-hz5s: the next window opens beside the dropped one", () => {
    const dragged = addTile(monitor);
    addTile(monitor);
    const target = addTile(monitor);

    drop(dragged, target, 320, 10);

    expect(target.parentNode.childNodes).toEqual([dragged, target]);
    expect(ctx.tree.attachNode).toBe(dragged);
  });
});
