import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * Forge does not track the desktop-icons window (Wayland), so a click on the
 * desktop gives the focus to a window without a focus handler of Forge's. The
 * tile that had the focus kept its focus border until the next render.
 */
describe("the desktop-icons window takes the focus", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "focus-border-toggle": true, "window-gap-size": 4 },
    });
    ctx.windowManager._bindSignals();
  });

  afterEach(() => {
    ctx.windowManager._removeSignals();
    ctx.cleanup();
  });

  const open = (id, props = {}) => {
    const metaWindow = createMockWindow({ id, title: id, workspace: ctx.workspaces[0], ...props });
    ctx.windowManager.trackWindow(ctx.display, metaWindow);
    return metaWindow;
  };

  it("the borders are refreshed", () => {
    const wm = ctx.windowManager;
    open("A");
    const desktop = open("D", { title: "Desktop Icons 1", wm_class: "gjs" });
    expect(wm.findNodeWindow(desktop)).toBeNull();
    const refresh = vi.spyOn(wm, "updateBorderLayout").mockImplementation(() => {});

    ctx.display.get_focus_window.mockReturnValue(desktop);
    ctx.display.emit("notify::focus-window");

    expect(refresh).toHaveBeenCalled();
  });
});
