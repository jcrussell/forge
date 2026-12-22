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
 * forge-mfno: a split or tabbed group whose windows are all minimized shows
 * nothing, but Focus and Swap stopped at it. Move goes into it (forge-431n).
 */
describe("forge-mfno: Focus and Swap step past a container without a shown tile", () => {
  let ctx, monitors;

  afterEach(() => ctx.cleanup());

  const setup = (monitorCount = 1) => {
    ctx = createWindowManagerFixture({ globals: { display: { monitorCount } } });
    ctx.windowManager.renderTree = vi.fn();
    monitors = getMonitors(ctx);
    monitors.forEach((m) => (m.layout = LAYOUT_TYPES.HSPLIT));
  };
  const window = (parent, id, minimized = false) =>
    createWindowNode(ctx.tree, parent, {
      windowOverrides: { id, minimized, workspace: ctx.workspaces[0] },
    }).nodeWindow;
  const hidden = (parent, layout) => {
    const container = createContainerNode(parent, layout);
    window(container, `${layout}-1`, true);
    window(container, `${layout}-2`, true);
    return container;
  };

  describe.each([LAYOUT_TYPES.VSPLIT, LAYOUT_TYPES.TABBED])("%s", (layout) => {
    it("Focus reaches the tile beyond it", () => {
      setup();
      const a = window(monitors[0], "a");
      hidden(monitors[0], layout);
      const b = window(monitors[0], "b");

      expect(ctx.tree.focus(a, MotionDirection.RIGHT)).toBe(b);
      expect(ctx.tree.focus(b, MotionDirection.LEFT)).toBe(a);
    });

    it("Swap trades places with the tile beyond it", () => {
      setup();
      const a = window(monitors[0], "a");
      const container = hidden(monitors[0], layout);
      const b = window(monitors[0], "b");

      ctx.tree.swap(a, MotionDirection.RIGHT);

      expect(monitors[0].childNodes).toEqual([b, container, a]);
    });
  });

  it("Focus passes a monitor that holds only such a container", () => {
    setup(3);
    const a = window(monitors[0], "a");
    hidden(monitors[1], LAYOUT_TYPES.VSPLIT);
    const b = window(monitors[2], "b");

    expect(ctx.tree.focus(a, MotionDirection.RIGHT)).toBe(b);
  });
});
