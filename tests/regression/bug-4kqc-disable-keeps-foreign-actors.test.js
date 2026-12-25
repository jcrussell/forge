import { describe, it, expect, afterEach } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createContainerNode,
  createTreeFixture,
  createWindowNode,
  getWorkspaceAndMonitor,
  stripOf,
} from "../mocks/helpers/index.js";
import { Bin } from "../mocks/gnome/St.js";

/**
 * forge-4kqc: disable and a tree reload destroyed every child of
 * global.window_group that had a `type` property, another extension's actors
 * included. Forge destroys the title bars it built and those only.
 */
describe("disabling decorations", () => {
  let ctx;

  afterEach(() => ctx.cleanup());

  it.each(["destroy", "reload"])(
    "%s destroys Forge's decorations and leaves another actor with a type",
    (teardown) => {
      ctx = createTreeFixture({ fullExtWm: true });
      const { monitor } = getWorkspaceAndMonitor(ctx);
      const con = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
      createWindowNode(ctx.tree, con);
      ctx.tree.processNode(ctx.tree);
      const forgeDeco = stripOf(ctx.tree, con);
      expect(global.window_group.contains(forgeDeco)).toBe(true);
      const foreign = new Bin();
      foreign.type = "other-extension";
      global.window_group.add_child(foreign);

      ctx.tree[teardown]();

      expect(global.window_group.contains(forgeDeco)).toBe(false);
      expect(global.window_group.contains(foreign)).toBe(true);
    }
  );
});
