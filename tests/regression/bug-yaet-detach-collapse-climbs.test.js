import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  createContainerNode,
} from "../mocks/helpers/index.js";

/**
 * Tree.detach flattens the container a node left when it then holds only a
 * container, and stopped there: the container above, left holding only the one
 * just flattened, stayed a container in a container until the next render's
 * cleanTree (forge-yaet). The flatten now carries on up the tree.
 */
describe("forge-yaet: detach flattens up the tree", () => {
  let ctx, tree, monitor;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    tree = ctx.tree;
    monitor = getWorkspaceAndMonitor(ctx).monitor;
    monitor.layout = LAYOUT_TYPES.HSPLIT;
  });

  afterEach(() => ctx.cleanup());

  let created = 0;
  const windowIn = (parent) =>
    createWindowNode(tree, parent, {
      windowOverrides: { id: `w${++created}`, workspace: ctx.workspaces[0] },
    }).nodeWindow;

  it("a close flattens the container above the one it flattens", () => {
    // TABBED{ VSPLIT{ TABBED{a, b}, HSPLIT{c} } }, d
    const outer = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    const split = createContainerNode(outer, LAYOUT_TYPES.VSPLIT);
    const inner = createContainerNode(split, LAYOUT_TYPES.TABBED);
    const a = windowIn(inner);
    const b = windowIn(inner);
    const c = windowIn(createContainerNode(split, LAYOUT_TYPES.HSPLIT));
    const d = windowIn(monitor);

    tree.removeNode(c);

    expect(tree.verifyIntegrity().map((v) => v.rule)).toEqual([]);
    // One tabbed group beside d, not a group in a group
    expect(monitor.childNodes).toEqual([outer, d]);
    expect(outer.layout).toBe(LAYOUT_TYPES.TABBED);
    expect(outer.childNodes).toEqual([a, b]);
  });
});
