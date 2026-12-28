import { describe, it, expect, afterEach, vi } from "vitest";
import { createResizeSim, split, win } from "../mocks/helpers/resizeSim.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

/**
 * forge-jrvo: Escape during an edge resize puts the frame back where the grab
 * began (Mutter, X11), and that last size-changed undid the resize. A window that
 * opened, closed or minimized during the grab starts the resize afresh (forge-ygfi),
 * so there was nothing left to undo and the tiles kept the cancelled sizes.
 */
const HOLDERS = [
  ["a child of the split", "a"],
  ["a tab", split("TABBED", "a", "x")],
  ["in a container across the split", split("VSPLIT", "a", "x")],
];

describe("Bug forge-jrvo: Escape after the layout changed during a resize", () => {
  let sim;
  const widths = (...names) => sim.slots("width", ...names);
  const start = (...tiles) => (sim = createResizeSim(split("HSPLIT", ...tiles)));
  const CHANGES = {
    closes: () => sim.tree.removeNode(sim.nodes.c),
    minimizes: () => minimize(true),
    opens: () => minimize(false),
  };
  function minimize(minimized) {
    sim.meta("c").minimized = minimized;
    sim.tree.settle(sim.nodes.c.parentNode);
  }
  /** Mutter puts the frame back, then ends the grab */
  const escape = () => {
    sim.drag({ dw: 0, dh: 0 });
    sim.release();
  };

  afterEach(() => {
    sim.cleanup();
    vi.restoreAllMocks();
  });

  describe.each(HOLDERS)("%s", (_name, holder) => {
    describe.each([
      ["as the next event", []],
      ["after more motion", [220, 260]],
    ])("Escape %s", (_when, more) => {
      it.each([
        ["closes", {}, [600, 600]],
        ["minimizes", {}, [600, 600]],
        ["opens", { minimized: true }, [400, 400, 400]],
      ])("a window %s", (change, options, expected) => {
        start(holder, "b", win("c", options));
        sim.grab("a", GrabOp.RESIZING_E);
        sim.drag({ dw: 200 }, 4);
        CHANGES[change]();
        sim.render();
        for (const dw of more) sim.drag({ dw });
        escape();
        expect(widths(...["a", "b", "c"].slice(0, expected.length))).toEqual(expected);
      });
    });
  });

  it("keeps the proportions the tiles had before the grab", () => {
    start(win("a", { share: 0.5 }), win("b", { share: 0.25 }), win("c", { share: 0.25 }));
    sim.grab("a", GrabOp.RESIZING_E);
    sim.drag({ dw: 100 });
    CHANGES.closes();
    sim.render();
    escape();
    expect(widths("a", "b")).toEqual([800, 400]);
  });

  it("puts both splits of a corner back", () => {
    start(split("VSPLIT", "a", "y"), "b", "c");
    sim.grab("a", GrabOp.RESIZING_SE);
    sim.drag({ dw: 100, dh: 80 }, 3);
    CHANGES.closes();
    sim.render();
    sim.drag({ dw: 120, dh: 90 });
    escape();
    expect(widths("a", "b")).toEqual([600, 600]);
    expect(sim.slots("height", "a", "y")).toEqual([450, 450]);
  });

  it("puts a split on the way to the window back", () => {
    start(split("HSPLIT", "x", "a"), "b", "c");
    sim.grab("a", GrabOp.RESIZING_E);
    sim.drag({ dw: 100 }, 3);
    CHANGES.closes();
    sim.render();
    sim.drag({ dw: 120 });
    escape();
    expect(widths("x", "a", "b")).toEqual([300, 300, 600]);
  });

  it.each(["a", "b"])("a container that auto-split puts %s in takes its place", (wrapped) => {
    start("a", "b");
    sim.grab("a", GrabOp.RESIZING_E);
    sim.drag({ dw: 200 }, 4);
    sim.tree.split(sim.nodes[wrapped], "VERTICAL", true);
    expect(sim.nodes[wrapped].parentNode.isCon()).toBe(true);
    sim.render();
    escape();
    expect(widths("a", "b")).toEqual([600, 600]);
  });

  it("a release keeps the sizes", () => {
    start("a", "b", "c");
    sim.grab("a", GrabOp.RESIZING_E);
    sim.drag({ dw: 200 }, 4);
    CHANGES.closes();
    sim.render();
    const [a] = widths("a");
    sim.drag({ dw: 201 });
    sim.release();
    expect(widths("a")[0]).toBeGreaterThanOrEqual(a);
  });
});
