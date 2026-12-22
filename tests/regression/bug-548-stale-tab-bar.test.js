import { describe, it, expect, beforeEach } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createTreeFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  createContainerNode,
  stripOf,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-ext/forge#548: a tabbed CON that auto-exit-tabbed (or the tabbed
 * toggle) switched back to a split kept its tab bar, which stayed on screen when
 * the last window of the CON closed.
 */
describe("Bug #548: tab bar of a container that is no longer tabbed", () => {
  let ctx;

  beforeEach(() => {
    ctx = createTreeFixture({
      fullExtWm: true,
      settings: { "tiling-mode-enabled": true, "showtab-decoration-enabled": true },
    });
    ctx.extWm.currentMonWsNode = ctx.tree.nodeWorkpaces[0].getNodeByType(NODE_TYPES.MONITOR)[0];
  });

  it("destroys the decoration when the emptied CON leaves the tree", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    createWindowNode(ctx.tree, monitor); // keeps the monitor from being emptied
    const con = createContainerNode(monitor, LAYOUT_TYPES.TABBED, {
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    });
    const w1 = createWindowNode(ctx.tree, con).nodeWindow;
    ctx.tree.processNode(ctx.tree);
    const strip = stripOf(ctx.tree, con);
    expect(global.window_group.contains(strip)).toBe(true);

    con.layout = LAYOUT_TYPES.HSPLIT; // what auto-exit-tabbed does with one tab left
    ctx.tree.removeNode(w1);
    ctx.tree.processNode(ctx.tree);

    expect(stripOf(ctx.tree, con)).toBeNull();
    expect(global.window_group.contains(strip)).toBe(false);
  });

  it("destroys the decoration when the CON becomes a split", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const con = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    createWindowNode(ctx.tree, con);
    ctx.tree.processNode(ctx.tree);
    const strip = stripOf(ctx.tree, con);

    con.layout = LAYOUT_TYPES.HSPLIT;
    ctx.tree.processNode(ctx.tree);

    expect(global.window_group.contains(strip)).toBe(false);
  });
});
