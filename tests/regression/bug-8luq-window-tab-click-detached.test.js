import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createContainerNode,
  createWindowNode,
  tabOf,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-8luq: a click on a tab whose window has left the tree, before a
 * render takes the tab off the strip, must not throw and still activates the
 * window.
 */
describe("Bug forge-8luq: window tab click on a detached node", () => {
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

  it("does not throw when the tab is clicked after the node lost its parent", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    const { nodeWindow, metaWindow } = createWindowNode(ctx.tree, group);
    createWindowNode(ctx.tree, group);
    ctx.tree.processNode(ctx.tree);
    const tab = tabOf(ctx.tree, nodeWindow);
    const activate = vi.spyOn(metaWindow, "activate");

    ctx.tree.detach(nodeWindow);
    expect(nodeWindow.parentNode).toBeNull();

    expect(() => tab.get_child_at_index(1).emit("clicked")).not.toThrow();
    expect(tab.has_style_class_name("window-tabbed-tab-active")).toBe(true);
    expect(activate).toHaveBeenCalledOnce();
  });
});
