import { describe, it, expect, afterEach } from "vitest";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import * as Utils from "../../lib/extension/utils.js";
import { createTreeFixture, getWorkspaceAndMonitor } from "../mocks/helpers/index.js";
import { Bin } from "../mocks/gnome/St.js";

/**
 * forge-4kqc: disable and a tree reload destroyed every child of
 * global.window_group that had a `type` property (Utils._disableDecorations),
 * another extension's actors included. Forge tags its container decorations
 * "forge-deco" and destroys those only.
 */
describe("disabling decorations", () => {
  let ctx;

  afterEach(() => ctx.cleanup());

  it("destroys Forge's decorations and leaves another actor with a type", () => {
    ctx = createTreeFixture({ fullExtWm: true });
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const con = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new Bin());
    const forgeDeco = con.decoration;
    expect(global.window_group.contains(forgeDeco)).toBe(true);
    const foreign = new Bin();
    foreign.type = "other-extension";
    global.window_group.add_child(foreign);

    Utils._disableDecorations();

    expect(global.window_group.contains(forgeDeco)).toBe(false);
    expect(global.window_group.contains(foreign)).toBe(true);
  });
});
