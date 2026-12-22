import { describe, it, expect, beforeEach } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createTreeFixture,
  getMonitors,
  createWindowNode,
  createContainerNode,
  stripOf,
  tabOf,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-6asv: reparenting an intact stacked/tabbed CON destroyed its direct
 * children's tab actors while the children still referred to them, so the next
 * render threw on a deallocated St.BoxLayout. The strip of the CON owns the tabs,
 * and the CON takes it along.
 */
describe("Bug forge-6asv: reparenting a tabbed CON does not leave its children with a destroyed tab", () => {
  let ctx;

  beforeEach(() => {
    ctx = createTreeFixture({
      fullExtWm: true,
      settings: { "tiling-mode-enabled": true, "showtab-decoration-enabled": true },
    });
    ctx.extWm.currentMonWsNode = ctx.tree.nodeWorkpaces[0].getNodeByType(NODE_TYPES.MONITOR)[0];
  });

  it.each([LAYOUT_TYPES.TABBED, LAYOUT_TYPES.STACKED])(
    "keeps every tab of a moved %s CON alive, a nested split's too",
    (layout) => {
      const srcMon = getMonitors(ctx)[0];
      srcMon.layout = LAYOUT_TYPES.HSPLIT;
      const destNode = createContainerNode(srcMon, LAYOUT_TYPES.HSPLIT);
      const group = createContainerNode(srcMon, layout);
      const w1 = createWindowNode(ctx.tree, group).nodeWindow;
      const innerCon = createContainerNode(group, LAYOUT_TYPES.HSPLIT);
      createWindowNode(ctx.tree, innerCon);
      ctx.tree.processNode(ctx.tree);

      ctx.tree.rehome([group], destNode);

      expect(destNode.childNodes).toContain(group);
      expect(group.childNodes).toEqual([w1, innerCon]);
      // Before the next render, which a drag can freeze, and after it
      const shown = () => stripOf(ctx.tree, group).get_children();
      expect(shown()).toEqual([tabOf(ctx.tree, w1), tabOf(ctx.tree, innerCon)]);
      expect(() => ctx.tree.processNode(ctx.tree)).not.toThrow();
      expect(shown()).toEqual([tabOf(ctx.tree, w1), tabOf(ctx.tree, innerCon)]);
      expect(shown().map((tab) => tab.get_child_at_index(1).label)).toHaveLength(2);
    }
  );
});
