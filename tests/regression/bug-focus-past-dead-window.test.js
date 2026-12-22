import { describe, it, expect, afterEach } from "vitest";
import {
  createTreeFixture,
  createWindowNode,
  finalizeWindow,
  getMonitors,
} from "../mocks/helpers/index.js";
import { MotionDirection } from "../mocks/gnome/Meta.js";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";

/**
 * A window that closed can stay in the tree until the next render prunes it.
 * Directional focus stepped past a minimized neighbour but stopped at a dead
 * one, while a resize (nextVisible) stepped past both.
 */
describe("directional focus steps past a dead window", () => {
  let ctx;

  afterEach(() => ctx.cleanup());

  const setup = (monitorCount) => {
    ctx = createTreeFixture({ fullExtWm: true, globals: { display: { monitorCount } } });
    const monitors = getMonitors(ctx);
    monitors.forEach((m) => (m.layout = LAYOUT_TYPES.HSPLIT));
    return monitors;
  };
  const window = (monitor, id) =>
    createWindowNode(ctx.tree, monitor, { windowOverrides: { id, workspace: ctx.workspaces[0] } })
      .nodeWindow;

  it("between two tiles", () => {
    const [monitor] = setup(1);
    const a = window(monitor, "a");
    const dead = window(monitor, "dead");
    const b = window(monitor, "b");
    finalizeWindow(dead.nodeValue);

    expect(ctx.tree.focus(a, MotionDirection.RIGHT)).toBe(b);
    expect(ctx.tree.focus(b, MotionDirection.LEFT)).toBe(a);
  });

  it("alone on the monitor in between", () => {
    const [left, middle, right] = setup(3);
    const a = window(left, "a");
    const dead = window(middle, "dead");
    const b = window(right, "b");
    finalizeWindow(dead.nodeValue);

    expect(ctx.tree.focus(a, MotionDirection.RIGHT)).toBe(b);
  });
});
