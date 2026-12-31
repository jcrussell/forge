import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import { LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createContainerNode,
  createWindowNode,
  stripOf,
  tabOf,
} from "../../mocks/helpers/index.js";

const ACTIVE = "window-tabbed-tab-active";
const MIDDLE = { get_button: () => Clutter.BUTTON_MIDDLE };
const LEFT = { get_button: () => Clutter.BUTTON_PRIMARY };

describe("TitleBars", () => {
  let ctx;
  let monitor;
  let group;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true, "showtab-decoration-enabled": true },
    });
    ({ monitor } = getWorkspaceAndMonitor(ctx));
    group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  const draw = () => ctx.tree.processNode(ctx.tree);
  const tab = (node) => tabOf(ctx.tree, node);
  const shown = () => stripOf(ctx.tree, group).get_children();
  const addWindows = (parent, count) =>
    Array.from({ length: count }, (_, i) =>
      createWindowNode(ctx.tree, parent, { windowOverrides: { id: `${parent.layout}${i}` } })
    );

  describe("place", () => {
    it("reorders the tabs after a swap inside the group, and keeps each tab", () => {
      const [a, b, c] = addWindows(group, 3).map(({ nodeWindow }) => nodeWindow);
      draw();
      const [tabA, tabB, tabC] = [a, b, c].map(tab);
      expect(shown()).toEqual([tabA, tabB, tabC]);

      ctx.tree.swapPairs(a, c, false);
      draw();

      expect(group.childNodes).toEqual([c, b, a]);
      expect(shown().map((actor) => [tabA, tabB, tabC].indexOf(actor))).toEqual([2, 1, 0]);
    });

    it("leaves the strip's children alone when no tab changed", () => {
      addWindows(group, 2);
      draw();
      const remove = vi.spyOn(stripOf(ctx.tree, group), "remove_child");

      draw();

      expect(remove).not.toHaveBeenCalled();
    });

    it("stretches the tabs of a stacked group only", () => {
      addWindows(group, 2);
      const expanded = () => shown().map((actor) => actor.y_expand);
      draw();
      expect(expanded()).toEqual([false, false]);

      group.layout = LAYOUT_TYPES.STACKED;
      draw();
      expect(expanded()).toEqual([true, true]);

      group.layout = LAYOUT_TYPES.TABBED;
      draw();
      expect(expanded()).toEqual([false, false]);
    });
  });

  describe("a tab's buttons", () => {
    it.each([
      ["icon", 0],
      ["title", 1],
    ])("a click on the %s activates the window and marks its tab alone", (_name, index) => {
      const [a, b] = addWindows(group, 2);
      draw();
      tab(a.nodeWindow).add_style_class_name(ACTIVE);
      const [activateA, activateB] = [a, b].map((w) => vi.spyOn(w.metaWindow, "activate"));

      tab(b.nodeWindow).get_child_at_index(index).emit("clicked");

      expect(activateB).toHaveBeenCalledOnce();
      expect(activateA).not.toHaveBeenCalled();
      expect(shown().map((actor) => actor.has_style_class_name(ACTIVE))).toEqual([false, true]);
    });

    it("a click on a split's tab raises all its windows and activates the first", () => {
      addWindows(group, 1);
      const split = createContainerNode(group, LAYOUT_TYPES.HSPLIT);
      const windows = addWindows(split, 2).map(({ metaWindow }) => metaWindow);
      draw();
      const raises = windows.map((w) => vi.spyOn(w, "raise"));
      const activates = windows.map((w) => vi.spyOn(w, "activate"));

      tab(split).get_child_at_index(1).emit("clicked");

      raises.forEach((raise) => expect(raise).toHaveBeenCalled());
      expect(activates[0]).toHaveBeenCalledOnce();
      expect(activates[1]).not.toHaveBeenCalled();
      expect(tab(split).has_style_class_name(ACTIVE)).toBe(true);
    });

    it("the close button and a middle click on any button close the window", () => {
      const [{ nodeWindow, metaWindow }] = addWindows(group, 1);
      draw();
      const close = vi.spyOn(metaWindow, "delete");
      const buttons = tab(nodeWindow).get_children();
      expect(buttons).toHaveLength(3);

      buttons[2].emit("clicked");
      expect(close).toHaveBeenCalledTimes(1);

      buttons.forEach((button) => button.emit("button-release-event", button, MIDDLE));
      expect(close).toHaveBeenCalledTimes(4);

      buttons.forEach((button) => button.emit("button-release-event", button, LEFT));
      expect(close).toHaveBeenCalledTimes(4);
    });

    it("a split's tab has no close button", () => {
      const split = createContainerNode(group, LAYOUT_TYPES.HSPLIT);
      addWindows(split, 2);
      draw();
      expect(tab(split).get_children()).toHaveLength(2);
    });
  });

  // The render that would take the tab off the strip is waiting for its idle
  // when a tile drag freezes the render, so the idle lays nothing out.
  it("a window that left just before a drag froze the render has no tab during it", () => {
    const [gone, ...rest] = addWindows(group, 3).map(({ nodeWindow }) => nodeWindow);
    draw();
    const goneTab = tab(gone);
    const wm = ctx.windowManager;
    let idle;
    vi.spyOn(GLib, "idle_add").mockImplementation((_priority, run) => {
      idle = run;
      return 1;
    });

    ctx.tree.removeNode(gone);
    wm.renderTree("left");
    vi.spyOn(wm.grab, "freezesRender", "get").mockReturnValue(true);
    expect(shown()).toContain(goneTab);
    idle();

    expect(shown()).toEqual(rest.map(tab));
  });
});
