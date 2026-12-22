import { describe, it, expect, afterEach, vi } from "vitest";
import { createResizeSim, split } from "../mocks/helpers/resizeSim.js";
import { finalizeWindow } from "../mocks/helpers/index.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

/**
 * Bug forge-3cfd (audit-rc-2026-07 / F7): a resize reads its neighbours before
 * any render has pruned the dead ones, and `.minimized` on a finalized wrapper
 * throws. A dead neighbour is stepped over like a minimized one.
 */
describe("Bug forge-3cfd: a resize steps over a finalized neighbour", () => {
  let sim;
  afterEach(() => {
    sim.cleanup();
    vi.restoreAllMocks();
  });

  it.each([
    ["the window beyond it", split("HSPLIT", "a", "dead", "b"), true],
    ["nothing at the monitor's edge", split("HSPLIT", "b", "a", "dead"), false],
  ])("and trades with %s", (_name, spec, trades) => {
    sim = createResizeSim(spec);
    const b = sim.nodes.b.percent;
    sim.grab("a", GrabOp.RESIZING_E);
    sim.meta("a").move_resize_frame(true, 0, 0, 460, 900);
    finalizeWindow(sim.meta("dead"));

    expect(sim.wm._handleResizing(sim.nodes.a)).toBe(trades);
    if (!trades) expect(sim.nodes.b.percent).toBe(b);
  });
});
