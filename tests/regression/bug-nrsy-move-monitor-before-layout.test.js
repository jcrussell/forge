import { describe, it, expect, afterEach } from "vitest";
import { MotionDirection } from "../mocks/gnome/Meta.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createWindowManagerFixture,
  getMonitors,
  createWindowNode,
} from "../mocks/helpers/index.js";

/**
 * forge-nrsy: a move to another monitor scales the window's rect to the
 * target's work area. A tile the layout had not placed yet has no rect (one
 * moved before its first render, or minimized), and the move threw on it.
 */
describe("a move to another monitor of a tile the layout has not placed", () => {
  let ctx;

  afterEach(() => ctx.cleanup());

  it("goes by the window's frame", () => {
    ctx = createWindowManagerFixture({
      globals: { display: { monitorCount: 2 } },
      settings: { "tiling-mode-enabled": true },
    });
    const [left, right] = getMonitors(ctx);
    const { nodeWindow } = createWindowNode(ctx.tree, left, {
      windowOverrides: { id: "new", workspace: ctx.workspaces[0], monitor: 0 },
    });
    expect(nodeWindow.mode).toBe(WINDOW_MODES.TILE);
    expect(nodeWindow.rect).toBeNull();
    const frame = nodeWindow.nodeValue.get_frame_rect();

    const rect = ctx.windowManager.rectForMonitor(nodeWindow, 1);

    expect(rect.width).toBe(frame.width);
    expect(rect.x).toBeGreaterThanOrEqual(1920);
    expect(ctx.tree.move(nodeWindow, MotionDirection.RIGHT)).toBe(true);
    expect(right.contains(nodeWindow)).toBe(true);
  });
});
