import { describe, it, expect, afterEach, vi } from "vitest";
import { createResizeSim, split, win } from "../../mocks/helpers/resizeSim.js";
import { GrabOp } from "../../mocks/gnome/Meta.js";

// Window minimum sizes come from Meta.Window.get_min_size(), Mutter 50+ (compat.md)
vi.mock("resource:///org/gnome/shell/misc/config.js", () => ({ PACKAGE_VERSION: "50.0" }));

/**
 * Every way a resize finds what to resize gives the same result: the resized
 * window A may be a child of the split, a tab of a group in it, or a window in a
 * container in it. The splits are 1200 px wide, 900 px high.
 */
const HOLDERS = [
  ["a child of the split", "a"],
  ["a tab of a group in the split", split("TABBED", "a", "x")],
  ["a window of a stack in the split", split("STACKED", "a", "x")],
  ["a window in a container across the split", split("VSPLIT", "a", "x")],
];

/** The spec with the options of window A */
function withA(spec, options) {
  if (spec === "a") return win("a", options);
  if (typeof spec === "string" || !spec.children) return spec;
  return { ...spec, children: spec.children.map((child) => withA(child, options)) };
}

describe("Resize: one result however the window is held", () => {
  let sim;
  const start = (spec, options) => (sim = createResizeSim(spec, options));
  const widths = (...names) => sim.slots("width", ...names);
  const heights = (...names) => sim.slots("height", ...names);

  afterEach(() => {
    sim.cleanup();
    vi.restoreAllMocks();
  });

  describe.each(HOLDERS)("%s", (_name, holder) => {
    it("a pointer resize moves only the dragged edge", () => {
      start(split("HSPLIT", holder, "b", "c"));
      sim.grab("a", GrabOp.RESIZING_E);
      sim.drag({ dw: 90 });
      expect(widths("a", "b", "c")).toEqual([490, 310, 400]);
      sim.release();
      expect(widths("a", "b", "c")).toEqual([490, 310, 400]);
    });

    it("the left edge trades with the neighbour on the left", () => {
      start(split("HSPLIT", "c", "b", holder));
      sim.grab("a", GrabOp.RESIZING_W);
      sim.drag({ dw: 90 });
      expect(widths("c", "b", "a")).toEqual([400, 310, 490]);
    });

    it("several size-changed events a step do not drift", () => {
      start(split("HSPLIT", holder, "b", "c"));
      sim.grab("a", GrabOp.RESIZING_E);
      sim.drag({ dw: 90 }, 5);
      sim.drag({ dw: 90 }, 3);
      sim.drag({ dw: -60 }, 4);
      expect(widths("a", "b", "c")).toEqual([340, 460, 400]);
      sim.drag({ dw: 0 }, 2);
      expect(widths("a", "b", "c")).toEqual([400, 400, 400]);
    });

    it("a grab that does not move the edge changes nothing", () => {
      start(split("HSPLIT", holder, "b", "c"));
      sim.grab("a", GrabOp.RESIZING_E);
      sim.drag({});
      expect(widths("a", "b", "c")).toEqual([400, 400, 400]);
    });

    // forge-tdly: a group started from its slot at the begin, its neighbour from
    // the one at the first motion
    it("starts from the layout as it is when a window unminimizes before the edge moves", () => {
      start(split("HSPLIT", holder, "b", win("c", { minimized: true })));
      expect(widths("a", "b")).toEqual([600, 600]);
      sim.grab("a", GrabOp.RESIZING_E);
      sim.meta("c").minimized = false;
      sim.render();
      sim.drag({});
      expect(widths("a", "b", "c")).toEqual([400, 400, 400]);
      sim.drag({ dw: 90 }, 3);
      expect(widths("a", "b", "c")).toEqual([490, 310, 400]);
    });

    it("starts from the layout as it is when a window closes before the edge moves", () => {
      start(split("HSPLIT", holder, "b", "c"));
      sim.grab("a", GrabOp.RESIZING_E);
      sim.tree.removeNode(sim.nodes.c);
      sim.render();
      sim.drag({});
      expect(widths("a", "b")).toEqual([600, 600]);
      sim.drag({ dw: 90 }, 3);
      expect(widths("a", "b")).toEqual([690, 510]);
    });

    it("a held key resizes a step a press", () => {
      start(split("HSPLIT", holder, "b", "c"));
      const seen = [1, 2, 3].map(() => {
        sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15);
        return widths("a", "b", "c");
      });
      expect(seen).toEqual([
        [415, 385, 400],
        [430, 370, 400],
        [445, 355, 400],
      ]);
    });

    // forge-rgtz: the second direction went on from the first one's snapshot
    it("a held resize that changes direction moves only the edge asked for", () => {
      start(split("HSPLIT", "l", holder, "r"));
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 60, 2);
      expect(widths("l", "a", "r")).toEqual([400, 520, 280]);
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_W, 60);
      expect(widths("l", "a", "r")).toEqual([340, 580, 280]);
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, -60);
      expect(widths("l", "a", "r")).toEqual([340, 520, 340]);
    });

    it("a window that opens while a key is held keeps its share", () => {
      start(split("HSPLIT", holder, "b", win("c", { minimized: true })));
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15, 2);
      sim.meta("c").minimized = false;
      sim.tree.settle(sim.nodes.c.parentNode);
      sim.render();
      const [c] = widths("c");
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15, 4);
      expect(widths("c")).toEqual([c]);
    });

    it("gaps take no part", () => {
      start(split("HSPLIT", holder, "b", "c"), { gap: 10 });
      const before = widths("a", "b", "c");
      sim.grab("a", GrabOp.RESIZING_E);
      sim.drag({ dw: 90 }, 3);
      expect(widths("a", "b", "c")).toEqual([before[0] + 90, before[1] - 90, before[2]]);
    });

    it("the neighbour stops at its minimum size", () => {
      start(split("HSPLIT", holder, win("b", { min: { width: 300 }, hinted: true }), "c"));
      sim.grab("a", GrabOp.RESIZING_E);
      sim.drag({ dw: 250 }, 3);
      expect(widths("a", "b", "c")).toEqual([500, 300, 400]);
    });

    it("a known minimum size stretches the slot, and the resize goes on from there", () => {
      start(split("HSPLIT", withA(holder, { min: { width: 500 }, hinted: true }), "b", "c"));
      expect(widths("a", "b", "c")).toEqual([500, 350, 350]);
      sim.grab("a", GrabOp.RESIZING_E);
      sim.drag({ dw: 90 }, 3);
      expect(widths("a", "b", "c")).toEqual([590, 260, 350]);
      sim.release();
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15, 2);
      expect(widths("a", "b", "c")).toEqual([620, 230, 350]);
    });

    // The stretched slot is not the tile's share: written beside the others' shares
    // it scaled them all, and moved both edges by up to 23 px at the first event
    it("a slot stretched by a known minimum moves no other tile", () => {
      const third = { share: 1 / 3 };
      const wide = { ...third, min: { width: 500 }, hinted: true };
      const con =
        typeof holder === "string" ? win("a", wide) : { ...withA(holder, wide), ...third };
      start(split("HSPLIT", con, win("b", third), win("c", third)));
      expect(widths("a", "b", "c")).toEqual([500, 350, 350]);
      sim.grab("a", GrabOp.RESIZING_E);
      for (const dw of [1, 2, 20]) {
        sim.drag({ dw });
        expect(widths("a", "b", "c")).toEqual([500 + dw, 350 - dw, 350]);
      }
    });

    it("steps over a float and a minimized window", () => {
      const over = [win("f", { float: true }), win("m", { minimized: true })];
      start(split("HSPLIT", holder, ...over, "b", "c"));
      sim.grab("a", GrabOp.RESIZING_E);
      sim.drag({ dw: 90 }, 3);
      expect(widths("a", "b", "c")).toEqual([490, 310, 400]);
      expect(sim.nodes.f.percent).toBe(0);
      expect(sim.nodes.m.percent).toBe(0);
      sim.release();
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15, 2);
      expect(widths("a", "b", "c")).toEqual([520, 280, 400]);
    });

    it("an edge with no neighbour resizes nothing", () => {
      start(split("HSPLIT", holder, "b", "c"));
      sim.grab("a", GrabOp.RESIZING_W);
      sim.drag({ dw: 90 }, 2);
      expect(widths("a", "b", "c")).toEqual([400, 400, 400]);
    });

    it.each(["SE", "NE"])("a %s corner drag resizes the axis that has a neighbour", (corner) => {
      start(split("HSPLIT", holder, "b", "c"));
      sim.grab("a", GrabOp[`RESIZING_${corner}`]);
      const { x, y } = sim.meta("a").get_frame_rect();
      sim.drag({ dw: 90, dh: 0 }, 3);
      expect(widths("a", "b", "c")).toEqual([490, 310, 400]);
      // The edges not dragged stay where they were
      expect(sim.meta("a").get_frame_rect()).toMatchObject({ x, y });
    });
  });

  describe.each(HOLDERS)("%s, an app that does not fill its slot", (_name, holder) => {
    it.each([
      ["larger than its slot", { min: { width: 500 } }],
      ["smaller than its slot", { short: 5 }],
    ])("a held key keeps its step when the app draws %s", (_fit, options) => {
      start(split("HSPLIT", withA(holder, options), "b", "c"));
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15);
      const [first] = widths("a");
      const grown = [1, 2, 3].map(() => {
        sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15);
        return widths("a")[0] - first;
      });
      grown.forEach((px, i) => expect(Math.abs(px - 15 * (i + 1))).toBeLessThanOrEqual(1));
    });

    it("a held key keeps its step while the app has yet to draw the last one", () => {
      start(split("HSPLIT", withA(holder, {}), "b", "c"));
      sim.meta("a").move_resize_frame = () => {};
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15, 4);
      expect(widths("a", "b", "c")).toEqual([460, 340, 400]);
    });

    it("a held key keeps its step for an app that gets no gaps", () => {
      const waydroid = { wmClass: "waydroid.app" };
      start(split("HSPLIT", withA(holder, waydroid), "b", "c"), { gap: 10 });
      const [before] = widths("a");
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15, 1);
      expect(widths("a")).toEqual([before + 15]);
      sim.keys("a", GrabOp.KEYBOARD_RESIZING_E, 15, 1);
      expect(widths("a")).toEqual([before + 30]);
    });

    it.each([
      ["larger", { min: { width: 500 } }],
      ["smaller", { short: 5 }],
    ])("a pointer resize moves only the dragged edge when the app draws %s", (_fit, options) => {
      start(split("HSPLIT", withA(holder, options), "b", "c"));
      sim.grab("a", GrabOp.RESIZING_E);
      sim.drag({});
      expect(widths("a", "b", "c")).toEqual([400, 400, 400]);
      sim.drag({ dw: 90 }, 3);
      expect(widths("a", "b", "c")).toEqual([490, 310, 400]);
    });
  });

  it.each([
    ["SW", ["b", "a"], [350, 850]],
    ["SE", ["a", "b"], [850, 350]],
  ])("a %s corner drag resizes both axes, each in its own split", (corner, order, expected) => {
    const column = split("VSPLIT", "a", "y");
    start(split("HSPLIT", ...order.map((n) => (n === "a" ? column : n))));
    sim.grab("a", GrabOp[`RESIZING_${corner}`]);
    sim.drag({ dw: 250, dh: 100 }, 4);
    expect(widths(...order)).toEqual(expected);
    expect(heights("a", "y")).toEqual([550, 350]);
  });

  it("a corner drag of a tab resizes the group on one axis, its container on the other", () => {
    start(split("HSPLIT", split("VSPLIT", split("TABBED", "a", "x"), "y"), "b"));
    const [group, y] = [sim.nodes.a.parentNode, sim.nodes.y];
    sim.grab("a", GrabOp.RESIZING_SE);
    sim.drag({ dw: 100, dh: 50 }, 3);
    expect(widths("a", "b")).toEqual([700, 500]);
    expect([group.rect.height, y.rect.height].map(Math.round)).toEqual([500, 400]);
  });

  it("a resize of a container's edge keeps the siblings inside it", () => {
    start(split("HSPLIT", split("HSPLIT", "x", "a"), "b", "c"));
    sim.grab("a", GrabOp.RESIZING_E);
    sim.drag({ dw: 90 }, 3);
    expect(widths("x", "a", "b", "c")).toEqual([200, 290, 310, 400]);
  });

  it("resizes past a group, in the split that holds it", () => {
    start(split("HSPLIT", split("TABBED", split("HSPLIT", "x", "a"), "t"), "b", "c"));
    sim.grab("a", GrabOp.RESIZING_E);
    sim.drag({ dw: 90 }, 3);
    expect(widths("x", "a", "b", "c")).toEqual([200, 290, 310, 400]);
  });

  it("a tab of a group in a group resizes the outer group", () => {
    start(split("HSPLIT", split("TABBED", split("STACKED", "a", "x"), "t"), "b", "c"));
    sim.grab("a", GrabOp.RESIZING_E);
    sim.drag({ dw: 90 }, 3);
    expect(widths("a", "b", "c")).toEqual([490, 310, 400]);
  });

  it("a held key on a middle tile leaves the tiles beyond the edge alone", () => {
    sim = createResizeSim(split("HSPLIT", "a", "b", "c", "d"), { gap: 16 });
    const first = sim.slots("width", "a", "d");
    for (let hold = 0; hold < 4; hold++) {
      sim.keys("b", GrabOp.KEYBOARD_RESIZING_E, 5, 20);
      sim.wm.grab.keyTimeout();
      sim.keys("b", GrabOp.KEYBOARD_RESIZING_E, -5, 20);
      sim.wm.grab.keyTimeout();
    }
    expect(sim.slots("width", "a", "d")).toEqual(first);
  });
});
