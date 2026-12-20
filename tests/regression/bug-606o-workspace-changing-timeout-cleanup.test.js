import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import { createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-606o: _removeSignals clears the 300ms workspace-transition timer that
 * the active-workspace-changed handler arms, so it cannot outlive disable() and
 * fire into a dead WindowManager.
 */
describe("forge-606o: workspace-changing timeout cleanup", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  it("clears the workspace-changing timer on _removeSignals", () => {
    vi.spyOn(GLib, "timeout_add").mockReturnValue(99);
    const removeSpy = vi.spyOn(GLib.Source, "remove");
    const wm = ctx.windowManager;

    // Arm the transition timer the way the active-workspace-changed handler does.
    wm.timers.timeout("workspace-changing", 300, () => {});

    // _removeSignals only runs its cleanup block when signals are bound.
    wm._signalsBound = true;
    wm._removeSignals();

    expect(removeSpy).toHaveBeenCalledWith(99);
    expect(wm.timers.has("workspace-changing")).toBe(false);
  });
});
