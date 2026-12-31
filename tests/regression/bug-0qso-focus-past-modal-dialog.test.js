import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTreeFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  getMonitors,
} from "../mocks/helpers/index.js";
import { MotionDirection, WindowType } from "../mocks/gnome/Meta.js";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { createContainerNode } from "../mocks/helpers/treeHelpers.js";

/**
 * forge-0qso: Mutter gives the focus of a window to its modal dialog
 * (get_modal_transient in meta_window_focus), so directional focus onto a tile
 * with a dialog lands on the dialog. The dialog sits after its parent in the
 * tree: the next Focus Left stepped back onto the parent, Mutter returned the
 * focus to the dialog, and the tiles beyond were never reached.
 */
describe("forge-0qso: focus from a modal dialog starts at its parent", () => {
  let ctx, monitor;

  beforeEach(() => {
    ctx = createTreeFixture({ fullExtWm: true });
    ({ monitor } = getWorkspaceAndMonitor(ctx));
    monitor.layout = LAYOUT_TYPES.HSPLIT;
  });

  afterEach(() => ctx.cleanup());

  const window = (parent, id, overrides = {}, mode = "TILE") =>
    createWindowNode(ctx.tree, parent, {
      windowOverrides: { id, workspace: ctx.workspaces[0], ...overrides },
      mode,
    }).nodeWindow;
  const dialogOf = (parent, id, window_type = WindowType.MODAL_DIALOG, place = parent.parentNode) =>
    window(place, id, { window_type, transient_for: parent.nodeValue }, "FLOAT");

  it("reaches the tiles on both sides of the parent", () => {
    const a = window(monitor, "a");
    const p = window(monitor, "p");
    const dialog = dialogOf(p, "dialog");
    const b = window(monitor, "b");

    expect(ctx.tree.focus(dialog, MotionDirection.LEFT)).toBe(a);
    expect(ctx.tree.focus(dialog, MotionDirection.RIGHT)).toBe(b);
  });

  it.each([LAYOUT_TYPES.HSPLIT, LAYOUT_TYPES.TABBED])(
    "next and previous go on from the parent too (%s, forge-gddc)",
    (layout) => {
      monitor.layout = layout;
      const a = window(monitor, "a");
      const p = window(monitor, "p");
      const dialog = dialogOf(dialogOf(p, "dialog"), "nested");
      const b = window(monitor, "b");

      expect(ctx.tree.focusSibling(dialog, 1)).toBe(b);
      expect(ctx.tree.focusSibling(dialog, -1)).toBe(a);
    }
  );

  it("starts at the tile below a dialog of a dialog", () => {
    const a = window(monitor, "a");
    const p = window(monitor, "p");
    const dialog = dialogOf(dialogOf(p, "dialog"), "nested");

    expect(ctx.tree.focus(dialog, MotionDirection.LEFT)).toBe(a);
  });

  it("goes where the parent is when the dialog sits elsewhere in the tree", () => {
    const split = createContainerNode(monitor, LAYOUT_TYPES.VSPLIT);
    const p = window(split, "p");
    const below = window(split, "below");
    const dialog = dialogOf(p, "dialog", WindowType.MODAL_DIALOG, monitor);

    expect(ctx.tree.focus(dialog, MotionDirection.DOWN)).toBe(below);
  });

  it("still reaches the parent from a dialog that is not modal", () => {
    window(monitor, "a");
    const p = window(monitor, "p");
    const dialog = dialogOf(p, "dialog", WindowType.DIALOG);

    expect(ctx.tree.focus(dialog, MotionDirection.LEFT)).toBe(p);
  });

  it("stays on the dialog's workspace when its parent is on another", () => {
    ctx.cleanup();
    ctx = createTreeFixture({
      fullExtWm: true,
      globals: { workspaceManager: { workspaceCount: 2 } },
    });
    const { monitor: here } = getWorkspaceAndMonitor(ctx, 0);
    const { monitor: there } = getWorkspaceAndMonitor(ctx, 1);
    here.layout = there.layout = LAYOUT_TYPES.HSPLIT;
    window(there, "elsewhere", { workspace: ctx.workspaces[1] });
    const p = window(there, "p", { workspace: ctx.workspaces[1] });
    const a = window(here, "a");
    const dialog = dialogOf(p, "dialog", WindowType.MODAL_DIALOG, here);

    expect(ctx.tree.focus(dialog, MotionDirection.LEFT)).toBe(a);
  });

  it("ends past a monitor whose only window is a minimized dialog of a tile here", () => {
    ctx.cleanup();
    ctx = createTreeFixture({ fullExtWm: true, globals: { display: { monitorCount: 2 } } });
    const [left, right] = getMonitors(ctx);
    left.layout = right.layout = LAYOUT_TYPES.HSPLIT;
    const p = window(left, "p");
    dialogOf(p, "dialog", WindowType.MODAL_DIALOG, right).nodeValue.minimized = true;

    expect(ctx.tree.focus(p, MotionDirection.RIGHT)).toBeNull();
  });
});
