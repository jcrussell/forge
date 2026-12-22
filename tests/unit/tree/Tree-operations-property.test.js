import { describe, it, expect, vi, afterEach } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  createContainerNode,
  getWorkspaceAndMonitor,
  setPointer,
  holdDrag,
} from "../../mocks/helpers/index.js";
import { MotionDirection } from "../../mocks/gnome/Meta.js";

/**
 * Seeded sequences of the operations that change the tree, each checked
 * against verifyIntegrity after every step (forge-l1qb.6).
 *
 * Each seed builds one or two monitors with a few windows and runs 40 steps
 * drawn from: add a window (on a monitor, in a container or after a window),
 * close one, move it in each direction, swap it, the Split, LayoutToggle,
 * stacked and tabbed commands, float or minimize it, drop it on another window
 * (a tile, or one that floated before the drop) at a random zone, grow or shrink it, and toggle monocle. The window
 * manager's own methods run; render is stubbed, so cleanTree never tidies up
 * after a step: each step must
 * leave the tree valid by itself (no empty container, no container chain,
 * every monitor in place, the shares of each split following the share rule),
 * and no step but a close takes a window node out of the tree.
 *
 * A violation that has a bead is tolerated by that bead's entry in KNOWN: the
 * session ends there. Each entry must still be hit, so the fix that closes the
 * bead removes its entry.
 */
const SEED_COUNT = 500;
const STEPS = 40;
const MAX_WINDOWS = 8;

/** @type {{bead: string, step: string, rule: string}[]} */
const KNOWN = [];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const DIRECTIONS = {
  moveLeft: MotionDirection.LEFT,
  moveRight: MotionDirection.RIGHT,
  moveUp: MotionDirection.UP,
  moveDown: MotionDirection.DOWN,
};
const SIZE = { width: 1920, height: 1080 };
const FLOAT = WINDOW_MODES.FLOAT;

