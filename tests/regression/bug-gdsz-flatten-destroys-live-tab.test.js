import { describe, it, expect, beforeEach } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createTreeFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  createContainerNode,
  stripOf,
  tabOf,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-gdsz: a flatten of [outerCON[ groupCON[W1,W2] ]] destroyed the tab
 * actors of the windows that survive it, which still referred to them, so every
 * later render threw on the deallocated St.BoxLayout and tiling stopped updating.
 * The windows get tabs on the strip of the container that took the group's place.
 */
describe("Bug forge-gdsz: flatten does not leave live windows with a destroyed tab", () => {
  let ctx;

  beforeEach(() => {
    ctx = createTreeFixture({
      fullExtWm: true,
      settings: { "tiling-mode-enabled": true, "showtab-decoration-enabled": true },
    });
    ctx.extWm.currentMonWsNode = ctx.tree.nodeWorkpaces[0].getNodeByType(NODE_TYPES.MONITOR)[0];
  });

  it.each([LAYOUT_TYPES.TABBED, LAYOUT_TYPES.STACKED])(
    "shows the surviving windows' tabs after flattening a nested %s con",
    (layout) => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      monitor.layout = LAYOUT_TYPES.HSPLIT;
      const outerCon = createContainerNode(monitor, LAYOUT_TYPES.HSPLIT);
      const group = createContainerNode(outerCon, layout);
      const windows = [0, 1].map(() => createWindowNode(ctx.tree, group).nodeWindow);
      ctx.tree.processNode(ctx.tree);
      const oldStrip = stripOf(ctx.tree, group);
      expect(oldStrip.get_children()).toHaveLength(2);

      ctx.tree.flattenChains(outerCon);
      expect(outerCon.childNodes).toEqual(windows);
      ctx.tree.processNode(ctx.tree);

      expect(global.window_group.contains(oldStrip)).toBe(false);
      const tabs = windows.map((w) => tabOf(ctx.tree, w));
      expect(stripOf(ctx.tree, outerCon).get_children()).toEqual(tabs);
      expect(tabs.map((tab) => tab.get_children().length)).toEqual([3, 3]);
      expect(() => ctx.tree.processNode(ctx.tree)).not.toThrow();
    }
  );
});
