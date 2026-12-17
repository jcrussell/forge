import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  setPointer,
} from "../mocks/helpers/index.js";
import { GrabOp, Rectangle } from "../mocks/gnome/Meta.js";

/**
 * forge-6ket: a drag the user cancels does not drop. Escape ends Mutter's grab
 * after it has put the window back where the grab began (meta-window-drag.c),
 * with the same grab-op-end as a release, and Forge dropped the window at the
 * last target the pointer was over. i3 drops nothing when a key ends a tiling
 * drag (DRAG_REVERT).
 */
describe("a cancelled drag does not drop", () => {
  let ctx, wm, monitor, a, b, c;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true, "preview-hint-enabled": true },
    });
    ctx.extension.keybindings = { allowDragDropTile: () => true };
    wm = ctx.windowManager;
    monitor = getWorkspaceAndMonitor(ctx).monitor;
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    [a, b, c] = [0, 640, 1280].map(
      (x, i) =>
        createWindowNode(ctx.tree, monitor, {
          windowOverrides: {
            id: `w${i}`,
            workspace: ctx.workspaces[0],
            rect: new Rectangle({ x, y: 0, width: 640, height: 1080 }),
          },
        }).nodeWindow
    );
    ctx.display.get_focus_window.mockReturnValue(a.nodeValue);
  });

  afterEach(() => ctx.cleanup());

  /** Drag A over C's right edge, as Mutter moves it with the pointer. */
  const dragOverC = () => {
    wm._handleGrabOpBegin(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);
    setPointer(1840, 540);
    a.nodeValue.move_frame(true, 1500, 0);
    wm.updateMetaPositionSize(a.nodeValue, "position-changed");
    expect(wm.nodeWinAtPointer).toBe(c);
    expect(a.previewHint).toBeTruthy();
  };

  const end = () => wm._handleGrabOpEnd(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);

  it("drops where the window was released", () => {
    dragOverC();
    end();
    expect(monitor.childNodes).toEqual([b, c, a]);
  });

  it("does not drop when Escape put the window back", () => {
    dragOverC();
    a.nodeValue.move_frame(true, 0, 0);
    end();

    expect(monitor.childNodes).toEqual([a, b, c]);
    expect(a.mode).toBe(WINDOW_MODES.TILE);
    expect(a.previewHint).toBeNull();
    expect(wm.nodeWinAtPointer).toBeNull();
    expect(wm._grabStartFrame).toBeNull();
  });
});
