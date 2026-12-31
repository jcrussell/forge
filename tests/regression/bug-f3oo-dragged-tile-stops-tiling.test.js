import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { GRAB_STATES } from "../../lib/extension/grab.js";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  setPointer,
} from "../mocks/helpers/index.js";
import { GrabOp, Rectangle } from "../mocks/gnome/Meta.js";

/**
 * forge-f3oo: a tile that minimizes or floats while it is dragged is no tile any
 * more, but the grab stayed a tile drag: the button's release dropped the window
 * on another one, and the drop evened out the sizes the user had set.
 */
describe("forge-f3oo: a dragged tile stops tiling", () => {
  let ctx, wm, monitor, a, b, c;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true, "preview-hint-enabled": true },
    });
    ctx.extension.keybindings = { allowDragDropTile: () => true };
    wm = ctx.windowManager;
    monitor = getWorkspaceAndMonitor(ctx).monitor;
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    [a, b, c] = [0.4, 0.25, 0.35].map((share, i) => {
      const { nodeWindow } = createWindowNode(ctx.tree, monitor, {
        windowOverrides: {
          id: `w${i}`,
          workspace: ctx.workspaces[0],
          rect: new Rectangle({ x: 640 * i, y: 0, width: 640, height: 1080 }),
        },
      });
      nodeWindow.percent = share;
      return nodeWindow;
    });
    ctx.display.get_focus_window.mockReturnValue(a.nodeValue);

    // A over C's right edge
    wm._handleGrabOpBegin(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);
    setPointer(1840, 540);
    a.nodeValue.move_frame(true, 1500, 0);
    wm.updateMetaPositionSize(a.nodeValue, "position-changed");
    expect(wm.grab.target).toBe(c);
    expect(wm.grab.preview).toBeTruthy();
  });

  afterEach(() => ctx.cleanup());

  const minimize = (node, minimized) => {
    node.nodeValue.minimized = minimized;
    wm._onMinimizeChange(minimized ? "minimize" : "unminimize", { metaWindow: node.nodeValue });
  };
  const end = () => wm._handleGrabOpEnd(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);

  it("a minimized one drops nothing and comes back in its place", () => {
    const preview = wm.grab.preview;
    minimize(a, true);
    expect(wm.grab.state).toBe(GRAB_STATES.MOVE_FLOAT);
    expect(wm.renderFrozen).toBe(false);
    expect(ctx.tree.dragged).toBeNull();
    expect(global.window_group.contains(preview)).toBe(false);

    end();
    minimize(a, false);

    expect(monitor.childNodes).toEqual([a, b, c]);
    // As after any minimize: a new share for A, the others keep their proportions
    expect(a.percent).toBeCloseTo(1 / 3);
    expect(b.percent / c.percent).toBeCloseTo(0.25 / 0.35);
  });

  it("a floated one drops nothing", () => {
    wm.command({ name: "FloatToggle", mode: WINDOW_MODES.FLOAT, x: 0, y: 0, width: 1, height: 1 });
    expect(a.isFloat()).toBe(true);
    expect(wm.grab.state).toBe(GRAB_STATES.MOVE_FLOAT);
    end();
    expect(monitor.childNodes).toEqual([a, b, c]);
    expect(a.isFloat()).toBe(true);
  });

  it("one whose workspace floats drops nothing", () => {
    wm.floatWorkspace(0);
    expect(a.isFloat()).toBe(true);
    expect(wm.grab.state).toBe(GRAB_STATES.MOVE_FLOAT);
    end();
    expect(monitor.childNodes).toEqual([a, b, c]);
  });

  it("another window that minimizes leaves the drag alone", () => {
    minimize(b, true);
    expect(wm.grab.state).toBe(GRAB_STATES.MOVE_TILE);
    end();
    expect(monitor.childNodes).toEqual([b, c, a]);
  });
});
