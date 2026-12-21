import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createWindowManagerFixture, createMockWindow } from "../mocks/helpers/index.js";

/**
 * forge-dlie: Mutter emits position-changed and size-changed from inside
 * move_resize_frame (X11, and Wayland when no configure is needed), and
 * window-entered-monitor from inside move_to_monitor, so their handlers run
 * during the render pass that moved the window. The render such a handler
 * asks for was dropped: the render idle's key is held until the pass returns,
 * and a change the handler made to the tree stayed unrendered until some other
 * render. The idle now runs one more pass.
 */
describe("a render asked for during a render pass", () => {
  let ctx, wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    wm = ctx.windowManager;
  });

  afterEach(() => ctx.cleanup());

  /** Two tracked tiles whose moves emit as Mutter's do; `restless`: they land somewhere new each time */
  function track({ restless = false } = {}) {
    let drift = 0;
    const windows = ["A", "B"].map((id) => {
      const metaWindow = createMockWindow({ id, title: id, workspace: ctx.workspaces[0] });
      const move = metaWindow.move_resize_frame.bind(metaWindow);
      metaWindow.move_resize_frame = (user, x, y, width, height) => {
        const old = metaWindow.get_frame_rect();
        const same = old.x === x && old.y === y && old.width === width && old.height === height;
        move(user, restless ? x + ++drift : x, y, width, height);
        if (restless || !same) metaWindow.emit("size-changed", metaWindow);
      };
      ctx.workspaces[0]._windows.push(metaWindow);
      wm.trackWindow(ctx.display, metaWindow);
      return metaWindow;
    });
    ctx.display.get_focus_window.mockReturnValue(windows[0]);
    return windows;
  }

  it("runs one more pass, which settles", () => {
    const [a] = track();
    wm.renderTree("settle");
    // Off its tile, so the next pass moves it
    a.move_frame(false, 500, 500);
    const pass = vi.spyOn(wm.tree, "render");

    wm.renderTree("test");

    // The pass that moved A, and the one its size-changed asked for
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it("runs one pass when no handler asks for another", () => {
    track();
    wm.renderTree("settle");
    const pass = vi.spyOn(wm.tree, "render");

    wm.renderTree("test");

    expect(pass).toHaveBeenCalledTimes(1);
  });

  it("stops when every pass asks for another", () => {
    track({ restless: true });
    const pass = vi.spyOn(wm.tree, "render");

    wm.renderTree("test");

    expect(pass).toHaveBeenCalledTimes(4);
  });
});
