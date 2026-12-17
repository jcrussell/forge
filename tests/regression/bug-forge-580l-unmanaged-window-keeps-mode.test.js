import { describe, it, expect, afterEach } from "vitest";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-580l: between Mutter's `unmanaged` and the destroy of the window's
 * actor (the shell's close animation) the tree still holds the window, and
 * meta_window_unmanage has cleared its workspace and its actor. A window that
 * floats because its workspace does not tile would read as a tile, so a
 * render in that gap would tile it for the rest of its close animation.
 */
describe("forge-580l: a window Mutter has unmanaged keeps its mode", () => {
  let ctx;
  afterEach(() => ctx.cleanup());

  it("is not decided again by processFloats", () => {
    ctx = createWindowManagerFixture({ settings: { "workspace-skip-tile": "0" } });
    const wm = ctx.windowManager;
    const metaWindow = createMockWindow({ id: 5801, workspace: ctx.workspaces[0] });
    ctx.workspaces[0]._windows.push(metaWindow);
    wm.trackWindow(ctx.display, metaWindow);
    wm.processFloats();
    const node = wm.findNodeWindow(metaWindow);
    expect(node.isFloat()).toBe(true);
    // As meta_window_unmanage leaves it while an effect holds the actor
    metaWindow.get_compositor_private = () => null;
    ctx.workspaces[0]._windows.length = 0;
    metaWindow.change_workspace(null);

    wm.processFloats();

    expect(node.isFloat()).toBe(true);
  });
});
