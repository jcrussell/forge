import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import { createResizeSim, split, win } from "../mocks/helpers/resizeSim.js";
import * as Compat from "../../lib/extension/compat.js";
import * as Utils from "../../lib/extension/utils.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

// Before Mutter 50 no API tells a window's minimum size (compat.md)
vi.mock("resource:///org/gnome/shell/misc/config.js", () => ({ PACKAGE_VERSION: "48.0" }));

/**
 * forge-bm4y: a resize key shrank a tile's slot by a step a press, also once the
 * app refused to go smaller. Forge can't read the minimum there, so its neighbour
 * covered more of the window with every press.
 */
const HOLDERS = [
  ["a child of the split", (a) => a],
  ["a tab", (a) => split("TABBED", a, "x")],
  ["in a container across the split", (a) => split("VSPLIT", a, "x")],
  ["in a container along the split", (a) => split("HSPLIT", "x", a)],
];

describe("Bug forge-bm4y: shrinking by key below a minimum Forge can't read", () => {
  let sim, now;
  const width = (name) => sim.slots("width", name)[0];
  const start = (gap, ...tiles) => (sim = createResizeSim(split("HSPLIT", ...tiles), { gap }));

  /** `presses` presses `every` ms apart: from 120 ms on, each is a hold of its own */
  const keys = (op, amount, presses, every = 150) => {
    for (let i = 0; i < presses; i++) {
      now += every;
      if (every >= 120) sim.wm.grab.keyTimeout();
      sim.keys("a", GrabOp[`KEYBOARD_RESIZING_${op}`], amount);
    }
  };

  beforeEach(() => {
    now = 1000;
    vi.spyOn(GLib, "get_monotonic_time").mockImplementation(() => now * 1000);
  });

  afterEach(() => {
    sim.cleanup();
    vi.restoreAllMocks();
  });

  describe.each([0, 10])("gap %i", (gap) => {
    it.each(HOLDERS)("%s: covers less than a step", (_name, hold) => {
      const frame = 230;
      start(gap, "b", hold(win("a", { min: { width: frame } })));
      keys("W", -50, 20);
      const slot = width("a");
      expect(slot).toBeLessThan(frame + 2 * gap);
      expect(slot).toBeGreaterThan(frame + 2 * gap - 50);
    });

    it.each(HOLDERS)("%s: grows from its slot after that", (_name, hold) => {
      start(gap, "b", hold(win("a", { min: { width: 230 } })));
      keys("W", -50, 20);
      const slot = width("a");
      keys("W", 15, 2);
      expect(Math.abs(width("a") - slot - 30)).toBeLessThanOrEqual(1);
    });
  });

  it("a held key stops once the window kept its size for 120 ms", () => {
    start(0, "b", win("a", { min: { width: 500 } }));
    keys("W", -15, 60, 30);
    // 100 px down to the minimum, then the presses of 120 ms
    expect(width("a")).toBeGreaterThanOrEqual(500 - 6 * 15);
    expect(width("a")).toBeLessThan(500);
    const slot = width("a");
    keys("W", 15, 2, 30);
    expect(width("a")).toBe(slot + 30);
  });

  it("a held key keeps its step for an app that draws two presses late", () => {
    start(0, "b", "a");
    const meta = sim.meta("a");
    const place = meta.move_resize_frame;
    const asked = [];
    meta.move_resize_frame = (...args) => {
      asked.push(args);
      if (asked.length > 2) place(...asked.shift());
    };
    keys("W", -15, 20, 30);
    expect(width("a")).toBe(300);
  });

  it.each([2, 3, 4])("an app that takes every size shrinks at scale %i", (scale) => {
    vi.spyOn(Utils, "dpi").mockReturnValue(scale);
    vi.spyOn(Compat, "isWaylandCompositor").mockReturnValue(true);
    start(0, "b", "a");
    keys("W", -15, 10);
    expect(width("a")).toBe(450);
  });

  it("an app that takes every size shrinks to the floor", () => {
    start(10, "b", "a");
    keys("W", -50, 20);
    expect(width("a")).toBeLessThanOrEqual(121);
  });

  it.each([
    ["an app that gets no gaps", () => split("HSPLIT", "b", win("a", { wmClass: "waydroid.app" }))],
    [
      "a tile too low for its gaps",
      () =>
        split("VSPLIT", win("top", { share: 0.97 }), { ...split("HSPLIT", "b", "a"), share: 0.03 }),
    ],
  ])("%s shrinks with every press", (_name, spec) => {
    sim = createResizeSim(spec(), { gap: 20 });
    const before = width("a");
    keys("W", -15, 3);
    expect(before - width("a")).toBe(45);
  });

  it("an app that draws a little small shrinks as asked", () => {
    start(0, "b", win("a", { short: 5 }));
    keys("W", -50, 4);
    expect(width("a")).toBe(400);
  });

  it.each(["STACKED", "TABBED"])(
    "a window under the title bars of a %s group shrinks",
    (layout) => {
      sim = createResizeSim(split("VSPLIT", "b", split(layout, "a", "x")), { gap: 10 });
      const [before] = sim.slots("height", "a");
      keys("N", -15, 4);
      expect(Math.abs(before - sim.slots("height", "a")[0] - 60)).toBeLessThanOrEqual(1);
    }
  );

  it("the height stops too", () => {
    sim = createResizeSim(split("VSPLIT", "b", win("a", { min: { height: 300 } })));
    keys("N", -40, 20);
    const [height] = sim.slots("height", "a");
    expect(height).toBeLessThan(300);
    expect(height).toBeGreaterThan(260);
  });
});
