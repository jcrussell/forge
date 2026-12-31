import { describe, it, expect, beforeEach, vi } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  createContainerNode,
  finalizeWindow,
  stripOf,
  tabOf,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-wrot: closing a window inside a container with two or more tabs
 * removed the window node without destroying its tab, leaking the St.BoxLayout,
 * its buttons and their signal handlers per close.
 *
 * Bug forge-5r0j: a second teardown of a tab threw on the finalized actor. The
 * strip destroys each tab once, a frozen render's close included.
 */
describe("Bug forge-wrot/forge-5r0j: a tab is destroyed once, when its window leaves the group", () => {
  let ctx;
  let group;
  let w1;
  let destroyed;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true, "showtab-decoration-enabled": true },
    });
    const { monitor } = getWorkspaceAndMonitor(ctx);
    group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    [0, 1].forEach(() => createWindowNode(ctx.tree, group)); // the group survives the close
    w1 = createWindowNode(ctx.tree, group).nodeWindow;
    ctx.windowManager.renderTree("map");
    destroyed = vi.fn();
    tabOf(ctx.tree, w1).connect("destroy", destroyed);
  });

  const expectTabGone = () => {
    expect(destroyed).toHaveBeenCalledOnce();
    expect(tabOf(ctx.tree, w1)).toBeNull();
    const tabs = group.childNodes.map((node) => tabOf(ctx.tree, node));
    expect(tabs).toHaveLength(2);
    expect(stripOf(ctx.tree, group).get_children()).toEqual(tabs);
  };

  it("when the window closes (forge-wrot)", () => {
    ctx.windowManager.windowDestroy(w1.windowActor);
    expectTabGone();
    ctx.windowManager.renderTree("again");
    expect(destroyed).toHaveBeenCalledOnce();
  });

  it("when the window's wrapper is finalized before Forge hears of the close", () => {
    finalizeWindow(w1.nodeValue);
    ctx.windowManager.renderTree("prune");
    expectTabGone();
  });

  it.each([
    ["closes", () => ctx.tree.removeNode(w1)],
    ["moves out", () => ctx.tree.rehome([w1], getWorkspaceAndMonitor(ctx).monitor)],
  ])("while a tile drag freezes the render and the window %s", (_name, leave) => {
    vi.spyOn(ctx.windowManager.grab, "freezesRender", "get").mockReturnValue(true);
    const strip = stripOf(ctx.tree, group);
    const size = [strip.width, strip.height];

    leave();
    ctx.windowManager.renderTree("frozen");

    expectTabGone();
    expect(stripOf(ctx.tree, group)).toBe(strip);
    expect([strip.width, strip.height]).toEqual(size);
  });
});
