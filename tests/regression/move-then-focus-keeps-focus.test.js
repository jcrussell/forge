import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Move finishes 220 ms after the key press: in a stacked or tabbed container it
 * activates the moved window again and takes the pointer to it. When another
 * window gets focus in between, the finish must not pull focus back.
 */
describe("Move's deferred finish leaves a later focus change alone", () => {
  let ctx, wm, pending;
  const realTimeoutAdd = GLib.timeout_add;

  beforeEach(() => {
    pending = [];
    GLib.timeout_add = (_priority, _interval, cb) => pending.push(cb);
    ctx = createWindowManagerFixture();
    wm = ctx.windowManager;
  });

  afterEach(() => {
    GLib.timeout_add = realTimeoutAdd;
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  const flush = () => {
    while (pending.length) {
      const cb = pending.shift();
      if (cb() === true) pending.push(cb);
    }
  };

  /** Three stacked windows, the first focused and just moved. */
  function moveInStack() {
    const windows = ["A", "B", "C"].map((wm_class) =>
      createMockWindow({ wm_class, workspace: ctx.workspaces[0] })
    );
    windows.forEach((w) => wm.trackWindow(null, w));
    getWorkspaceAndMonitor(ctx, 0, 0).monitor.layout = LAYOUT_TYPES.STACKED;
    flush();
    ctx.display.get_focus_window.mockReturnValue(windows[0]);
    wm.command({ name: "Move", direction: "Down" });
    return windows;
  }

  it("activates the moved window when it still has focus", () => {
    const [a] = moveInStack();
    const activate = vi.spyOn(a, "activate");
    flush();
    expect(activate).toHaveBeenCalled();
  });

  it("does not activate it once another window has focus", () => {
    const [a, b] = moveInStack();
    const activate = vi.spyOn(a, "activate");
    ctx.display.get_focus_window.mockReturnValue(b);
    b.emit("focus", b);
    flush();
    expect(activate).not.toHaveBeenCalled();
    expect(wm.lastFocusedWindow).toBe(wm.tree.findNode(b));
  });
});
