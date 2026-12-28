import { describe, it, expect, vi } from "vitest";
import GLib from "gi://GLib";
import { WINDOW_MODES } from "../../../lib/extension/window.js";
import { GRAB_STATES } from "../../../lib/extension/grab.js";
import { NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createMockWindow,
  setPointer,
} from "../../mocks/helpers/index.js";
import { GrabOp } from "../../mocks/gnome/Meta.js";
import { Bin } from "../../mocks/gnome/St.js";

/**
 * WindowManager grab-sequence fuzzer
 *
 * Seeded sessions over Forge's grab handling. Each seed builds a tree (some
 * windows grouped, some floating) and replays a random run of the events a
 * grab sees, through the real handlers in window.js:
 *  - begin and end of a pointer grab (move or resize, of a tile or a float),
 *    an end that Escape cancelled (the frame back where it began), and a begin
 *    whose end never came;
 *  - motion (updateMetaPositionSize), keyboard resizes (resize()) and the
 *    keyboard resize's debounced end (keyTimeout);
 *  - a maximize of the focused window, a window going away or (un)minimizing,
 *    focus moving off the grabbed window, a tree reload, tiling turned off and on, and disable.
 * The session then lets go as Mutter would (the pending grab ends, the pending
 * keyboard resize times out) and checks:
 *  - no grab is held and the render is not frozen;
 *  - no node keeps anything of a grab;
 *  - no drop preview is left on screen;
 *  - move() places every window.
 * A reload during a tile drag must also leave the render running at once: the
 * reload's tree has no dragged node (forge-pqmm).
 * A failing seed is printed so the session replays.
 */

// Small deterministic PRNG (no deps). One seed -> one replayable session.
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
const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));

const SEEDS = Array.from({ length: 64 }, (_, i) => 0x5eed_0000 + i * 0x9e37);
const STEPS = 10;
const EVENTS = [
  "begin",
  "begin",
  "motion",
  "motion",
  "motion",
  "end",
  "end",
  "escape",
  "keyResize",
  "keyResize",
  "keyTimeout",
  "maximized",
  "gone",
  "minimize",
  "blur",
  "reload",
  "tiling",
  "disable",
];
const POINTER_OPS = [
  GrabOp.MOVING,
  GrabOp.MOVING_UNCONSTRAINED,
  GrabOp.RESIZING_E,
  GrabOp.RESIZING_W,
  GrabOp.RESIZING_S,
  GrabOp.RESIZING_SE,
];
const KEY_OPS = [
  GrabOp.KEYBOARD_RESIZING_E,
  GrabOp.KEYBOARD_RESIZING_W,
  GrabOp.KEYBOARD_RESIZING_N,
  GrabOp.KEYBOARD_RESIZING_S,
];
const MOVE_OPS = new Set([GrabOp.MOVING, GrabOp.MOVING_UNCONSTRAINED]);

/** Every node of the tree, containers included */
function allNodes(tree) {
  const out = [];
  const walk = (node) => {
    out.push(node);
    node.childNodes.forEach(walk);
  };
  walk(tree);
  return out;
}

// What a grab keeps, besides its state: every field is back to null after a release.
const RECORD_FIELDS = [
  "window",
  "node",
  "op",
  "startFrame",
  "startPointer",
  "initRect",
  "pairInitRects",
  "startSizes",
  "laidOut",
  "still",
  "drawn",
  "preview",
  "target",
];
// What nodes kept of a grab before it was one record: nothing may set them again.
const NODE_GRAB_FIELDS = [
  "grabMode",
  "initGrabOp",
  "initRect",
  "pairInitRects",
  "grabLaidOut",
  "grabbedTabbedAncestors",
  "previewHint",
];

/** Whether the render is frozen for a grab (tiling off is not a freeze) */
function renderFrozen(wm) {
  return wm.renderFrozen;
}

