import { describe, it, expect, afterEach } from "vitest";
import { Node, NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createTreeFixture,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  stripOf,
} from "../mocks/helpers/index.js";
import { Bin } from "../mocks/gnome/St.js";

/**
 * Bug forge-tlhk: every CON created a decoration St.BoxLayout in
 * global.window_group, and the ones of split CONs that a flatten or
 * toggleWorkspaceMonocle dropped from the tree stayed there until reload/disable.
 * Only a stacked or tabbed CON has a strip, and a CON that leaves the tree or
 * turns into a split loses it.
 */
describe("Bug forge-tlhk: split containers leave no strip in window_group", () => {
  let ctx;

  afterEach(() => ctx.cleanup());

  const decorations = () =>
    global.window_group.get_children().filter((a) => a.style_class === "window-tabbed-bg");

  function tileWin(id) {
    const node = new Node(
      NODE_TYPES.WINDOW,
      createMockWindow({ id, workspace: ctx.workspaces[0] })
    );
    node.settings = ctx.tree.settings;
    node.mode = WINDOW_MODES.TILE;
    return node;
  }

  function con(layout) {
    const node = new Node(NODE_TYPES.CON, new Bin());
    node.settings = ctx.tree.settings;
    node.layout = layout;
    return node;
  }

  it("a close's flatten of a split leaves none", () => {
    ctx = createTreeFixture({ fullExtWm: true });
    const { monitor } = getWorkspaceAndMonitor(ctx);

    // [A:HSPLIT[W1, B:VSPLIT[W2, W3]]], close W1 → B is flattened into A.
    const a = con(LAYOUT_TYPES.HSPLIT);
    monitor.appendChild(a);
    const w1 = tileWin(7101);
    a.appendChild(w1);
    const b = con(LAYOUT_TYPES.VSPLIT);
    a.appendChild(b);
    b.appendChild(tileWin(7102));
    b.appendChild(tileWin(7103));
    ctx.tree.processNode(ctx.tree);
    expect(decorations()).toEqual([]);

    ctx.tree.removeNode(w1);

    expect(a.childNodes.every((c) => c.isWindow())).toBe(true);
    ctx.tree.processNode(ctx.tree);
    expect(decorations()).toEqual([]);
  });

  it("toggleWorkspaceMonocle's prune of a group leaves only the monocle's", () => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    monitor.rect = { x: 0, y: 0, width: 1200, height: 800 };

    const target = con(LAYOUT_TYPES.VSPLIT);
    monitor.appendChild(target);
    target.appendChild(tileWin(7201));
    const pruned = con(LAYOUT_TYPES.TABBED);
    monitor.appendChild(pruned);
    pruned.appendChild(tileWin(7202));
    ctx.tree.processNode(ctx.tree);
    const prunedStrip = stripOf(ctx.tree, pruned);
    expect(decorations()).toEqual([prunedStrip]);

    ctx.windowManager.toggleWorkspaceMonocle();

    expect(monitor.getNodeByType(NODE_TYPES.CON)).toEqual([target]);
    expect(decorations()).toEqual([stripOf(ctx.tree, target)]);
    expect(decorations()).not.toContain(prunedStrip);
  });
});
