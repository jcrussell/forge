import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createTreeFixture,
  createContainerNode,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { MotionDirection } from "../mocks/gnome/Meta.js";

/**
 * forge-u7iq: Tabbed [A, CON[B, F(float)]]. Closing B left the inner container
 * holding only the float, and auto-exit-tabbed looked at that container, never
 * at the tabbed group, which stayed tabbed with one visible tab (A). A
 * container holding only floats is not a tab, so the group above it has one
 * tab left and returns to a split, whether B closes or moves out.
 */
describe("forge-u7iq: a container left holding only a float is not a tab", () => {
  let ctx;
  let group;
  let b;

  beforeEach(() => {
    ctx = createTreeFixture({ fullExtWm: true });
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    const add = (parent, id, mode = WINDOW_MODES.TILE) => {
      const node = ctx.tree.createNode(
        parent.nodeValue,
        NODE_TYPES.WINDOW,
        createMockWindow({ id })
      );
      node.mode = mode;
      return node;
    };
    add(group, "a");
    const inner = createContainerNode(group, LAYOUT_TYPES.VSPLIT);
    b = add(inner, "b");
    add(inner, "f", WINDOW_MODES.FLOAT);
  });

  afterEach(() => ctx.cleanup());

  it("returns the group to a split when B closes", () => {
    ctx.tree.removeNode(b);

    expect(group.layout).toBe(LAYOUT_TYPES.HSPLIT);
  });

  it("returns the group to a split when B moves out", () => {
    vi.spyOn(ctx.tree, "next").mockReturnValueOnce(-1);
    ctx.tree.move(b, MotionDirection.LEFT);

    expect(group.layout).toBe(LAYOUT_TYPES.HSPLIT);
  });
});
