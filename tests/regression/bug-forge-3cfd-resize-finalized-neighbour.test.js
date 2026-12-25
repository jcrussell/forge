import { describe, it, expect, afterEach, vi } from "vitest";
import { createResizeSim, split } from "../mocks/helpers/resizeSim.js";
import { finalizeWindow } from "../mocks/helpers/index.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

/**
 * Bug forge-3cfd (audit-rc-2026-07 / F7): a resize reads its neighbours before
 * any render has pruned the dead ones, and `.minimized` on a finalized wrapper
 * throws. A dead neighbour is stepped over like a minimized one: the resize waits
 * for the render that takes its slot away, then trades with the next tile.
 */
describe("Bug forge-3cfd: a resize steps over a finalized neighbour", () => {
  let sim;
  afterEach(() => {
    sim.cleanup();
    vi.restoreAllMocks();
  });

  it.each([
    ["the window beyond it", split("HSPLIT", "a", "dead", "b"), [690, 510]],
    ["nothing at the monitor's edge", split("HSPLIT", "b", "a", "dead"), [600, 600]],
  ])("and trades with %s", (_name, spec, expected) => {
    sim = createResizeSim(spec);
    sim.grab("a", GrabOp.RESIZING_E);
    finalizeWindow(sim.meta("dead"));
    expect(() => sim.drag({ dw: 20 }, 2)).not.toThrow();

    sim.tree.pruneDeadWindows();
    sim.render();
    sim.drag({ dw: 20 });
    sim.drag({ dw: 110 }, 3);
    expect(sim.slots("width", "a", "b")).toEqual(expected);
  });
});
