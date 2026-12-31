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
 * forge-jhde: a tab that is not shown and goes fullscreen by itself was covered
 * by the shown tab: the render raised that over it as over any hidden member.
 * i3 keeps a fullscreen window over every tile. Focusing another tab still
 * raises that tab over the fullscreen one (forge-gs9w).
 */
describe.each([LAYOUT_TYPES.TABBED, LAYOUT_TYPES.STACKED])("forge-jhde in a %s group", (layout) => {
  let ctx, mutter, group;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    mutter = createModelMutter({ ctx, wm: ctx.windowManager, commitOrder: () => 0.5 });
    group = container(getWorkspaceAndMonitor(ctx).monitor, layout);
  });

  afterEach(() => ctx.cleanup());

  function container(parent, layout) {
    const con = new Node(NODE_TYPES.CON, new Bin());
    con.layout = layout;
    parent.appendChild(con);
    return con;
  }

  /** A window on top of the others */
  function add(parent, id) {
    const { nodeWindow, metaWindow } = createWindowNode(ctx.tree, parent, {
      windowOverrides: { id, workspace: ctx.workspaces[0] },
    });
    ctx.workspaces[0]._windows.push(metaWindow);
    mutter.manage(metaWindow);
    return nodeWindow;
  }

  /** The stacking order after a render, which a second one must keep */
  function renderedOrder() {
    const order = () =>
      ctx.display.sort_windows_by_stacking(ctx.workspaces[0]._windows).map((w) => w.get_id());
    ctx.tree.render("test");
    const settled = order();
    ctx.tree.render("test");
    expect(order()).toEqual(settled);
    return settled;
  }

  it("leaves a fullscreen hidden member over the shown one until it ends", () => {
    const video = add(group, "video");
    const shown = add(group, "shown");
    ctx.tree.rememberShownWindow(shown);

    mutter.setFullscreen(video.nodeValue, true);
    expect(renderedOrder()).toEqual(["shown", "video"]);

    // forge-gs9w (1)
    mutter.setFullscreen(video.nodeValue, false);
    expect(renderedOrder()).toEqual(["video", "shown"]);
  });

  it("raises the shown member over a new one, under the fullscreen one", () => {
    const video = add(group, "video");
    const shown = add(group, "shown");
    ctx.tree.rememberShownWindow(shown);
    mutter.setFullscreen(video.nodeValue, true);
    add(group, "new");

    expect(renderedOrder()).toEqual(["new", "shown", "video"]);
  });

  it("raises all a focused tab shows over the fullscreen one (forge-gs9w)", () => {
    const video = add(group, "video");
    const split = container(group, LAYOUT_TYPES.HSPLIT);
    const left = add(split, "left");
    add(split, "right");
    ctx.tree.rememberShownWindow(video);
    mutter.setFullscreen(video.nodeValue, true);
    expect(renderedOrder()).toEqual(["left", "right", "video"]);

    ctx.windowManager.updateGroupFocus(left);

    expect(renderedOrder()).toEqual(["video", "right", "left"]);
  });
});
