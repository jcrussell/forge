import { describe, it, expect, afterEach, vi } from "vitest";
import { createResizeSim, split } from "../mocks/helpers/resizeSim.js";

/**
 * forge-hk1r: Window Expand held until its neighbour had no space left it a pixel,
 * gaps not counted: the layout could round that to 0, and a window with no slot is
 * never moved, so it stayed under the one that grew. It keeps the place inside its
 * gaps that a resize leaves (Arrange.MIN_TILE).
 */
describe("forge-hk1r: Window Expand leaves its neighbour a place", () => {
  let sim;
  afterEach(() => {
    sim.cleanup();
    vi.restoreAllMocks();
  });

  it.each([0, 4, 16])("at gap %i", (gap) => {
    sim = createResizeSim(split("HSPLIT", "a", "b", "c"), { gap });
    const [, , third] = sim.slots("width", "a", "b", "c");
    sim.focus("a");
    for (let press = 0; press < 40; press++) sim.wm.expand(40);

    expect(sim.nodes.b.renderRect.width).toBeGreaterThanOrEqual(100);
    expect(sim.meta("b").get_frame_rect().x).toBe(sim.nodes.b.renderRect.x);
    expect(sim.slots("width", "c")).toEqual([third]);
  });
});
