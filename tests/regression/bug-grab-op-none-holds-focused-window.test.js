import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { GRAB_STATES } from "../../lib/extension/grab.js";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
} from "../mocks/helpers/index.js";
import { GrabOp, Rectangle } from "../mocks/gnome/Meta.js";

/**
 * Dash to Panel emits grab-op-begin with a null window and op when an app icon is
 * clicked (GJS hands the null op over as GrabOp.NONE), and no grab-op-end follows.
 * Forge took it for a grab of the focused window, and move() skipped that window
 * in every render until some other grab ended: it kept its old size when a window
 * opened next to it or closed.
 */
describe("a grab-op-begin with no grab op is not a grab", () => {
  let ctx, wm, a;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    wm = ctx.windowManager;
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    [a] = [0, 960].map(
      (x, i) =>
        createWindowNode(ctx.tree, monitor, {
          windowOverrides: {
            id: `w${i}`,
            workspace: ctx.workspaces[0],
            rect: new Rectangle({ x, y: 0, width: 960, height: 1080 }),
          },
        }).nodeWindow
    );
    ctx.display.get_focus_window.mockReturnValue(a.nodeValue);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  it("still lays the focused window out", () => {
    wm._handleGrabOpBegin(ctx.display, null, GrabOp.NONE);
    const spy = vi.spyOn(a.nodeValue, "move_resize_frame");

    wm.move(a.nodeValue, { x: 0, y: 0, width: 640, height: 1080 });

    expect(spy).toHaveBeenCalled();
    expect(wm.grab.state).toBe(GRAB_STATES.IDLE);
    expect(wm.grab.holds(a)).toBe(false);
  });

  it("leaves a keyboard resize to its own debounced end", () => {
    wm.resize(GrabOp.KEYBOARD_RESIZING_E, 10);
    expect(wm.timers.has("manual-resize-end")).toBe(true);

    wm._handleGrabOpBegin(ctx.display, null, GrabOp.NONE);

    expect(wm.timers.has("manual-resize-end")).toBe(true);
    expect(wm.grab.op).toBe(GrabOp.KEYBOARD_RESIZING_E);
  });

  it("still holds a window under a real grab (control)", () => {
    wm._handleGrabOpBegin(ctx.display, a.nodeValue, GrabOp.RESIZING_E);
    const spy = vi.spyOn(a.nodeValue, "move_resize_frame");

    wm.move(a.nodeValue, { x: 0, y: 0, width: 640, height: 1080 });

    expect(spy).not.toHaveBeenCalled();
  });
});
