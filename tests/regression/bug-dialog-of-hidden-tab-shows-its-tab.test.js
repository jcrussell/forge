import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WindowType } from "../mocks/gnome/Meta.js";
import {
  createContainerNode,
  createWindowManagerFixture,
  createWindowNode,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * A tab that is not shown opens a dialog, which takes the focus. The group went on
 * showing its other tab, and the render raised that over the dialog: the keyboard
 * went to a window that could not be seen.
 */
describe("a focused dialog of a hidden tab", () => {
  let ctx;
  let group;
  let shown;
  let hidden;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    const { monitor } = getWorkspaceAndMonitor(ctx);
    group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    shown = createWindowNode(ctx.tree, group);
    hidden = createWindowNode(ctx.tree, group);
    focus(shown.metaWindow);
    ctx.windowManager.processFloats();
    expect(group.lastTabFocus).toBe(shown.metaWindow);
  });

  afterEach(() => ctx.cleanup());

  const focus = (metaWindow) => ctx.display.get_focus_window.mockReturnValue(metaWindow);
  const dialogOf = (parent) =>
    createWindowNode(ctx.tree, group, {
      mode: "FLOAT",
      windowOverrides: { transient_for: parent, window_type: WindowType.MODAL_DIALOG },
    }).metaWindow;

  it("has its group show that tab", () => {
    focus(dialogOf(hidden.metaWindow));
    ctx.windowManager.processFloats();
    expect(group.lastTabFocus).toBe(hidden.metaWindow);
  });

  it("does so through a dialog of the dialog", () => {
    focus(dialogOf(dialogOf(hidden.metaWindow)));
    ctx.windowManager.processFloats();
    expect(group.lastTabFocus).toBe(hidden.metaWindow);
  });

  it("changes nothing for a float that belongs to no tile", () => {
    focus(dialogOf(null));
    ctx.windowManager.processFloats();
    expect(group.lastTabFocus).toBe(shown.metaWindow);
  });
});
