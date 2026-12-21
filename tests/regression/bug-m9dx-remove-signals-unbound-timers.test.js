import { describe, it, expect, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import { createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-m9dx: the constructor schedules the focus-on-hover poll before
 * _bindSignals runs, and _removeSignals cleared the timers only after its
 * "were the signals bound" guard. An enable() that threw before _bindSignals
 * finished left the poll scheduled through its disable().
 */
describe("forge-m9dx: a disable whose signals were never bound", () => {
  let ctx;

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  it("clears the timers the constructor scheduled", () => {
    vi.spyOn(GLib, "timeout_add").mockReturnValue(42);
    ctx = createWindowManagerFixture({ settings: { "focus-on-hover-enabled": true } });
    const wm = ctx.windowManager;
    expect(wm._signalsBound).toBeFalsy();
    expect(wm.timers.has("pointer-focus")).toBe(true);

    wm._removeSignals();

    expect(wm.timers.keys()).toEqual([]);
  });
});
