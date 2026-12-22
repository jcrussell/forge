import { describe, it, expect, afterEach, vi } from "vitest";
import { createResizeSim, split, win } from "../mocks/helpers/resizeSim.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

/**
 * forge-ygfi: a resize keeps the slots it started from, and wrote the shares of
 * the two sides of the edge from them. When a window opened (or was unminimized)
 * during the grab, those two summed to 1 beside its share, and every event scaled
 * all of them down: the new window ended a few px wide. A window that closed left
 * the edge moving by more than the pointer.
 */
const HOLDERS = [
  ["a child of the split", "a"],
  ["a tab", split("TABBED", "a", "x")],
  ["in a container across the split", split("VSPLIT", "a", "x")],
];

describe("Bug forge-ygfi: the layout changes while an edge is dragged", () => {
  let sim;
  const widths = (...names) => sim.slots("width", ...names);
  /** c unminimizes: a tile more, as a window that opens is once Forge tiles it */
  const comes = () => {
    sim.meta("c").minimized = false;
    sim.tree.settle(sim.nodes.c.parentNode);
  };
  const closes = () => sim.tree.removeNode(sim.nodes.c);
  const start = (...tiles) => (sim = createResizeSim(split("HSPLIT", ...tiles)));
  /** A step a time, as a pointer moves; `from` is where it is */
  const dragOn = (from, to) => {
    const step = Math.sign(to - from);
    for (let dw = from; dw !== to; ) sim.drag({ dw: (dw += step) }, 2);
  };

  afterEach(() => {
    sim.cleanup();
    vi.restoreAllMocks();
  });

  describe.each(HOLDERS)("%s", (_name, holder) => {
    it.each([
      ["E", (c) => [holder, "b", c]],
      ["E", (c) => [c, holder, "b"]],
      ["W", (c) => ["b", holder, c]],
      ["W", (c) => [c, "b", holder]],
    ])("a window that comes keeps its third, %s edge", (edge, order) => {
      start(...order(win("c", { minimized: true })));
      sim.grab("a", GrabOp[`RESIZING_${edge}`]);
      dragOn(0, 20);
      expect(widths("a", "b")).toEqual([620, 580]);
      comes();
      sim.drag({ dw: 21 }); // before the render
      sim.render();
      const [a, b, c] = widths("a", "b", "c");
      expect(Math.abs(c - 400)).toBeLessThanOrEqual(1);
      dragOn(21, 81);
      // The event after the change starts it afresh; the edge follows from there
      expect(widths("a", "b", "c")).toEqual([a + 59, b - 59, c]);
      dragOn(81, -20);
      expect(widths("a", "b", "c")).toEqual([a - 42, b + 42, c]);
      sim.release();
      expect(widths("c")).toEqual([c]);
    });

    it("the edge follows the pointer after a window closes", () => {
      start(holder, "b", "c");
      sim.grab("a", GrabOp.RESIZING_E);
      dragOn(0, 20);
      closes();
      sim.drag({ dw: 21 }); // before the render
      sim.render();
      const [a, b] = widths("a", "b");
      dragOn(21, 81);
      expect(widths("a", "b")).toEqual([a + 59, b - 59]);
      sim.release();
      expect(widths("a", "b")).toEqual([a + 59, b - 59]);
    });
  });

  it("a window that comes into the container on the way keeps its share there", () => {
    start(split("HSPLIT", win("c", { minimized: true }), "x", "a"), "b");
    sim.grab("a", GrabOp.RESIZING_E);
    dragOn(0, 20);
    comes();
    sim.render();
    const before = widths("x", "c");
    dragOn(20, 60);
    expect(widths("x", "c")).toEqual(before);
  });

  it("a corner drag goes on along both axes", () => {
    start(split("VSPLIT", "a", "y"), "b", win("c", { minimized: true }));
    sim.grab("a", GrabOp.RESIZING_SE);
    sim.drag({ dw: 20, dh: 20 }, 2);
    comes();
    sim.render();
    const [a, b, c] = widths("a", "b", "c");
    sim.drag({ dw: 20, dh: 20 });
    sim.drag({ dw: 60, dh: 50 }, 3);
    sim.drag({ dw: 70, dh: 60 }, 3);
    expect(widths("a", "b", "c")).toEqual([a + 50, b - 50, c]);
    expect(sim.slots("height", "a", "y")).toEqual([510, 390]);
  });

  it("the edge follows the pointer after a window outside the split closes", () => {
    start(split("VSPLIT", split("HSPLIT", "a", "b"), "y"), "c");
    sim.grab("a", GrabOp.RESIZING_E);
    sim.drag({ dw: 30 });
    sim.tree.removeNode(sim.nodes.c);
    sim.render();
    sim.drag({ dw: 60 });
    const [from] = sim.slots("width", "a");
    for (const more of [30, 60, 90]) {
      sim.drag({ dw: 60 + more });
      expect(sim.slots("width", "a")).toEqual([from + more]);
    }
  });
});
