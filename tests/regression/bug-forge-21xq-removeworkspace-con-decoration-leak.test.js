import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { createTreeFixture, createMockWindow, stripOf } from "../mocks/helpers/index.js";
import { Bin } from "../mocks/gnome/St.js";

/**
 * Bug forge-21xq: a STACKED/TABBED CON on a removed workspace left its strip in
 * global.window_group, where nothing in the tree reached it: it stayed for the
 * rest of the session, and stayed DRAWN if the last render had shown it.
 *
 * Reachable whenever _containerFullyMigrates returns false (the forge-c2yp
 * finalized-wrapper race, or a transient get_monitor() === -1), so the live
 * windows are re-homed individually and the CON goes with its workspace.
 */
describe("Bug forge-21xq: removeWorkspace tears down descendant CON decorations", () => {
  let ctx;

  beforeEach(() => {
    ctx = createTreeFixture({
      globals: { workspaceManager: { workspaceCount: 2 }, monitorCount: 1 },
      settings: { "tiling-mode-enabled": true },
    });
  });

  afterEach(() => ctx.cleanup());

  /** Build a TABBED container with a live strip on workspace `index`. */
  function tabbedCon(index) {
    const monitor = ctx.tree
      .workspaceNode(ctx.workspaces[index])
      .getNodeByType(NODE_TYPES.MONITOR)[0];
    const con = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new Bin());
    con.layout = LAYOUT_TYPES.TABBED;
    const window = ctx.tree.createNode(
      con.nodeValue,
      NODE_TYPES.WINDOW,
      createMockWindow({ id: 1 })
    );
    window.mode = WINDOW_MODES.TILE;
    ctx.tree.processNode(ctx.tree);
    return con;
  }

  it("removes the CON's decoration from window_group", () => {
    const wg = global.window_group;
    const con = tabbedCon(1);
    const decoration = stripOf(ctx.tree, con);

    expect(decoration).toBeTruthy();
    expect(wg.contains(decoration)).toBe(true);

    ctx.tree.removeWorkspace(ctx.tree.workspaceNode(ctx.workspaces[1]));

    ctx.tree.titleBars.reconcile(ctx.tree);

    expect(wg.contains(decoration)).toBe(false);
    expect(stripOf(ctx.tree, con)).toBeNull();
  });

  it("leaves a CON decoration on an unrelated workspace intact", () => {
    const wg = global.window_group;
    const con = tabbedCon(0);
    const decoration = stripOf(ctx.tree, con);

    ctx.tree.removeWorkspace(ctx.tree.workspaceNode(ctx.workspaces[1]));

    ctx.tree.titleBars.reconcile(ctx.tree);

    expect(wg.contains(decoration)).toBe(true);
    expect(stripOf(ctx.tree, con)).toBe(decoration);
  });

  it("still removes the workspace and its scaffold bins", () => {
    const wg = global.window_group;
    const ws1 = ctx.tree.workspaceNode(ctx.workspaces[1]);
    const bins = [ws1.actorBin, ...ws1.getNodeByType(NODE_TYPES.MONITOR).map((m) => m.actorBin)];
    tabbedCon(1);

    ctx.tree.removeWorkspace(ctx.tree.workspaceNode(ctx.workspaces[1]));

    expect(ctx.tree.workspaceNode(ctx.workspaces[1])).toBeFalsy();
    bins.forEach((bin) => expect(wg.contains(bin)).toBe(false));
  });

  it("does not throw when a CON has no decoration", () => {
    const monitor = ctx.tree.workspaceNode(ctx.workspaces[1]).getNodeByType(NODE_TYPES.MONITOR)[0];
    ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new Bin());

    expect(() => ctx.tree.removeWorkspace(ctx.tree.workspaceNode(ctx.workspaces[1]))).not.toThrow();
  });
});
