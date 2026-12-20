import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createTreeFixture,
  createWindowManagerFixture,
  createContainerNode,
  getWorkspaceAndMonitor,
  setPointer,
} from "../mocks/helpers/index.js";
import { MotionDirection, Rectangle } from "../mocks/gnome/Meta.js";

/**
 * forge-wtwb: a group a window left was settled by two rules. A close
 * (removeNode) applied auto-exit-tabbed to a tabbed group and returned it to
 * the split it had, or the one determineSplitLayout picks; a move or a drop
 * (resetLayoutSingleChild) ignored the setting, also took a stacked group
 * apart, and fell back to a horizontal split. Now a move and a drop follow the
 * close's rule (Tree._exitGroup): with auto-exit-tabbed on, a tabbed group
 * left with one tab returns to a split; a stacked group stays stacked.
 */
describe("forge-wtwb: a move or a drop leaves a group as a close does", () => {
  let ctx;
  let monitor;

  function groupOf(layout, count) {
    const group = createContainerNode(monitor, layout);
    const nodes = Array.from({ length: count }, (_, i) => {
      const node = ctx.tree.createNode(
        group.nodeValue,
        NODE_TYPES.WINDOW,
        createMockWindow({ id: `${layout}-${i}` })
      );
      node.mode = WINDOW_MODES.TILE;
      return node;
    });
    return { group, nodes };
  }

  /** Move `node` out of its group over the monitor's edge. */
  function moveOut(node) {
    vi.spyOn(ctx.tree, "next").mockReturnValueOnce(-1);
    ctx.tree.move(node, MotionDirection.LEFT);
  }

  describe("keyboard move", () => {
    const setup = (settings = {}) => {
      // determineSplitLayout picks a vertical split here (a portrait monitor)
      ctx = createTreeFixture({ fullExtWm: true, defaultLayout: "VSPLIT", settings });
      monitor = getWorkspaceAndMonitor(ctx).monitor;
      monitor.layout = LAYOUT_TYPES.HSPLIT;
    };

    afterEach(() => ctx.cleanup());

    it("returns a tabbed group to the split a close would", () => {
      setup();
      const moved = groupOf(LAYOUT_TYPES.TABBED, 2);
      const closed = groupOf(LAYOUT_TYPES.TABBED, 2);

      moveOut(moved.nodes[0]);
      ctx.tree.removeNode(closed.nodes[0]);

      expect(closed.group.layout).toBe(LAYOUT_TYPES.VSPLIT);
      expect(moved.group.layout).toBe(LAYOUT_TYPES.VSPLIT);
      expect(moved.group.lastTabFocus).toBeNull();
    });

    it("keeps a tabbed group with auto-exit-tabbed off, as a close does", () => {
      setup({ "auto-exit-tabbed": false });
      const { group, nodes } = groupOf(LAYOUT_TYPES.TABBED, 2);

      moveOut(nodes[0]);

      expect(group.layout).toBe(LAYOUT_TYPES.TABBED);
    });

    it("keeps a stacked group of one, as a close does", () => {
      setup();
      const moved = groupOf(LAYOUT_TYPES.STACKED, 2);
      const closed = groupOf(LAYOUT_TYPES.STACKED, 2);

      moveOut(moved.nodes[0]);
      ctx.tree.removeNode(closed.nodes[0]);

      expect(closed.group.layout).toBe(LAYOUT_TYPES.STACKED);
      expect(moved.group.layout).toBe(LAYOUT_TYPES.STACKED);
    });
  });

  describe("drop", () => {
    beforeEach(() => {
      ctx = createWindowManagerFixture();
      monitor = getWorkspaceAndMonitor(ctx).monitor;
      monitor.layout = LAYOUT_TYPES.HSPLIT;
    });

    afterEach(() => ctx.cleanup());

    it("keeps a stacked group of one", () => {
      const { group, nodes } = groupOf(LAYOUT_TYPES.STACKED, 2);
      const target = ctx.tree.createNode(
        monitor.nodeValue,
        NODE_TYPES.WINDOW,
        createMockWindow({ rect: new Rectangle({ x: 960, y: 0, width: 960, height: 1080 }) })
      );
      target.mode = WINDOW_MODES.TILE;
      const dragged = nodes[0];
      dragged.mode = WINDOW_MODES.GRAB_TILE;
      ctx.windowManager.nodeWinAtPointer = target;
      setPointer(1900, 540);

      ctx.windowManager.moveWindowToPointer(dragged, false);

      expect(dragged.parentNode).toBe(monitor);
      expect(group.layout).toBe(LAYOUT_TYPES.STACKED);
    });
  });
});
