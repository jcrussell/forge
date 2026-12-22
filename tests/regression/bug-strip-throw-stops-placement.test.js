import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createContainerNode,
  createWindowManagerFixture,
  createWindowNode,
  getWorkspaceAndMonitor,
  setBorders,
  stripOf,
} from "../mocks/helpers/index.js";
import { takeLoggedErrors } from "../mocks/helpers/logError.js";

/**
 * A throw while a group's title bars are drawn left the render before any
 * window was placed: only the strip's own size, position and tab were guarded,
 * not a container's tab, the themed border width or a title.
 */
describe("a throw in one group's title bars", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "showtab-decoration-enabled": true, "stacked-tab-bar-height": 35 },
    });
  });

  afterEach(() => ctx.cleanup());

  it("leaves every window placed and the next group's title bars drawn", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    const groups = [1, 2].map(() => createContainerNode(monitor, LAYOUT_TYPES.TABBED));
    const [first, second] = groups.map((group) => [
      createWindowNode(ctx.tree, group),
      createWindowNode(ctx.tree, group),
    ]);
    setBorders(ctx.windowManager, first[1].metaWindow, {
      get_theme_node: () => {
        throw new Error("disposed border");
      },
    });
    const move = vi.spyOn(ctx.windowManager, "move");

    expect(() => ctx.tree.render()).not.toThrow();

    const placed = move.mock.calls.map(([metaWindow]) => metaWindow);
    expect(placed).toEqual([...first, ...second].map(({ metaWindow }) => metaWindow));
    expect(stripOf(ctx.tree, groups[1]).get_children()).toHaveLength(2);
    expect(takeLoggedErrors().map(({ error }) => error.message)).toEqual(["disposed border"]);
  });
});
