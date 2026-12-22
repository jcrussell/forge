import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createContainerNode,
  createTreeFixture,
  createWindowNode,
  getWorkspaceAndMonitor,
  tabOf,
} from "../mocks/helpers/index.js";
import Clutter from "../mocks/gnome/Clutter.js";

/**
 * forge-xhi9: a closed window's tab stays while GNOME Shell plays the close animation.
 * A second click on its close button called delete() on a window Mutter no longer
 * manages, which crashes the shell on Wayland before Mutter 48.6 and 49.1.
 */
describe("forge-xhi9: a second close click on the tab of a closing window", () => {
  let ctx, tab, metaWindow;

  beforeEach(() => {
    ctx = createTreeFixture({ fullExtWm: true });
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    const { nodeWindow } = createWindowNode(ctx.tree, group);
    createWindowNode(ctx.tree, group);
    ctx.tree.render();
    tab = tabOf(ctx.tree, nodeWindow);
    metaWindow = nodeWindow.nodeValue;
    vi.spyOn(metaWindow, "delete");
  });

  afterEach(() => ctx.cleanup());

  it.each([
    ["click", "clicked", undefined],
    ["middle click", "button-release-event", { get_button: () => Clutter.BUTTON_MIDDLE }],
  ])("%s: closes the window once", (_, signal, event) => {
    const closeButton = tab.get_child_at_index(2);
    closeButton.emit(signal, closeButton, event);
    expect(metaWindow.delete).toHaveBeenCalledTimes(1);

    metaWindow.get_compositor_private = () => null;
    closeButton.emit(signal, closeButton, event);
    expect(metaWindow.delete).toHaveBeenCalledTimes(1);
  });
});
