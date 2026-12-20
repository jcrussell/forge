import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  createContainerNode,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { Rectangle, MotionDirection } from "../mocks/gnome/Meta.js";

/**
 * forge-mnpn: a move out of a group takes the window out of the tree and puts it
 * back. When it is the monitor's only window, the monitor is empty in between, and
 * that is not the last window leaving.
 */
describe("forge-mnpn: the direction of a monitor", () => {
  let ctx, monitor;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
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

  it("outlasts a move of its only window out of a group, and ends with the last window", () => {
    monitor.layout = LAYOUT_TYPES.VSPLIT;
    // Landscape: an empty monitor would go back to side by side
    monitor.rect = { x: 0, y: 0, width: 1920, height: 1080 };
    const group = createContainerNode(monitor, LAYOUT_TYPES.STACKED);
    const window = addTile(group);

    ctx.tree.move(window, MotionDirection.UP);

    expect(monitor.childNodes).toEqual([window]);
    expect(monitor.layout).toBe(LAYOUT_TYPES.VSPLIT);

    ctx.tree.removeNode(window);
    expect(monitor.layout).toBe(LAYOUT_TYPES.HSPLIT);
  });
});
