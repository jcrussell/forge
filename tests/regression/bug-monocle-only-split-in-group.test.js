import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LAYOUT_TYPES, NODE_TYPES } from "../../lib/extension/tree.js";
import {
  createContainerNode,
  createWindowManagerFixture,
  createWindowNode,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Entering monocle moves every tile into the monitor's first container. When that
 * is a group whose tiles all sit in splits inside it, taking the last one out
 * empties the group, which removes it: the window then went into a container that
 * was in no tree, and Forge no longer tiled it.
 */
describe("monocle on a group that holds only splits", () => {
  let ctx;
  let monitor;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    ({ monitor } = getWorkspaceAndMonitor(ctx));
  });

  afterEach(() => ctx.cleanup());

  it.each([
    ["STACKED", 1],
    ["TABBED", 1],
    ["STACKED", 2],
  ])("%s over a split of %i keeps every window in the tree", (layout, count) => {
    const group = createContainerNode(monitor, LAYOUT_TYPES[layout]);
    const inner = createContainerNode(group, LAYOUT_TYPES.HSPLIT);
    const windows = Array.from({ length: count }, () => createWindowNode(ctx.tree, inner));

    ctx.windowManager.toggleWorkspaceMonocle();

    const [container, ...others] = monitor.getNodeByType(NODE_TYPES.CON);
    expect(others).toEqual([]);
    expect(container.layout).toBe(LAYOUT_TYPES.TABBED);
    expect(container.childNodes).toEqual(windows.map(({ nodeWindow }) => nodeWindow));
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });
});