function runSession(seed, hits) {
  const rng = mulberry32(seed);
  const monitorCount = rng() < 0.4 ? 2 : 1;
  const ctx = createWindowManagerFixture({
    globals: { display: { monitorCount } },
    settings: {
      "dnd-center-layout": pick(rng, ["swap", "stacked", "tabbed"]),
      "auto-exit-tabbed": rng() < 0.7,
      "auto-reorient-on-close": rng() < 0.3,
    },
  });
  const { tree, windowManager: wm, display } = ctx;
  const workspace = ctx.workspaces[0];
  vi.spyOn(wm, "renderTree").mockImplementation(() => {});
  const failures = [];
  const midDrag = [];
  let created = 0;

  const monitors = () => tree.workspaceNode(workspace).childNodes;
  const windows = () => tree.getNodeByType(NODE_TYPES.WINDOW);
  const tiles = () => windows().filter((w) => w.isTile() && !w.nodeValue.minimized);
  const focus = (node) => display.get_focus_window.mockReturnValue(node.nodeValue);
  const command = (name, extra = {}) => wm.command({ name, ...extra });
  // The monitor the tree has a window on, which is the one it reports
  const monitorOf = (metaWindow) =>
    monitors().indexOf(tree.findAncestorMonitor(tree.findNode(metaWindow)));

  function addWindow(parent) {
    const metaWindow = createMockWindow({ id: `s${seed}-w${++created}`, workspace });
    metaWindow.get_monitor = () => monitorOf(metaWindow);
    workspace._windows.push(metaWindow);
    // As trackWindow and the render's processFloats do: a new window floats
    // until its mode is decided, then tiles and takes its share
    const node = tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, metaWindow, FLOAT);
    node.mode = WINDOW_MODES.TILE;
    tree.settle(node.parentNode);
    const index = Math.max(0, monitorOf(metaWindow));
    metaWindow.move_resize_frame(false, index * SIZE.width, 0, SIZE.width, SIZE.height);
    // Where a render would have laid it out
    node.rect = { x: index * SIZE.width, y: 0, ...SIZE };
    return node;
  }

  /**
   * Drag `node` onto another window and drop it at a random zone. The drag
   * finds a tile, but the target may float before the drop.
   */
  function drop(node) {
    const targets = windows().filter((t) => t !== node);
    if (!node.isTile() || node.nodeValue.minimized || targets.length === 0) return;
    const target = pick(rng, targets);
    const rect = target.nodeValue.get_frame_rect();
    const [fx, fy] = pick(rng, [
      [0.5, 0.5],
      [0.05, 0.5],
      [0.95, 0.5],
      [0.5, 0.05],
      [0.5, 0.95],
    ]);
    holdDrag(wm, node, target);
    // Mid-drag the tree holds too: a forced render checks it (forge-00rh)
    midDrag.push(...tree.verifyIntegrity().map((v) => `mid-drag ${v.rule}`));
    setPointer(rect.x + rect.width * fx, rect.y + rect.height * fy);
    wm.moveWindowToPointer(node, false);
    // As the grab's end does
    wm.grab.release();
  }

  const steps = {
    add: () => {
      if (windows().length >= MAX_WINDOWS) return;
      const containers = [...monitors(), ...tree.getNodeByType(NODE_TYPES.CON)];
      addWindow(pick(rng, [...containers, ...windows()]));
    },
    close: (node) => tree.removeNode(node),
    ...Object.fromEntries(
      Object.entries(DIRECTIONS).map(([name, direction]) => [
        name,
        (node) => tree.move(node, direction),
      ])
    ),
    swap: (node) => tree.swap(node, pick(rng, Object.values(DIRECTIONS))),
    split: (node) => {
      focus(node);
      command("Split", { orientation: pick(rng, ["horizontal", "vertical"]) });
    },
    layoutToggle: (node) => {
      focus(node);
      command("LayoutToggle");
    },
    stacked: (node) => {
      focus(node);
      command("LayoutStackedToggle");
    },
    tabbed: (node) => {
      focus(node);
      command("LayoutTabbedToggle");
    },
    // As the render's processFloats does: a float gives up its share, a
    // window that tiles again takes one
    float: (node) => {
      node.mode = node.isTile() ? WINDOW_MODES.FLOAT : WINDOW_MODES.TILE;
      tree.settle(node.parentNode);
    },
    minimize: (node) => {
      const metaWindow = node.nodeValue;
      metaWindow.minimized = !metaWindow.minimized;
      wm._onMinimizeChange(metaWindow.minimized ? "minimize" : "unminimize", { metaWindow });
    },
    drop,
    // A keyboard resize: the shares stop being an even split
    expand: (node) => {
      focus(node);
      wm.expand(pick(rng, [-120, -40, 40, 120]));
    },
    monocle: (node) => {
      focus(node);
      wm.toggleWorkspaceMonocle();
    },
  };
  const names = Object.keys(steps);

  try {
    // Where a render would have laid the monitors out (a resize reads them)
    monitors().forEach((m, i) => (m.rect = { x: i * SIZE.width, y: 0, ...SIZE }));
    for (let i = 0; i < 3; i++) addWindow(pick(rng, monitors()));
    for (let step = 0; step < STEPS && failures.length === 0; step++) {
      const name = pick(rng, names);
      const node = windows().length > 0 ? pick(rng, windows()) : null;
      if (!node && name !== "add") continue;
      const kept = windows().filter((w) => !(name === "close" && w === node));
      steps[name](node);

      // No step but a close takes a window out of the tree
      const lost = kept.filter((w) => !tree.contains(w) || tree.findNode(w.nodeValue) !== w);
      const rules = [
        ...new Set([...midDrag.splice(0), ...tree.verifyIntegrity().map((v) => v.rule)]),
        ...(lost.length > 0 ? ["lost-window"] : []),
      ];
      if (rules.length === 0) continue;
      const known = rules.map((rule) => KNOWN.find((k) => k.step === name && k.rule === rule));
      if (known.every(Boolean)) {
        known.forEach((k) => hits.add(k));
        break;
      }
      failures.push(`seed ${seed} step ${step} ${name}: ${rules}`);
    }
  } finally {
    wm.timers.clearAll();
    ctx.cleanup();
  }
  return failures;
}

describe("seeded operation sequences keep the tree valid without cleanTree", () => {
  it(`holds for ${SEED_COUNT} sessions`, () => {
    const failures = [];
    const hits = new Set();
    for (let seed = 1; seed <= SEED_COUNT && failures.length < 10; seed++) {
      failures.push(...runSession(seed, hits));
    }
    expect(failures).toEqual([]);
    // A fixed bead's entry goes
    expect(KNOWN.filter((k) => !hits.has(k))).toEqual([]);
  });
});

/**
 * A split in a group of only it that becomes a group makes a group in a group
 * (forge-90vk): the outer group takes the inner one's layout, as render's
 * cleanTree used to do afterwards. The sessions above reach these only past
 * 500 seeds.
 */
