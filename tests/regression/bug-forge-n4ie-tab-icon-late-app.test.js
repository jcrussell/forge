import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Shell from "../mocks/gnome/Shell.js";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  createContainerNode,
  tabOf,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-n4ie: when a window's app resolves late (the forge-3qq set: Anki,
 * Opera, many Flatpaks), refreshApp re-read the app but a tab built from an
 * earlier (window-backed fallback) app kept its icon, a window's and a split's
 * alike. The null-app-at-map-time case (no tab until the app resolves) is
 * forge-2uc0.
 */
describe("Bug forge-n4ie: tab icons follow an app that resolves late", () => {
  let ctx;
  let trackerSpy;

  const app = (name) => {
    const icon = { name };
    return { get_name: () => name, create_icon_texture: vi.fn(() => icon), icon };
  };
  const tabIcon = (node) => tabOf(ctx.tree, node).get_child_at_index(0).child;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true, "showtab-decoration-enabled": true },
    });
    trackerSpy = vi.spyOn(Shell.WindowTracker.prototype, "get_window_app");
  });

  afterEach(() => {
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  // A tabbed group of one window, or of one split holding a window
  function group(split = false) {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const tabbed = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    const parent = split ? createContainerNode(tabbed, LAYOUT_TYPES.HSPLIT) : tabbed;
    const { nodeWindow } = createWindowNode(ctx.tree, parent);
    ctx.tree.processNode(ctx.tree);
    return { nodeWindow, tabbed: split ? parent : nodeWindow };
  }

  it.each([
    ["a window's", false],
    ["a split's", true],
  ])("gives %s tab the resolved app's icon", (_name, split) => {
    const fallback = app("fallback");
    const real = app("Real");
    trackerSpy.mockReturnValue(fallback);
    const { nodeWindow, tabbed } = group(split);
    const tab = tabOf(ctx.tree, tabbed);
    expect(tabIcon(tabbed)).toBe(fallback.icon);

    trackerSpy.mockReturnValue(real);
    nodeWindow.refreshApp();
    ctx.windowManager.updateDecorationLayout();

    expect(tabOf(ctx.tree, tabbed)).toBe(tab);
    expect(tabIcon(tabbed)).toBe(real.icon);
  });

  it("keeps the icon when the app is unchanged or resolves to null", () => {
    const real = app("Real");
    trackerSpy.mockReturnValue(real);
    const { nodeWindow } = group();

    nodeWindow.refreshApp();
    ctx.tree.processNode(ctx.tree);
    trackerSpy.mockReturnValue(null);
    nodeWindow.refreshApp();
    ctx.tree.processNode(ctx.tree);

    expect(real.create_icon_texture).toHaveBeenCalledTimes(1);
    expect(tabIcon(nodeWindow)).toBe(real.icon);
  });
});
