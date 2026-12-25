import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LAYOUT_TYPES, NODE_TYPES, Node } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
} from "../mocks/helpers/index.js";
import { Bin } from "../mocks/gnome/St.js";
import { createModelMutter } from "../mocks/helpers/modelMutter.js";

/**
 * forge-305e: every render raised the window a tabbed or stacked group shows
 * while a hidden member was above it, also where a raise cannot help: Mutter
 * keeps a dialog above its parent and an Always on Top window above the others.
 *
 * With a hidden member whose parent is outside the group the raise could help,
 * but the parent was raised again after the shown window and took its dialog,
 * the hidden member, back over it, on every render.
 */
describe.each([LAYOUT_TYPES.TABBED, LAYOUT_TYPES.STACKED])("forge-305e in a %s group", (layout) => {
  let ctx, mutter, monitor, group, raised;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    mutter = createModelMutter({ ctx, wm: ctx.windowManager, commitOrder: () => 0.5 });
    ({ monitor } = getWorkspaceAndMonitor(ctx));
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    group = new Node(NODE_TYPES.CON, new Bin());
    group.layout = layout;
    monitor.appendChild(group);
    raised = [];
  });

  afterEach(() => ctx.cleanup());

  /** A window on top of the others */
  function add(parent, id, { dialogOf = null, mode = "TILE" } = {}) {
    const { nodeWindow, metaWindow } = createWindowNode(ctx.tree, parent, {
      windowOverrides: { id, workspace: ctx.workspaces[0], transient_for: dialogOf?.nodeValue },
      mode,
    });
    ctx.workspaces[0]._windows.push(metaWindow);
    mutter.manage(metaWindow);
    const raise = metaWindow.raise;
    metaWindow.raise = () => (raised.push(id), raise());
    return nodeWindow;
  }

  const order = () =>
    ctx.display.sort_windows_by_stacking(ctx.workspaces[0]._windows).map((w) => w.get_id());

  /** The stacking order after a render; a second render must raise nothing */
  function renderedOrder() {
    ctx.tree.render("test");
    const settled = order();
    raised.length = 0;
    ctx.tree.render("test");
    expect(raised).toEqual([]);
    return settled;
  }

  it("raises nothing under a dialog of the shown window", () => {
    const shown = add(group, "shown");
    add(group, "dialog", { dialogOf: shown });
    add(monitor, "float", { mode: "FLOAT" });
    ctx.tree.rememberShownWindow(shown);

    expect(renderedOrder()).toEqual(["shown", "dialog", "float"]);
  });

  it("raises nothing under a member that is Always on Top", () => {
    const shown = add(group, "shown");
    add(group, "above").nodeValue.make_above();
    add(monitor, "float", { mode: "FLOAT" });
    ctx.tree.rememberShownWindow(shown);

    expect(renderedOrder()).toEqual(["shown", "float", "above"]);
  });

  it("still raises the shown window over another hidden member", () => {
    const shown = add(group, "shown");
    add(group, "dialog", { dialogOf: shown });
    add(group, "hidden");
    ctx.tree.rememberShownWindow(shown);

    expect(renderedOrder()).toEqual(["hidden", "shown", "dialog"]);
  });

  it("puts the shown window over a dialog whose parent is outside the group", () => {
    const shown = add(group, "shown");
    const parent = add(monitor, "parent");
    add(group, "dialog", { dialogOf: parent });
    add(monitor, "float", { mode: "FLOAT" });
    ctx.tree.rememberShownWindow(shown);

    expect(renderedOrder()).toEqual(["parent", "dialog", "shown", "float"]);
  });

  it("raises the shown window over a new one Mutter has given no layer yet", () => {
    const shown = add(group, "shown");
    const added = add(group, "new").nodeValue;
    ctx.tree.rememberShownWindow(shown);
    // META_LAYER_LAST until Mutter next sorts the stack
    let layer = 8;
    added.get_layer = () => layer;
    const sort = ctx.display.sort_windows_by_stacking.getMockImplementation();
    ctx.display.sort_windows_by_stacking.mockImplementation((windows) => {
      layer = 2;
      return sort(windows);
    });

    expect(renderedOrder()).toEqual(["new", "shown"]);
  });
});
