import { describe, it, expect, afterEach, vi } from "vitest";
import { createResizeSim, split, win } from "../mocks/helpers/resizeSim.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

/**
 * forge-3zxz: with no minimum size known, a resize could take a slot to 0 px or
 * below. A share of 0 counts as unset, so the next render gave that tile an
 * equal share and the whole split leapt. A resize now stops while every window
 * still has a place inside its gaps, whichever side of the edge gives way.
 */
const TILES = {
  "a window": (name) => name,
  "a tabbed group": (name) => split("TABBED", name, `${name}1`),
  "a stacked group": (name) => split("STACKED", name, `${name}1`),
  "a container across the split": (name) => split("VSPLIT", name, `${name}1`),
  "a container along the split": (name) => split("HSPLIT", `${name}1`, name, `${name}2`),
  "nested groups": (name) => split("TABBED", split("HSPLIT", `${name}1`, name), `${name}2`),
};
const GAPS = [0, 4, 8, 10, 20, 32];

/** The spec turned by 90 degrees */
const turn = (spec) =>
  typeof spec === "string"
    ? spec
    : {
        ...spec,
        layout: { HSPLIT: "VSPLIT", VSPLIT: "HSPLIT" }[spec.layout] ?? spec.layout,
        children: spec.children.map(turn),
      };

describe("Bug forge-3zxz: a resize keeps a place for every window", () => {
  let sim;
  afterEach(() => {
    sim.cleanup();
    vi.restoreAllMocks();
  });

  /** What must hold after every step of a resize of the first two of three tiles */
  function expectSound(gap, key, third) {
    for (const node of Object.values(sim.nodes)) {
      const tag = `${node.nodeValue?.title ?? node.layout} at gap ${gap}`;
      expect(node.rect[key], tag).toBeGreaterThan(0);
      if (node.isWindow()) {
        // Inside its gaps: a slot too small for them drops them
        expect(node.rect[key] - node.renderRect[key], tag).toBe(gap * 2);
      }
    }
    expect(Math.abs(sim.nodes.c.rect[key] - third), "the third tile").toBeLessThanOrEqual(2);
  }

  describe.each(["width", "height"])("%s", (key) => {
    const along = key === "width";
    const [grow, step] = along ? ["E", { dw: 1 }] : ["S", { dh: 1 }];
    const lay = (gap, a, b) => {
      const spec = split("HSPLIT", TILES[a]("a"), TILES[b]("b"), "c");
      sim = createResizeSim(along ? spec : turn(spec), { gap });
      return sim.nodes.c.rect[key];
    };
    const [plain, ...rest] = Object.keys(TILES);
    const pairs = [
      [plain, plain],
      ...rest.flatMap((kind) => [
        [kind, plain],
        [plain, kind],
      ]),
    ];

    it.each(pairs)("a held key stops, %s beside %s", (a, b) => {
      for (const gap of GAPS) {
        for (const amount of [15, -15]) {
          const third = lay(gap, a, b);
          let last = sim.nodes.a.rect[key];
          for (let press = 0; press < 80; press++) {
            sim.keys("a", GrabOp[`KEYBOARD_RESIZING_${grow}`], amount);
            expectSound(gap, key, third);
            const size = sim.nodes.a.rect[key];
            expect(Math.sign(amount) * (size - last), "never back").toBeGreaterThanOrEqual(-1);
            last = size;
          }
          sim.cleanup();
        }
      }
    });

    it.each(pairs)("a pointer stops and comes back, %s beside %s", (a, b) => {
      for (const gap of GAPS) {
        const third = lay(gap, a, b);
        const start = sim.nodes.a.rect[key];
        sim.grab("a", GrabOp[`RESIZING_${grow}`]);
        for (const px of [150, 500, 1000, 0, -150, -500, -1000, 0]) {
          sim.drag(Object.fromEntries(Object.entries(step).map(([k, v]) => [k, v * px])), 3);
          expectSound(gap, key, third);
        }
        expect(Math.abs(sim.nodes.a.rect[key] - start)).toBeLessThanOrEqual(1);
        sim.release();
        expectSound(gap, key, third);
        sim.cleanup();
      }
    });
  });

  // forge-3cr9: a window 2 px wide looked lost
  it.each([
    ["width", "HSPLIT", "E", 100],
    ["height", "VSPLIT", "S", 60],
  ])("a held key goes on to the floor at any gap, and no further: %s", (key, layout, edge, px) => {
    for (const gap of GAPS) {
      for (const [amount, small] of [
        [-15, "a"],
        [15, "b"],
      ]) {
        sim = createResizeSim(split(layout, "a", "b", "c"), { gap });
        sim.keys("a", GrabOp[`KEYBOARD_RESIZING_${edge}`], amount, 80);
        expect(Math.abs(sim.nodes[small].renderRect[key] - px), `gap ${gap}`).toBeLessThan(2);
        sim.cleanup();
      }
    }
  });

  it("a tile already below the floor grows, and shrinks no further", () => {
    const spec = split("HSPLIT", win("a", { share: 0.03 }), win("b", { share: 0.47 }), "c");
    sim = createResizeSim(spec, { gap: 4 });
    const start = sim.nodes.a.rect.width;
    expect(start).toBeLessThan(100);
    sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, -15, 2);
    expect(sim.nodes.a.rect.width).toBe(start);
    sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15, 2);
    expect(sim.nodes.a.rect.width).toBe(start + 30);
  });

  it("a pair with no room for both stays as it is", () => {
    // Slots of 30 px, 34 px needed for the gaps and a window
    const names = Array.from({ length: 40 }, (_, i) => `w${i}`);
    sim = createResizeSim(split("HSPLIT", ...names), { gap: 16 });
    const slots = () => sim.slots("width", ...names);
    const before = slots();
    for (const amount of [15, -15]) {
      sim.keys("w5", GrabOp.KEYBOARD_RESIZING_E, amount, 5);
      expect(slots()).toEqual(before);
    }
    sim.wm.grab.release();
    sim.grab("w5", GrabOp.RESIZING_E);
    for (const dw of [100, -100]) {
      sim.drag({ dw }, 2);
      expect(slots()).toEqual(before);
    }
  });

  it("a slot below the floor grows, and does not shrink further", () => {
    const start = () =>
      (sim = createResizeSim(
        split("HSPLIT", win("a", { share: 0.01 }), win("b", { share: 0.49 }), "c"),
        { gap: 10 }
      ));
    start();
    const [a] = sim.slots("width", "a");
    expect(a).toBeLessThan(20);
    sim.grab("a", GrabOp.RESIZING_E);
    sim.drag({ dw: 0 });
    expect(sim.slots("width", "a")).toEqual([a]);
    sim.drag({ dw: -9 });
    expect(sim.slots("width", "a")).toEqual([a]);
    sim.drag({ dw: 60 });
    expect(sim.slots("width", "a")).toEqual([a + 60]);
  });

  it("a slot rounded down to no pixels keeps its share", () => {
    const thin = win("a", { share: 0.0005 });
    sim = createResizeSim(split("HSPLIT", win("b", { share: 0.4995 }), thin, "c"));
    const before = sim.slots("width", "b", "a", "c");
    expect(before[1]).toBe(0);
    sim.keys("b", GrabOp.KEYBOARD_RESIZING_E, 15, 3);
    sim.slots("width", "b", "a", "c").forEach((size, i) => {
      expect(Math.abs(size - before[i])).toBeLessThanOrEqual(1);
    });
  });
});