/** What the window manager and the nodes still keep of a grab */
function grabResidue(wm, nodes) {
  const residue = [];
  if (wm.grab.state !== GRAB_STATES.IDLE) residue.push(`grab ${wm.grab.state}`);
  for (const field of RECORD_FIELDS) if (wm.grab[field]) residue.push(`grab.${field}`);
  if (renderFrozen(wm)) residue.push("render frozen");
  for (const node of nodes) {
    for (const field of NODE_GRAB_FIELDS) if (node[field]) residue.push(`${node}.${field}`);
  }
  if (wm._tree?.dragged) residue.push(`tree.dragged ${wm._tree.dragged}`);
  return residue;
}

/** The drop preview actor shown now */
function previewsOf(wm) {
  return wm.grab.preview ? [wm.grab.preview] : [];
}

function runSession(seed) {
  const rng = mulberry32(seed);
  const ctx = createWindowManagerFixture();
  const { tree, windowManager: wm, display } = ctx;
  const failures = [];
  const check = (msg, ok) => ok || failures.push(msg);

  // Timeouts run only when the session fires them; Timers removes the ones it clears.
  const pending = new Map();
  let nextId = 1;
  vi.spyOn(GLib, "timeout_add").mockImplementation((_priority, _ms, run) => {
    const id = nextId++;
    pending.set(id, run);
    return id;
  });
  vi.spyOn(GLib.Source, "remove").mockImplementation((id) => pending.delete(id));
  const fireTimeouts = () => {
    for (const [id, run] of [...pending]) {
      pending.delete(id);
      run();
    }
  };

  ctx.extension.keybindings = { allowDragDropTile: () => rng() < 0.7 };

  // The tree: a monitor layout, some windows in a group, some floating.
  const { monitor } = getWorkspaceAndMonitor(ctx);
  const workspace = ctx.workspaces[0];
  monitor.layout = pick(rng, [LAYOUT_TYPES.HSPLIT, LAYOUT_TYPES.VSPLIT]);
  let parent = monitor;
  const metas = [];
  const count = randInt(rng, 3, 5);
  for (let i = 0; i < count; i++) {
    if (i === 1 && rng() < 0.5) {
      parent = tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new Bin());
      parent.layout = pick(rng, [
        LAYOUT_TYPES.HSPLIT,
        LAYOUT_TYPES.VSPLIT,
        LAYOUT_TYPES.STACKED,
        LAYOUT_TYPES.TABBED,
      ]);
    }
    const metaWindow = createMockWindow({
      id: `s${seed}-w${i}`,
      workspace,
      rect: { x: i * 300, y: 0, width: 300, height: 600 },
    });
    const node = tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, metaWindow);
    node.mode = rng() < 0.2 ? WINDOW_MODES.FLOAT : WINDOW_MODES.TILE;
    metas.push(metaWindow);
  }
  // A reload tracks the windows Mutter lists
  display.get_tab_list.mockImplementation((_type, ws) =>
    metas.filter((w) => !ws || w.get_workspace() === ws)
  );
  wm.renderTree("fuzz-start");

  let held = null; // the pointer grab Mutter holds: {window, op, frame}
  let disabled = false;
  const seen = new Set();
  const focus = (w) => display.get_focus_window.mockReturnValue(w);
  const live = () => metas.filter((w) => tree.findNode(w));
  const at = (step, event) => `seed ${seed} step ${step} (${event})`;

  try {
    for (let step = 0; step < STEPS && !disabled && failures.length === 0; step++) {
      const event = pick(rng, EVENTS);
      const windows = live();
      const focused = display.get_focus_window();
      switch (event) {
        case "begin": {
          const window = pick(rng, windows);
          if (!window) break;
          const op = pick(rng, POINTER_OPS);
          focus(window);
          // A begin while a grab is held is a begin whose end never came
          const frame = window.get_frame_rect();
          held = { window, op, frame: { ...frame } };
          setPointer(frame.x + 10, frame.y + 10);
          wm._handleGrabOpBegin(display, window, op);
          break;
        }
        case "motion": {
          if (!held) break;
          const [x, y] = [randInt(rng, 0, 1900), randInt(rng, 0, 1060)];
          setPointer(x, y);
          const r = held.window.get_frame_rect();
          if (MOVE_OPS.has(held.op)) held.window.move_frame(true, x, y);
          else held.window.move_resize_frame(true, r.x, r.y, r.width + 20, r.height + 10);
          wm.updateMetaPositionSize(held.window, "fuzz-motion");
          break;
        }
        case "escape":
          // Mutter puts the frame back where the grab began, then ends it
          if (!held) break;
          held.window.move_resize_frame(
            false,
            held.frame.x,
            held.frame.y,
            held.frame.width,
            held.frame.height
          );
        // falls through
        case "end":
          if (!held) break;
          wm._handleGrabOpEnd(display, held.window, held.op);
          held = null;
          break;
        case "keyResize": {
          // Mutter holds the pointer grab, so no key resizes during one
          if (held) break;
          const window = rng() < 0.7 && focused ? focused : pick(rng, windows);
          if (!window) break;
          focus(window);
          wm.resize(pick(rng, KEY_OPS), pick(rng, [-30, 20, 40]));
          break;
        }
        case "keyTimeout":
          fireTimeouts();
          break;
        case "maximized": {
          const window = focused ?? pick(rng, windows);
          if (!window || !tree.findNode(window)) break;
          window.maximize();
          wm.updateMetaPositionSize(window, "fuzz-maximize");
          break;
        }
        case "gone": {
          const window = rng() < 0.6 && held ? held.window : pick(rng, windows);
          if (!window) break;
          metas.splice(metas.indexOf(window), 1);
          if (focused === window) focus(null);
          wm.windowDestroy(window.get_compositor_private());
          break;
        }
        case "minimize": {
          const window = rng() < 0.6 && held ? held.window : pick(rng, windows);
          if (!window) break;
          window.minimized = !window.minimized;
          wm._onMinimizeChange("fuzz-minimize", { metaWindow: window });
          // forge-f3oo: a minimized window is no dragged tile
          check(
            `${at(step, event)}: minimized tile still dragged`,
            !tree.dragged?.nodeValue.minimized
          );
          break;
        }
        case "blur":
          focus(rng() < 0.5 ? null : pick(rng, windows));
          break;
        case "reload":
          wm.reloadTree("fuzz-reload");
          // forge-pqmm: the reload's tree has no dragged node, so nothing may
          // hold the render frozen for one
          check(`${at(step, event)}: render frozen after a reload`, !renderFrozen(wm));
          break;
        case "tiling": {
          const on = ctx.settings.get_boolean("tiling-mode-enabled");
          ctx.settings.set_boolean("tiling-mode-enabled", !on);
          wm._onSettingsChanged("tiling-mode-enabled");
          break;
        }
        case "disable":
          wm.disable();
          disabled = true;
          break;
      }
      if (!disabled) previewsOf(wm).forEach((p) => seen.add(p));
    }

    // Let go as Mutter would: the held grab ends, the keyboard resize times out.
    if (!disabled && held) wm._handleGrabOpEnd(display, held.window, held.op);
    if (!disabled) fireTimeouts();
    const where = `seed ${seed} (settled)`;

    const residue = grabResidue(wm, disabled ? [] : allNodes(tree));
    check(`${where}: grab left behind: ${residue.join(", ")}`, residue.length === 0);
    for (const preview of seen) {
      check(`${where}: drop preview left on screen`, !global.window_group.contains(preview));
    }
    if (!disabled) {
      for (const window of live()) {
        const commit = vi.spyOn(window, "move_resize_frame");
        wm.move(window, { x: 5, y: 5, width: 200, height: 200 });
        check(`${where}: move() skips ${window.get_id()}`, commit.mock.calls.length > 0);
      }
    }
  } finally {
    vi.restoreAllMocks();
    ctx.cleanup();
  }
  return failures;
}

describe("WindowManager - grab-sequence fuzzer", () => {
  for (const seed of SEEDS) {
    it(`holds grab invariants for seed ${seed}`, () => {
      expect(runSession(seed)).toEqual([]);
    });
  }
});
