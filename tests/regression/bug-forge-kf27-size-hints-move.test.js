import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Rectangle } from "../mocks/gnome/Meta.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-kf27: a window whose minimum size is larger than its slot never moved
 * into the slot and stayed over its neighbours. When Mutter clamps the size
 * of a move-resize it treats as a user action, it resizes from the window's
 * old rect and drops the move (constraints.c get_start_rect_for_resize). The
 * render's moves are not user actions.
 */
describe("a window larger than its slot still moves into it (forge-kf27)", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
  });

  afterEach(() => {
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  // Mutter's move-resize for a window 900 px wide at minimum.
  function withMinWidth(metaWindow, minWidth) {
    metaWindow.move_resize_frame = vi.fn((userAction, x, y, width, height) => {
      const old = metaWindow.get_frame_rect();
      metaWindow._rect =
        userAction && width < minWidth
          ? new Rectangle({ x: old.x, y: old.y, width: minWidth, height })
          : new Rectangle({ x, y, width: Math.max(width, minWidth), height });
    });
    return metaWindow;
  }

  it("lays the window out at its slot", () => {
    const m = withMinWidth(
      createMockWindow({ id: "M", rect: { x: 510, y: 187, width: 900, height: 700 } }),
      900
    );

    ctx.windowManager.move(m, { x: 1282, y: 40, width: 630, height: 1032 });

    expect(m.get_frame_rect().x).toBe(1282);
    expect(m.get_frame_rect().y).toBe(40);
  });
});

describe("a move onto another monitor records it with Mutter (forge-kf27)", () => {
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

  // Mutter sends a window back to its recorded monitor after a monitor change,
  // and records one only for a user action or move_to_monitor().
  it("moves the window to the target monitor before placing it there", () => {
    const b = createMockWindow({ id: "B", rect: { x: 964, y: 40, width: 948, height: 1032 } });
    b._monitor = 0;
    const calls = [];
    b.move_to_monitor = vi.fn((m) => calls.push(["move_to_monitor", m]));
    b.move_resize_frame = vi.fn((...args) => calls.push(["move_resize_frame", ...args]));

    ctx.windowManager.move(b, { x: 1928, y: 8, width: 1904, height: 1064 });

    expect(calls).toEqual([
      ["move_to_monitor", 1],
      ["move_resize_frame", false, 1928, 8, 1904, 1064],
    ]);
  });

  it("does not call move_to_monitor for a move within the window's monitor", () => {
    const a = createMockWindow({ id: "A", rect: { x: 8, y: 40, width: 948, height: 1032 } });
    a._monitor = 0;
    a.move_to_monitor = vi.fn();

    ctx.windowManager.move(a, { x: 8, y: 40, width: 1904, height: 1032 });

    expect(a.move_to_monitor).not.toHaveBeenCalled();
  });

  // A dialog mapped during a monitor change has no monitor (forge-tpgh).
  it("places a window that has no monitor without calling move_to_monitor", () => {
    const d = createMockWindow({ id: "D", rect: { x: 0, y: 0, width: 400, height: 300 } });
    d._monitor = -1;

    ctx.windowManager.move(d, { x: 2400, y: 300, width: 400, height: 300 });

    expect(d.get_frame_rect().x).toBe(2400);
  });
});
