import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  createContainerNode,
  getWorkspaceAndMonitor,
  setPointer,
} from "../mocks/helpers/index.js";
import { Rectangle } from "../mocks/gnome/Meta.js";

/**
 * forge-dync: dropping the lone window of a monitor on the edge of a stacked
 * or tabbed group takes the detach path, which split the dragged window and
 * then moved its parent, taken to be the container split() made. For the only
 * child of a split parent split() makes no container (it turns the parent's
 * direction), so the parent was the MONITOR node, and the drop moved the
 * monitor into the group: verifyIntegrity reported monitor-children and every
 * later render threw until a reload.
 *
 * The drop now moves the container split() made, or the window itself when it
 * made none.
 */
describe("forge-dync: a detach drop never moves a monitor", () => {
  let ctx;
  let mon0;
  let mon1;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ globals: { display: { monitorCount: 2 } } });
    mon0 = getWorkspaceAndMonitor(ctx, 0, 0).monitor;
    mon1 = getWorkspaceAndMonitor(ctx, 0, 1).monitor;
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function windowOn(parent, monitor, rect) {
    const metaWindow = createMockWindow({
      rect: new Rectangle(rect),
      monitor,
      workspace: ctx.workspaces[0],
    });
    const node = ctx.tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, metaWindow);
    node.mode = WINDOW_MODES.TILE;
    return node;
  }

  /** Drag `dragged` onto the left edge of `target` and drop it there. */
  function dropOnLeftEdge(dragged, target) {
    const rect = target.nodeValue.get_frame_rect();
    dragged.mode = WINDOW_MODES.GRAB_TILE;
    ctx.windowManager.nodeWinAtPointer = target;
    setPointer(rect.x + 20, rect.y + rect.height / 2);
    ctx.windowManager.moveWindowToPointer(dragged, false);
    dragged.mode = WINDOW_MODES.TILE;
  }

  const right = { x: 1920, y: 0, width: 1920, height: 1080 };

  it("moves the window, not its monitor, onto a stacked monitor", () => {
    mon0.layout = LAYOUT_TYPES.HSPLIT;
    const w = windowOn(mon0, 0, { x: 0, y: 0, width: 1920, height: 1080 });
    mon1.layout = LAYOUT_TYPES.STACKED;
    const a = windowOn(mon1, 1, right);
    windowOn(mon1, 1, right);

    dropOnLeftEdge(w, a);

    expect(ctx.tree.verifyIntegrity()).toEqual([]);
    expect(mon0.parentNode.childNodes).toEqual([mon0, mon1]);
    expect(mon0.childNodes).toEqual([]);
    expect(w.parentNode).toBe(mon1);
    expect(mon1.childNodes.indexOf(w)).toBe(mon1.childNodes.indexOf(a) - 1);
  });

  it("moves the window beside a tabbed group on the other monitor", () => {
    mon0.layout = LAYOUT_TYPES.VSPLIT;
    const w = windowOn(mon0, 0, { x: 0, y: 0, width: 1920, height: 1080 });
    mon1.layout = LAYOUT_TYPES.HSPLIT;
    const group = createContainerNode(mon1, LAYOUT_TYPES.TABBED);
    const a = windowOn(group, 1, right);
    windowOn(group, 1, right);

    dropOnLeftEdge(w, a);

    expect(ctx.tree.verifyIntegrity()).toEqual([]);
    expect(mon0.childNodes).toEqual([]);
    expect(w.parentNode).toBe(mon1);
    expect(mon1.childNodes).toEqual([w, group]);
  });
});
