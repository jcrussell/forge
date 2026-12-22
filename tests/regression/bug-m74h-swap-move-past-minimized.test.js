import { describe, it, expect, afterEach, vi } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  createWindowNode,
  getMonitors,
} from "../mocks/helpers/index.js";
import { createContainerNode } from "../mocks/helpers/treeHelpers.js";
import { MotionDirection } from "../mocks/gnome/Meta.js";

/**
 * forge-m74h: Swap and Move took a minimized window for the neighbour, which
 * swapPairs refuses, so they did nothing next to one. Focus stepped over it.
 */
describe("forge-m74h: Swap and Move step past a minimized window", () => {
  let ctx, left, right;

  afterEach(() => ctx.cleanup());

  const setup = (monitorCount = 1) => {
    ctx = createWindowManagerFixture({ globals: { display: { monitorCount } } });
    ctx.windowManager.renderTree = vi.fn();
    [left, right] = getMonitors(ctx);
    [left, right].forEach((m) => m && (m.layout = LAYOUT_TYPES.HSPLIT));
  };
  const window = (parent, id, percent = 0, minimized = false) => {
    const { nodeWindow } = createWindowNode(ctx.tree, parent, {
      windowOverrides: { id, minimized, workspace: ctx.workspaces[0] },
    });
    nodeWindow.percent = percent;
    return nodeWindow;
  };

  it.each(["swap", "move"])("%s trades places with the tile beyond it", (command) => {
    setup();
    const a = window(left, "a", 0.7);
    const x = window(left, "x", 0, true);
    const b = window(left, "b", 0.3);

    ctx.tree[command](a, MotionDirection.RIGHT);
    expect(left.childNodes).toEqual([b, x, a]);
    expect([a.percent, b.percent]).toEqual([0.3, 0.7]);

    ctx.tree[command](a, MotionDirection.LEFT);
    expect(left.childNodes).toEqual([a, x, b]);
    expect([a.percent, b.percent]).toEqual([0.7, 0.3]);
  });

  it("Move crosses to the next monitor past one at the edge", () => {
    setup(2);
    const a = window(left, "a", 0.5);
    window(left, "x", 0, true);

    expect(ctx.tree.move(a, MotionDirection.RIGHT)).toBe(true);

    expect(right.childNodes).toEqual([a]);
  });

  it("Move takes a window out of its container past one at the end", () => {
    setup();
    const split = createContainerNode(left, LAYOUT_TYPES.HSPLIT);
    window(split, "b", 0.5);
    const a = window(split, "a", 0.5);
    window(split, "x", 0, true);
    const c = window(left, "c", 0.5);

    ctx.tree.move(a, MotionDirection.RIGHT);

    expect(left.childNodes).toEqual([split, a, c]);
  });

  it("Move at the edge of the last monitor changes no share", () => {
    setup();
    const b = window(left, "b", 0.7);
    const a = window(left, "a", 0.3);
    const x = window(left, "x", 0, true);

    ctx.tree.move(a, MotionDirection.RIGHT);

    expect(left.childNodes).toEqual([b, a, x]);
    expect([b.percent, a.percent]).toEqual([0.7, 0.3]);
  });
});
