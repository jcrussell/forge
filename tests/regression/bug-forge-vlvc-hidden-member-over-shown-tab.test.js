import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LAYOUT_TYPES, NODE_TYPES, Node } from "../../lib/extension/tree.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  getMonitors,
  createWindowNode,
  holdFreeze,
} from "../mocks/helpers/index.js";
import { Bin } from "../mocks/gnome/St.js";
import { Rectangle } from "../mocks/gnome/Meta.js";

/**
 * forge-vlvc: a window a rule reload re-tiled into a stacked or tabbed group
 * kept the stacking it had as a raised float, so it covered the member the
 * group shows: the header highlighted C while D's window filled the content
 * area. A new window that joins a group without taking focus does the same,
 * as Mutter maps it on top. i3 keeps such a member hidden behind the shown tab.
 *
 * Fix: the render, after the layout, raises what each group shows when another
 * member is stacked above it, then raises again, in their order, the windows
 * that were above it, except the tiles no group shows and their dialogs.
 * Nothing is lowered, so no member ends under an unrelated window (a
 * desktop-icons window at the bottom of the normal layer) once the group
 * becomes a split. forge-kuck: a group nested in another group's hidden member
 * does not end over what the outer group shows.
 */

function createContainerNode(parent, layout) {
  const container = new Node(NODE_TYPES.CON, new Bin());
  container.layout = layout;
  parent.appendChild(container);
  return container;
}
describe("forge-vlvc: a hidden group member stays under the shown one", () => {
  let ctx;
  let stack;
  let restacks;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: { display: { monitorCount: 2 } },
      settings: { "tiling-mode-enabled": true },
    });
    // Mutter's stacking order, bottom first; raise and lower restack
    stack = [];
    restacks = 0;
    ctx.display.sort_windows_by_stacking.mockImplementation((wins) =>
      [...wins].sort((a, b) => stack.indexOf(a) - stack.indexOf(b))
    );
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function stacked(metaWindow) {
    stack.push(metaWindow);
    ctx.workspaces[0]._windows.push(metaWindow);
    // Mutter raises a window's root ancestor first, then the window
    metaWindow.raise = () => {
      restacks++;
      for (const w of new Set([metaWindow.find_root_ancestor(), metaWindow]))
        stack.push(...stack.splice(stack.indexOf(w), 1));
    };
    metaWindow.lower = () => {
      restacks++;
      stack.unshift(...stack.splice(stack.indexOf(metaWindow), 1));
    };
    return metaWindow;
  }

  function add(parent, id, mode = "TILE", monitor = 0) {
    const { nodeWindow, metaWindow } = createWindowNode(ctx.tree, parent, {
      windowOverrides: {
        id,
        monitor,
        workspace: ctx.workspaces[0],
        rect: new Rectangle({ x: 0, y: 0, width: 800, height: 600 }),
      },
      mode,
    });
    stacked(metaWindow);
    return nodeWindow;
  }

  const order = () => stack.map((w) => w.get_id());

  /** Put Mutter's stacking order in the order of `ids`, bottom first */
  const restackTo = (...ids) =>
    stack.sort((a, b) => ids.indexOf(a.get_id()) - ids.indexOf(b.get_id()));

  /** Render, then check that a second render restacks nothing */
  function renderTwice() {
    ctx.tree.render("test");
    const settled = order();
    restacks = 0;
    ctx.tree.render("test");
    expect(restacks).toBe(0);
    expect(order()).toEqual(settled);
  }

  /** HSPLIT[A, layout[D, C]] with C focused, over an untracked window U */
  function build(layout) {
    stacked(createMockWindow({ id: "U", workspace: ctx.workspaces[0] }));
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    const A = add(monitor, "A");
    const group = createContainerNode(monitor, layout);
    const D = add(group, "D");
    const C = add(group, "C");
    // D, mapped last, is stacked over C
    stack.push(...stack.splice(stack.indexOf(D.nodeValue), 1));
    [A, C].forEach((n) => ctx.tree.rememberShownWindow(n));
    return { monitor, group, C };
  }

  for (const layout of [LAYOUT_TYPES.STACKED, LAYOUT_TYPES.TABBED]) {
    it(`${layout}[D, C], D stacked over the shown C: C goes over D, the float stays on top`, () => {
      const { monitor, group, C } = build(layout);
      add(monitor, "F", "FLOAT");
      // D, re-tiled from a raised float, sits over C; the float F over both
      expect(order()).toEqual(["U", "A", "C", "D", "F"]);

      ctx.tree.render("test");

      expect(ctx.tree.shownWindow(group)).toBe(C);
      expect(order()).toEqual(["U", "A", "D", "C", "F"]);
    });

    it(`${layout}: a second render restacks nothing`, () => {
      build(layout);
      ctx.tree.render("test");
      restacks = 0;

      ctx.tree.render("test");

      expect(restacks).toBe(0);
    });

    it(`${layout}: turning it into a split leaves no member under an unrelated window`, () => {
      const { group } = build(layout);
      ctx.tree.render("test");

      group.layout = LAYOUT_TYPES.VSPLIT;
      ctx.tree.render("test");

      expect(order()[0]).toBe("U");
    });

    it(`${layout}: leaves a hidden member's dialog under C, as raising it raises D`, () => {
      const { group } = build(layout);
      const D = group.firstChild.nodeValue;
      stacked(createMockWindow({ id: "G", workspace: ctx.workspaces[0], transient_for: D }));
      ctx.tree.render("test");
      expect(order()).toEqual(["U", "A", "D", "G", "C"]);
      restacks = 0;

      ctx.tree.render("test");

      expect(restacks).toBe(0);
    });

    it(`${layout}: a fullscreen window above the group stays above it`, () => {
      build(layout);
      const fullscreen = stacked(createMockWindow({ id: "V", workspace: ctx.workspaces[0] }));
      fullscreen.is_fullscreen = () => true;

      renderTwice();

      expect(order()).toEqual(["U", "A", "D", "C", "V"]);
    });

    it(`${layout}: a float under a fullscreen tile on the other monitor stays under it`, () => {
      build(layout);
      const other = getMonitors(ctx)[1];
      add(other, "F", "FLOAT", 1);
      add(other, "V", "TILE", 1).nodeValue.is_fullscreen = () => true;
      expect(order()).toEqual(["U", "A", "C", "D", "F", "V"]);

      renderTwice();

      expect(order()).toEqual(["U", "A", "D", "C", "F", "V"]);
    });

    it(`${layout}: a float the user put under a sibling tile stays under it`, () => {
      const { monitor } = build(layout);
      add(monitor, "F", "FLOAT");
      // A was raised over the float F
      restackTo("U", "C", "F", "A", "D");

      renderTwice();

      expect(order()).toEqual(["U", "D", "C", "F", "A"]);
    });

    it(`${layout}: a float between two windows the group shows stays between them`, () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      // layout[D, HSPLIT[C1, C2]], showing the split
      const group = createContainerNode(monitor, layout);
      add(group, "D");
      const split = createContainerNode(group, LAYOUT_TYPES.HSPLIT);
      const C1 = add(split, "C1");
      add(split, "C2");
      add(monitor, "F", "FLOAT");
      ctx.tree.rememberShownWindow(C1);
      // F was raised over C1, C2 over F, then D mapped over all of them
      restackTo("C1", "F", "C2", "D");

      renderTwice();

      expect(order()).toEqual(["D", "C1", "F", "C2"]);
    });

    it(`${layout}: a group nested in a hidden member stays under what the outer group shows`, () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      const outer = createContainerNode(monitor, layout);
      const w1 = add(outer, "w1");
      const inner = createContainerNode(outer, layout);
      const w2 = add(inner, "w2");
      add(inner, "w4");
      [w2, w1].forEach((n) => ctx.tree.rememberShownWindow(n));
      expect(order()).toEqual(["w1", "w2", "w4"]);

      renderTwice();

      expect(ctx.tree.shownWindow(outer)).toBe(w1);
      expect(order().at(-1)).toBe("w1");
    });

    it(`${layout}: a dialog of another group's hidden member stays under that group`, () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      monitor.layout = LAYOUT_TYPES.HSPLIT;
      // HSPLIT[layout[H, S], layout[D, C]], showing S and C
      const other = createContainerNode(monitor, layout);
      const H = add(other, "H");
      const S = add(other, "S");
      const group = createContainerNode(monitor, layout);
      add(group, "D");
      const C = add(group, "C");
      [S, C].forEach((n) => ctx.tree.rememberShownWindow(n));
      stacked(
        createMockWindow({ id: "G", workspace: ctx.workspaces[0], transient_for: H.nodeValue })
      );
      restackTo("H", "S", "C", "D", "G");

      renderTwice();

      expect(ctx.tree.shownWindow(other)).toBe(S);
      expect(ctx.tree.shownWindow(group)).toBe(C);
      // Raising G would raise H over S
      expect(order()).toEqual(["H", "S", "D", "G", "C"]);
    });

    it(`${layout}: restacks nothing while a drag freezes the render`, () => {
      build(layout);
      holdFreeze(ctx.windowManager);
      restacks = 0;

      ctx.tree.render("test");

      expect(restacks).toBe(0);
    });
  }
});
