import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES, NODE_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  finalizeWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  createContainerNode,
  stripOf,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-e5mh (audit-2026-07 / C15): updateDecorationLayout() calls
 * showing_on_its_workspace()/minimized and Compat.isMaximized/is_fullscreen on
 * every WINDOW node's nodeValue with no Utils.isWindowAlive. It is invoked pre-prune
 * from showing-desktop-changed, active-workspace-changed, workspace-removed, etc.,
 * so a finalized wrapper throws — aborting the handler, so the subsequent
 * renderTree never runs (tab/stack title bars vanish).
 *
 * Fix: drop dead windows before the filters.
 */
describe("Bug forge-e5mh: updateDecorationLayout skips finalized windows", () => {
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

  it("does not throw and still lays out decorations when a wrapper is finalized", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);

    // A tabbed container with two live tiled windows (so decorations should show).
    const con = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    createWindowNode(ctx.tree, con, { windowOverrides: { id: "tab-a" } });
    createWindowNode(ctx.tree, con, { windowOverrides: { id: "tab-b" } });
    ctx.tree.processNode(ctx.tree);
    const strip = stripOf(ctx.tree, con);
    strip.hide();

    // A window that closed mid-relayout: its wrapper is finalized.
    const dead = createMockWindow({ id: 9501, workspace: ctx.workspaces[0] });
    const deadNode = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, dead);
    deadNode.mode = WINDOW_MODES.TILE;
    finalizeWindow(dead);

    expect(() => ctx.windowManager.updateDecorationLayout()).not.toThrow();
    expect(strip.visible).toBe(true);
  });

  it.each(["in a group", "in a split inside a group"])(
    "does not throw when the finalized window is %s",
    (where) => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      const con = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
      const split = createContainerNode(con, LAYOUT_TYPES.HSPLIT);
      const parent = where === "in a group" ? con : split;
      const { metaWindow: dead } = createWindowNode(ctx.tree, parent);
      createWindowNode(ctx.tree, split);
      createWindowNode(ctx.tree, con);
      ctx.windowManager.renderTree("build the title bars");
      finalizeWindow(dead);

      expect(() => ctx.windowManager.updateDecorationLayout()).not.toThrow();
    }
  );
});
