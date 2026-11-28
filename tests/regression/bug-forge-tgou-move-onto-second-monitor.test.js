import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-tgou: Move Right onto a second monitor put the window in that
 * monitor's tree, but its frame stayed on the first monitor, over its
 * neighbour. The render moves a window without a work area, so move() looked
 * up the target monitor with get_monitor_index_for_rect(), passing a plain
 * object where GI takes an Mtk.Rectangle. That threw, the catch fell back to
 * the window's current monitor, and the off-screen clamp pulled x from 1928
 * to 1920 - 1904 = 16.
 */
describe("move() onto another monitor keeps that monitor's position (forge-tgou)", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true },
      globals: { display: { monitorCount: 2 } },
    });
  });

  afterEach(() => {
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  it("requests the slot on monitor 1 for a window still on monitor 0", () => {
    // B is on monitor 0 (its current work area is monitor 0's).
    const b = createMockWindow({ id: "B", rect: { x: 964, y: 40, width: 948, height: 1032 } });
    const moveResize = vi.spyOn(b, "move_resize_frame");

    ctx.windowManager.move(b, { x: 1928, y: 8, width: 1904, height: 1064 });

    expect(moveResize).toHaveBeenCalledWith(false, 1928, 8, 1904, 1064);
  });
});
