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
import { takeLoggedErrors } from "../mocks/helpers/logError.js";

/**
 * Bug forge-s7qo: a single St/Clutter throw while a tab bar was updated cost the
 * bar for the rest of the session: it was dropped to be rebuilt by the next
 * render, and nothing rebuilt it.
 */
describe("Bug forge-s7qo: a render recreates a dropped decoration", () => {
  let ctx;

  beforeEach(() => {
    ctx = createTreeFixture({
      fullExtWm: true,
      settings: { "tiling-mode-enabled": true, "showtab-decoration-enabled": true },
    });
    ctx.extWm.currentMonWsNode = ctx.tree.nodeWorkpaces[0].getNodeByType(NODE_TYPES.MONITOR)[0];
  });

  it("drops the decoration on a throw, then rebuilds it on the next render", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const tabbedCon = createContainerNode(monitor, LAYOUT_TYPES.TABBED, {
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    });
    const windows = [0, 1].map(() => createWindowNode(ctx.tree, tabbedCon).nodeWindow);
    ctx.tree.processNode(ctx.tree);

    // Force a throw inside the tab loop: a new tab makes add_child throw.
    const strip = stripOf(ctx.tree, tabbedCon);
    strip.add_child = () => {
      throw new Error("simulated St failure");
    };
    windows.push(createWindowNode(ctx.tree, tabbedCon).nodeWindow);
    expect(() => ctx.tree.processNode(ctx.tree)).not.toThrow();
    expect(takeLoggedErrors().map(({ error }) => error.message)).toEqual(["simulated St failure"]);
    expect(stripOf(ctx.tree, tabbedCon)).toBeNull();

    // The next render rebuilds it with every tab
    ctx.tree.processNode(ctx.tree);
    const rebuilt = stripOf(ctx.tree, tabbedCon);
    expect(global.window_group.contains(rebuilt)).toBe(true);
    expect(rebuilt.get_children()).toEqual(windows.map((w) => tabOf(ctx.tree, w)));
  });
});
