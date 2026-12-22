import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  createContainerNode,
  stripOf,
  tabOf,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-v4u0: a WINDOW node's `app` comes from
 * Shell.WindowTracker.get_window_app(), which can return null, and building a tab
 * from it threw. The window gets no tab until its app resolves, alone or as the
 * window a split's tab stands for.
 */
describe("Bug forge-v4u0: title bars tolerate a null app", () => {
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

  it("does not throw and creates no tab for a window, or a split of one, with no app", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    const { nodeWindow } = createWindowNode(ctx.tree, group);
    const split = createContainerNode(group, LAYOUT_TYPES.HSPLIT);
    createWindowNode(ctx.tree, split);
    const { nodeWindow: other } = createWindowNode(ctx.tree, group);
    nodeWindow.app = null;
    split.firstChild.app = null;

    expect(() => ctx.tree.processNode(ctx.tree)).not.toThrow();

    expect(tabOf(ctx.tree, nodeWindow)).toBeNull();
    expect(tabOf(ctx.tree, split)).toBeNull();
    expect(stripOf(ctx.tree, group).get_children()).toEqual([tabOf(ctx.tree, other)]);
    expect(nodeWindow.renderRect).toBeTruthy();
  });
});
