import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import Shell from "../mocks/gnome/Shell.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  createContainerNode,
  tabOf,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-2uc0: a window whose Shell.WindowTracker app is null at map time
 * never gets a tab.
 *
 * Node.app is read at construction, and a window with no app gets no tab
 * (forge-v4u0). Apps that report wm_class late (Anki, Opera, many Flatpaks) have
 * a null app then, so notify::wm-class reads it again (Node.refreshApp) and the
 * render it asks for builds the tab.
 */
describe("Bug forge-2uc0: the app and tab arrive when wm_class lands", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true, "showtab-decoration-enabled": true },
    });
  });

  afterEach(() => {
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  it("creates the missing tab after the app resolves", () => {
    // App is null at map time (late wm_class apps).
    const spy = vi.spyOn(Shell.WindowTracker.prototype, "get_window_app").mockReturnValue(null);

    const { monitor } = getWorkspaceAndMonitor(ctx);
    const group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    const { nodeWindow, metaWindow } = createWindowNode(ctx.tree, group);
    ctx.windowManager.renderTree("map");

    // No app -> no tab, but the node is still a valid tiled window.
    expect(nodeWindow.app).toBeNull();
    expect(tabOf(ctx.tree, nodeWindow)).toBeNull();

    // wm_class lands: the tracker now resolves an app.
    const app = { get_name: () => "Late App", create_icon_texture: () => ({}) };
    spy.mockReturnValue(app);

    ctx.windowManager._bindWindowSignals(metaWindow, metaWindow.get_compositor_private());
    metaWindow.set_wm_class("LateApp");

    expect(nodeWindow.app).toBe(app);
    expect(tabOf(ctx.tree, nodeWindow)).not.toBeNull();
  });
});
