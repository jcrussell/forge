import { describe, it, expect, afterEach, vi } from "vitest";
import { createResizeSim, split } from "../mocks/helpers/resizeSim.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

/**
 * Bug forge-34c6: a resize between a window and a window in the container beside
 * it threw when the neighbour was that container's first child (or, on the
 * other side, its last): the resized window's side of the edge was looked up by
 * the neighbour's index in ITS container. The edge belongs to the split that
 * holds both sides, so the container trades as one, whichever of its children
 * touches the edge.
 */
describe("Bug forge-34c6: a resize against a container beside the window", () => {
  let sim;
  afterEach(() => {
    sim.cleanup();
    vi.restoreAllMocks();
  });

  it.each(["VSPLIT", "HSPLIT", "TABBED"])("trades with a %s container as one", (layout) => {
    for (const [op, order] of [
      ["RESIZING_E", (con) => ["a", con]],
      ["RESIZING_W", (con) => [con, "a"]],
    ]) {
      sim = createResizeSim(split("HSPLIT", ...order(split(layout, "b", "c"))));
      const con = sim.nodes.b.parentNode;
      sim.grab("a", GrabOp[op]);
      sim.drag({ dw: 140 }, 3);
      expect(sim.slots("width", "a")).toEqual([740]);
      expect(Math.round(con.rect.width)).toBe(460);
      expect(sim.slots("width", "b", "c")).toEqual(layout === "HSPLIT" ? [230, 230] : [460, 460]);
      sim.cleanup();
    }
  });
});
