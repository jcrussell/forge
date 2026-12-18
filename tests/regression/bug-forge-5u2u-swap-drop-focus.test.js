import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  setPointer,
} from "../mocks/helpers/index.js";
import { GrabOp, Rectangle } from "../mocks/gnome/Meta.js";

/**
 * forge-5u2u: a swap drop (dnd-center-layout SWAP) called swapPairs(target,
 * dragged), and swapPairs focuses its first argument, so the window the drag
 * was dropped on took focus instead of the dragged window. i3 keeps focus on
 * the window that moved, as Forge's keyboard swap does.
 */
describe("forge-5u2u: a swap drop keeps focus on the dragged window", () => {
  let ctx, wm, monitor, a, b;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: {
        "tiling-mode-enabled": true,
        "preview-hint-enabled": true,
        "dnd-center-layout": "SWAP",
      },
    });
    ctx.extension.keybindings = { allowDragDropTile: () => true };
    wm = ctx.windowManager;
    monitor = getWorkspaceAndMonitor(ctx).monitor;
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    [a, b] = [0, 960].map(
      (x, i) =>
        createWindowNode(ctx.tree, monitor, {
          windowOverrides: {
            id: `w${i}`,
            workspace: ctx.workspaces[0],
            rect: new Rectangle({ x, y: 0, width: 960, height: 1080 }),
          },
        }).nodeWindow
    );
    ctx.display.get_focus_window.mockReturnValue(a.nodeValue);
  });

  afterEach(() => ctx.cleanup());

  it("swaps A and B and focuses A when A is dropped on B's center", () => {
    const focusA = vi.spyOn(a.nodeValue, "focus");
    const focusB = vi.spyOn(b.nodeValue, "focus");

    wm._handleGrabOpBegin(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);
    setPointer(1440, 540);
    a.nodeValue.move_frame(true, 960, 0);
    wm.updateMetaPositionSize(a.nodeValue, "position-changed");
    expect(wm.nodeWinAtPointer).toBe(b);
    wm._handleGrabOpEnd(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);

    expect(monitor.childNodes).toEqual([b, a]);
    expect(focusA).toHaveBeenCalled();
    expect(focusB).not.toHaveBeenCalled();
  });
});
