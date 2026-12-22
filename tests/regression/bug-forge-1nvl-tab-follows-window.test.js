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
 * A window moved out of a stacked/tabbed container left its tab on that
 * container's strip. When the emptied container was pruned before the next
 * render (monocle gathers every window into one group), the tab was destroyed
 * with it and the window had no tab in the group it joined, for good.
 */
describe("a window that changes group has a tab in the one it joins", () => {
  let ctx;
  let target;
  let source;

  beforeEach(() => {
    ctx = createTreeFixture({
      fullExtWm: true,
      settings: { "tiling-mode-enabled": true, "showtab-decoration-enabled": true },
    });
    const monitor = getMonitors(ctx)[0];
    ctx.extWm.currentMonWsNode = ctx.tree.nodeWorkpaces[0].getNodeByType(NODE_TYPES.MONITOR)[0];
    target = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    source = createContainerNode(monitor, LAYOUT_TYPES.STACKED);
  });

  const expectTabs = (group) => {
    const tabs = group.childNodes.map((node) => tabOf(ctx.tree, node));
    expect(tabs).not.toContain(null);
    expect(stripOf(ctx.tree, group).get_children()).toEqual(tabs);
  };

  it("after a move, when the group it left is removed before the render", () => {
    createWindowNode(ctx.tree, target);
    const moved = createWindowNode(ctx.tree, source).nodeWindow;
    ctx.tree.processNode(ctx.tree);

    ctx.tree.detach(moved);
    expect(source.parentNode).toBeNull();
    ctx.tree.attach(moved, target);
    ctx.tree.processNode(ctx.tree);

    expect(target.childNodes).toContain(moved);
    expectTabs(target);
  });

  it("after a swap, when the group it left is removed before the render", () => {
    const stays = createWindowNode(ctx.tree, target).nodeWindow;
    const swapped = createWindowNode(ctx.tree, source).nodeWindow;
    ctx.tree.processNode(ctx.tree);

    ctx.tree.swapPairs(swapped, stays, false);
    ctx.tree.removeNode(stays);
    expect(source.parentNode).toBeNull();
    createWindowNode(ctx.tree, target);
    ctx.tree.processNode(ctx.tree);

    expect(target.childNodes).toContain(swapped);
    expectTabs(target);
  });
});