describe("a split made a group in a group of one", () => {
  let ctx;
  let group;

  /** A stacked group whose only child is a split of two windows. */
  function groupOverSplit() {
    ctx = createWindowManagerFixture({ settings: { "dnd-center-layout": "stacked" } });
    vi.spyOn(ctx.windowManager, "renderTree").mockImplementation(() => {});
    const { monitor } = getWorkspaceAndMonitor(ctx);
    group = createContainerNode(monitor, LAYOUT_TYPES.STACKED);
    const split = createContainerNode(group, LAYOUT_TYPES.HSPLIT);
    return [1, 2].map((id) => {
      const metaWindow = createMockWindow({ id, workspace: ctx.workspaces[0] });
      metaWindow.move_resize_frame(false, 0, 0, SIZE.width, SIZE.height);
      const node = ctx.tree.createNode(split.nodeValue, NODE_TYPES.WINDOW, metaWindow);
      node.mode = WINDOW_MODES.TILE;
      return node;
    });
  }

  const rules = () => ctx.tree.verifyIntegrity().map((v) => v.rule);

  afterEach(() => ctx.cleanup());

  it("the tabbed toggle makes the outer group tabbed", () => {
    const [a, b] = groupOverSplit();
    ctx.display.get_focus_window.mockReturnValue(a.nodeValue);
    expect(rules()).toEqual([]);

    ctx.windowManager.command({ name: "LayoutTabbedToggle" });

    expect(rules()).toEqual([]);
    expect(group.layout).toBe(LAYOUT_TYPES.TABBED);
    expect(group.childNodes).toEqual([a, b]);
    expect(ctx.tree.attachNode).toBe(group);
  });

  it("a center drop makes the outer group the drop's layout", () => {
    const [a, b] = groupOverSplit();
    group.layout = LAYOUT_TYPES.TABBED;
    expect(rules()).toEqual([]);

    holdDrag(ctx.windowManager, b, a);
    setPointer(SIZE.width / 2, SIZE.height / 2);
    ctx.windowManager.moveWindowToPointer(b, false);

    expect(rules()).toEqual([]);
    expect(group.layout).toBe(LAYOUT_TYPES.STACKED);
    expect(group.childNodes).toEqual([a, b]);
  });
});

/**
 * Turning a group mode off makes its groups splits, and turning it back on
 * makes them groups again: a group over a split becomes a split over a split,
 * and a group over a split that was a group a group over a group. The outer
 * container takes the inner one's layout (forge-90vk).
 */
describe("a group mode turned off and on again with a group over a split", () => {
  let ctx;
  let group;
  let split;
  let windows;

  afterEach(() => ctx.cleanup());

  function tabbedOverSplit() {
    ctx = createWindowManagerFixture();
    vi.spyOn(ctx.windowManager, "renderTree").mockImplementation(() => {});
    const { monitor } = getWorkspaceAndMonitor(ctx);
    group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    split = createContainerNode(group, LAYOUT_TYPES.HSPLIT);
    windows = [1, 2].map((id) => {
      const metaWindow = createMockWindow({ id, workspace: ctx.workspaces[0] });
      const node = ctx.tree.createNode(split.nodeValue, NODE_TYPES.WINDOW, metaWindow);
      node.mode = WINDOW_MODES.TILE;
      return node;
    });
  }

  const tabbedMode = (on) => {
    ctx.settings.set_boolean("tabbed-tiling-mode-enabled", on);
    ctx.windowManager._handleLayoutModeToggle("tabbed-tiling-mode-enabled", LAYOUT_TYPES.TABBED);
  };
  const rules = () => ctx.tree.verifyIntegrity().map((v) => v.rule);

  it("off leaves one split", () => {
    tabbedOverSplit();
    expect(rules()).toEqual([]);

    tabbedMode(false);

    expect(rules()).toEqual([]);
    expect(group.layout).toBe(LAYOUT_TYPES.HSPLIT);
    expect(group.childNodes).toEqual(windows);
  });

  it("on again leaves one group", () => {
    tabbedOverSplit();
    group.layout = LAYOUT_TYPES.STACKED;
    // A tabbed group the mode turned off
    split.prevLayout = LAYOUT_TYPES.TABBED;
    expect(rules()).toEqual([]);

    tabbedMode(true);

    expect(rules()).toEqual([]);
    expect(group.layout).toBe(LAYOUT_TYPES.TABBED);
    expect(group.childNodes).toEqual(windows);
  });
});
