import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { GRAB_STATES } from "../../lib/extension/grab.js";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  setPointer,
} from "../mocks/helpers/index.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

/**
 * forge-pqmm: a tree reload during a tile drag left the grab out of step with
 * the tree. reloadTree rebuilds every node, so the new tree has no dragged node,
 * but the grab stayed a tile drag of the old node: the render stayed frozen (the
 * reload's own render was dropped), the drop preview stayed up, and the drop was
 * lost, until grab-op-end.
 *
 * Fix: the grab takes the reload as an event. A tile drag lets go of its drag and
 * goes on as a plain move until Mutter's end, which drops nothing.
 */
describe("forge-pqmm: a reload during a tile drag", () => {
  let ctx;
  let wm;
  let a;
  let b;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "preview-hint-enabled": true } });
    wm = ctx.windowManager;
    ctx.extension.keybindings = { allowDragDropTile: () => true };
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    [a, b] = [0, 960].map((x) => {
      const metaWindow = createMockWindow({
        workspace: ctx.workspaces[0],
        rect: { x, y: 0, width: 960, height: 1080 },
      });
      ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, metaWindow).mode =
        WINDOW_MODES.TILE;
      return metaWindow;
    });
    ctx.display.get_tab_list.mockImplementation(() => [a, b]);
    ctx.display.get_focus_window.mockReturnValue(a);
  });

  afterEach(() => ctx.cleanup());

  it("lets the reload's render run and ends without a drop", () => {
    setPointer(100, 100);
    wm._handleGrabOpBegin(ctx.display, a, GrabOp.MOVING_UNCONSTRAINED);
    vi.spyOn(wm, "findNodeWindowAtPointer").mockImplementation(() => wm.findNodeWindow(b));
    setPointer(1400, 540);
    a.move_frame(true, 1200, 300);
    wm.updateMetaPositionSize(a, "test");
    const preview = wm.grab.preview;
    expect(preview).toBeTruthy();

    const render = vi.spyOn(wm.tree, "render");
    wm.reloadTree("test");

    expect(render).toHaveBeenCalledWith("test");
    expect(wm.renderFrozen).toBe(false);
    expect(wm.grab.state).toBe(GRAB_STATES.MOVE_FLOAT);
    expect(wm.grab.node).toBe(wm.findNodeWindow(a));
    expect(wm.tree.dragged).toBeNull();
    expect(global.window_group.contains(preview)).toBe(false);

    const drop = vi.spyOn(wm, "_executeDropOperation");
    wm._handleGrabOpEnd(ctx.display, a, GrabOp.MOVING_UNCONSTRAINED);
    expect(drop).not.toHaveBeenCalled();
    expect(wm.grab.state).toBe(GRAB_STATES.IDLE);
  });
});
