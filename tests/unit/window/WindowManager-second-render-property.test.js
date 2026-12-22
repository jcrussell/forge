import { describe, it, expect, vi } from "vitest";
import { LAYOUT_TYPES, NODE_TYPES, ORIENTATION_TYPES } from "../../../lib/extension/tree.js";
import { PIN } from "../../../lib/extension/pin.js";
import { windowState } from "../../../lib/extension/utils.js";
import { KEY_END } from "../../../lib/extension/grab.js";
import { WindowType, GrabOp, MaximizeFlags } from "../../mocks/gnome/Meta.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getMonitors,
} from "../../mocks/helpers/index.js";
import { mulberry32, pick, chance, randInt } from "../../mocks/helpers/random.js";
import { DIRECTIONS, recordWindowCalls } from "../../mocks/helpers/treeOperations.js";
import { createModelMutter } from "../../mocks/helpers/modelMutter.js";

/**
 * A second render, right after one, finds nothing to do. Seeded sessions of
 * random operations render after every step and then render again: the second
 * render must leave the tree as it was (type, window, layout, mode, percent,
 * shown window, rect, renderRect), keep every title bar actor, and make no
 * call that acts on a window (move, raise, lower, make_above, maximize,
 * focus...). Every render must also start from a tree verifyIntegrity accepts.
 *
 * Besides the tree operations, windows open, close and change as Mutter
 * notifies: title, class, type, parent, Always on Top, fullscreen, minimize,
 * workspace and monitor. A window is dragged, resized by key and snapped, and
 * the rules, the places that do not tile and tiling itself change through
 * their settings.
 *
 * With `frames`, the windows also answer as Mutter's do (modelMutter.js): a
 * move lands from inside the call ("sync") or later, in a seeded order
 * ("async"), no smaller than the window's minimum size, and the handlers hear
 * of it. Then, once nothing is owed, every tile is on its slot as well.
 *
 * KNOWN lists the calls of a second render that are faults in lib, not yet
 * fixed: the sessions leave them out. Each entry has the steps that meet it,
 * and a test that fails once they no longer do, so the fix removes the entry.
 */
const SEED_COUNT = 100;
const FRAMES_SEED_COUNT = 40;
const STEPS = 30;
const MAX_WINDOWS = 8;
// Seconds of work: past vitest's 5 s on a loaded machine
const TIMEOUT_MS = 60000;

/**
 * `covers`: whether the entry explains the call `metaWindow[method](...args)`,
 * given how things stood `before` the render (session.standing).
 * `options`, `meet`: a session, and the steps after which a second render makes
 * such a call.
 * @type {{name: string, covers: (call: Object) => boolean, options: Object, meet: (session: Object) => void}[]}
 */
const KNOWN = [
  {
    // processFloats pins a float lowered for a fullscreen window again
    // (pin.js: float, DEMOTED to FORGE) and the fullscreen reconcile lowers it
    // again, on every pass; its notify::above asks for the next pass
    name: "a float lowered for a fullscreen window is pinned and lowered again (forge-5ejd)",
    covers: ({ metaWindow, method, before }) =>
      ["make_above", "unmake_above", "lower"].includes(method) &&
      before.lowered.has(metaWindow) &&
      windowState(metaWindow).pin === PIN.DEMOTED,
    options: { settings: { "float-always-on-top-enabled": true } },
    meet: ({ open, mutter }) => {
      const tile = open();
      open({ allows_resize: false });
      mutter.setFullscreen(tile, true);
    },
  },
  {
    // Mutter tells a minimum size only from 50 (Compat.getMinFrameSize), and
    // the mocks are an older one: move() cannot know the frame is as small as it gets
    name: "a window larger than its slot is asked for the same slot",
    covers: ({ metaWindow, method, args: [, , , width, height] }) => {
      const [, minWidth, minHeight] = metaWindow.get_min_size();
      return method === "move_resize_frame" && (width < minWidth || height < minHeight);
    },
    options: { frames: "sync" },
    meet: ({ open }) => {
      open();
      open({ size_hints: { min_width: 1200, min_height: 500 } });
    },
  },
  {
    // _placeDialog moves a dialog that covers a tile other than its parent, and
    // move() unmaximizes. A second render does it only where the maximize asked
    // for none: with forge-lmp9 fixed, the steps no longer meet this one either.
    name: "a dialog the user maximized is unmaximized (forge-hy5q)",
    covers: ({ metaWindow, method, before }) =>
      metaWindow.get_transient_for() !== null &&
      before.maximized.has(metaWindow) &&
      ["move_resize_frame", "unmaximize", "set_unmaximize_flags"].includes(method),
    options: { frames: "async" },
    meet: (session) => {
      const { dialog } = openDialogBesideTile(session);
      session.focus(dialog);
      dialog.maximize();
    },
  },
  {
    // updateMetaPositionSize asks for no render while the focused window is maximized
    name: "a dialog is placed one render late while the focused window is maximized (forge-lmp9)",
    covers: ({ metaWindow, method, before }) =>
      metaWindow.get_transient_for() !== null &&
      !before.maximized.has(metaWindow) &&
      before.focusMaximized &&
      method === "move_resize_frame",
    options: { frames: "async" },
    meet: (session) => {
      const { tile, dialog } = openDialogBesideTile(session);
      session.focus(tile);
      tile.maximize();
      // Its app makes the dialog wide enough to cover the tile
      const { x, y, height } = dialog.get_frame_rect();
      dialog.move_resize_frame(false, x, y, 1200, height);
    },
  },
  {
    // shownOnTop and _raiseShownMember take any stacking order as reachable, but
    // a hidden member stays above its parent, shown by the group or raised again
    // over what it shows, and one the user pinned above every unpinned window
    name: "a group raises its shown window under a member Mutter keeps above it (forge-305e)",
    covers: ({ metaWindow, method, before }) =>
      method === "raise" && before.raisedInVain.has(metaWindow),
    options: {},
    meet: ({ open, wm, tree, focus }) => {
      const parent = open();
      const dialog = open({ transient_for: parent, window_type: WindowType.DIALOG });
      focus(dialog);
      wm.command({ name: "FloatToggle" });
      tree.findNode(dialog).parentNode.layout = LAYOUT_TYPES.TABBED;
      focus(parent);
    },
  },
];

/** Two tiles, and a dialog over the first, its parent. */
function openDialogBesideTile({ open, checkSecondRender }) {
  const parent = open();
  const tile = open();
  const dialog = open({
    transient_for: parent,
    window_type: WindowType.DIALOG,
    rect: { x: 280, y: 390, width: 400, height: 300 },
  });
  checkSecondRender();
  return { tile, dialog };
}

// The end of a keyboard resize is a step of its own, and the hover poll never ends
const NOT_RUN = new Set([KEY_END, "pointer-focus"]);

const rectOf = (r) => (r ? [r.x, r.y, r.width, r.height] : null);

/**
 * A window manager in a model Mutter, and what a session does with it.
 * @param {Object} options
 * @param {string} options.name - says which session a failure is of
 * @param {null|"sync"|"async"} [options.frames]
 * @param {number} [options.seed] - the order the apps commit in
 */
function createSession({ name, frames = null, seed = 1, monitorCount = 1, settings: initial }) {
  const ctx = createWindowManagerFixture({
    globals: { display: { monitorCount }, workspaceManager: { workspaceCount: 2 } },
    settings: initial,
  });
  const { tree, windowManager: wm, display, settings } = ctx;
  wm._bindSignals();
  // Its own PRNG, so a seed's steps are the same however the frames are reported
  const commitOrder = mulberry32(seed + 7919);
  const mutter = createModelMutter({ ctx, wm, frames, commitOrder });
  const calls = [];
  const labels = new Map();
  const failures = [];
  // The KNOWN entries a second render met
  const met = new Set();
  // The step under way, for the messages
  const step = { index: -1, at: "setup" };
  const fail = (check, detail) =>
    failures.push(`${name} step ${step.index} ${step.at}: ${check} ${detail}`);

  const windows = () => tree.getNodeByType(NODE_TYPES.WINDOW);
  const focus = (metaWindow) => {
    display.get_focus_window.mockReturnValue(metaWindow);
    metaWindow.emit("focus", metaWindow);
  };
  // The work the handlers put off with a timeout, which the mock GLib never runs
  const pending = new Map();
  vi.spyOn(wm.timers, "timeout").mockImplementation((key, _delayMs, callback) => {
    pending.delete(key);
    pending.set(key, callback);
  });
  const clearTimer = wm.timers.clear.bind(wm.timers);
  vi.spyOn(wm.timers, "clear").mockImplementation((key) => {
    pending.delete(key);
    clearTimer(key);
  });
  const runTimeouts = () => {
    for (let n = 0; n < 100; n++) {
      const next = [...pending].find(([key]) => !NOT_RUN.has(key));
      if (!next) return;
      const [key, callback] = next;
      pending.delete(key);
      if (callback() === true && !pending.has(key)) pending.set(key, callback);
    }
    fail("timeouts did not settle", [...pending.keys()].join(", "));
  };

  /** A new window maps on the monitor of `parent` and attaches there. */
  function open(params = {}, parent = getMonitors(ctx)[0]) {
    const id = `w${labels.size + 1}`;
    const monitor = Math.max(0, getMonitors(ctx).indexOf(tree.findAncestorMonitor(parent)));
    const [workspace] = ctx.workspaces;
    const metaWindow = createMockWindow({ id, title: id, workspace, monitor, ...params });
    labels.set(metaWindow, id);
    mutter.manage(metaWindow);
    recordWindowCalls(metaWindow, metaWindow, calls);
    workspace._windows.push(metaWindow);
    display.get_current_monitor.mockReturnValue(monitor);
    tree.attachNode = parent;
    mutter.map(metaWindow);
    return metaWindow;
  }

  // What a render may change: the tree, as plain data
  const snapshot = (node) => ({
    type: node.nodeType,
    window: node.isWindow() ? labels.get(node.nodeValue) : undefined,
    layout: node.layout,
    mode: node.mode,
    percent: node.percent,
    shown: labels.get(node.lastTabFocus),
    rect: rectOf(node.rect),
    renderRect: rectOf(node.renderRect),
    children: node.childNodes.map(snapshot),
  });
  const titleBars = () =>
    [...windows(), ...tree.getNodeByType(NODE_TYPES.CON)].flatMap((n) => [n.tab, n.decoration]);

  const checkTree = (when) => {
    const violations = tree.verifyIntegrity();
    if (violations.length > 0)
      fail(`invalid ${when}`, violations.map((v) => `${v.rule} @ ${v.node}`).join("; "));
  };
  const renderTree = tree.render.bind(tree);
  tree.render = (from) => {
    checkTree("before a render");
    return renderTree(from);
  };
  const render = () => wm.renderTree("second-render");

  // Every tile is where the layout put it, no smaller than its minimum
  const checkPlaces = () => {
    if (!settings.get_boolean("tiling-mode-enabled")) return;
    for (const w of windows()) {
      const metaWindow = w.nodeValue;
      if (!w.isTile() || !w.renderRect || metaWindow.minimized || metaWindow.is_fullscreen())
        continue;
      if (metaWindow.get_maximize_flags() !== 0) continue;
      const [, minWidth, minHeight] = metaWindow.get_min_size();
      const { x, y, width, height } = w.renderRect;
      const want = [x, y, Math.max(width, minWidth), Math.max(height, minHeight)];
      const frame = rectOf(metaWindow.get_frame_rect());
      if (String(frame) !== String(want))
        fail("off its tile", `${labels.get(metaWindow)} at ${frame}, wants ${want}`);
    }
  };

  /**
   * What _raiseShownMember raises for a group in vain: the windows from the
   * lowest it shows up, where Mutter keeps a hidden member above one of them.
   */
  const raisedInVain = () => {
    const groups = [LAYOUT_TYPES.STACKED, LAYOUT_TYPES.TABBED].flatMap((layout) =>
      tree.getNodeByLayout(layout)
    );
    return groups.flatMap((group) => {
      const shown = tree.shownWindows(group).map((w) => w.nodeValue);
      const tiles = tree.visibleTiles(group).map((w) => w.nodeValue);
      const hidden = tiles.filter((w) => !shown.includes(w));
      if (hidden.length === 0) return [];
      const stack = display.sort_windows_by_stacking(shown[0].get_workspace().list_windows());
      const raised = stack
        .slice(stack.findIndex((w) => shown.includes(w)))
        .filter((w) => !hidden.includes(w));
      const inVain = hidden.some((h) => raised.some((w) => mutter.keepsAbove(h, w)));
      return inVain ? raised : [];
    });
  };

  /** What KNOWN asks about the state a render starts from. */
  const standing = () => {
    const all = windows();
    const monitorOf = (node) => wm._monitorIndexOfNode(node);
    const fullscreen = all.filter((w) => w.nodeValue.is_fullscreen()).map(monitorOf);
    const metaWindowsWhere = (test) => new Set(all.filter(test).map((w) => w.nodeValue));
    return {
      maximized: metaWindowsWhere((w) => w.nodeValue.get_maximize_flags() !== 0),
      focusMaximized: display.get_focus_window()?.get_maximize_flags() > 0,
      lowered: metaWindowsWhere((w) => w.isFloat() && fullscreen.includes(monitorOf(w))),
      raisedInVain: new Set(raisedInVain()),
    };
  };

  /** Render, and check that a second render finds nothing to do. */
  function checkSecondRender() {
    runTimeouts();
    render();
    if (frames) {
      if (!mutter.settle()) fail("frames did not settle", "");
      runTimeouts();
      mutter.settle();
      checkTree("once the frames settled");
      checkPlaces();
    }

    const tree1 = JSON.stringify(snapshot(tree));
    const titleBars1 = titleBars();
    const before = standing();
    calls.length = 0;
    render();
    const tree2 = JSON.stringify(snapshot(tree));
    const titleBars2 = titleBars();
    if (tree1 !== tree2) fail("changed the tree", `\n${tree1}\n${tree2}`);
    const unexplained = calls.filter(([metaWindow, method, ...args]) => {
      const known = KNOWN.find((k) => k.covers({ metaWindow, method, args, before }));
      if (known) met.add(known);
      return !known;
    });
    if (unexplained.length > 0)
      fail("called", unexplained.map(([w, ...call]) => [labels.get(w), ...call]).join("; "));
    if (titleBars1.some((actor, i) => actor !== titleBars2[i])) fail("changed a title bar", "");
    mutter.settle();
  }

  function close() {
    // Also lets go of what the signal tracker holds of this session
    wm.disable();
    ctx.cleanup();
    // vitest keeps every mock with its calls: about 2 MB a session
    vi.clearAllMocks();
  }

  return {
    ...{ ctx, tree, wm, mutter, failures, met, step },
    ...{ windows, focus, open, runTimeouts, render, checkSecondRender, close },
  };
}

/** @returns {string[]} the failures of the seeded session */
function runSession(seed, frames) {
  const rng = mulberry32(seed);
  const session = createSession({
    name: `seed ${seed}`,
    frames,
    seed,
    monitorCount: chance(rng, 0.3) ? 2 : 1,
    settings: {
      "auto-exit-tabbed": chance(rng, 0.7),
      "float-always-on-top-enabled": chance(rng, 0.3),
      "showtab-decoration-enabled": chance(rng, 0.8),
    },
  });
  const { ctx, tree, wm, mutter, windows, runTimeouts, render } = session;
  const { display, settings } = ctx;
  // A title rule, and a class rule the rules step turns on and off
  const titleRule = { wmTitle: "float-me", mode: "float" };
  const classRule = { wmClass: "AppB", mode: "float" };
  ctx.configMgr.windowProps = { overrides: [titleRule] };
  wm.reloadWindowOverrides(false);

  let created = 0;

  const setting = (key, value) => {
    if (typeof value === "boolean") settings.set_boolean(key, value);
    else settings.set_string(key, value);
    wm._onSettingsChanged(key);
  };
  function addWindow(parent) {
    const params = {
      wm_class: chance(rng, 0.7) ? "AppA" : "AppB",
      // Every fourth window has a minimum size, which only a reported frame shows
      size_hints: frames && ++created % 4 === 0 ? { min_width: 700, min_height: 500 } : null,
    };
    // Now and then a dialog of another window
    if (windows().length > 0 && chance(rng, 0.2)) {
      params.transient_for = pick(rng, windows()).nodeValue;
      params.window_type = WindowType.DIALOG;
    }
    session.open(params, parent);
  }

  const command = (name, extra = {}) => wm.command({ name, ...extra });
  const operations = {
    add: () => {
      if (windows().length >= MAX_WINDOWS) return;
      const containers = [...getMonitors(ctx), ...tree.getNodeByType(NODE_TYPES.CON)];
      addWindow(pick(rng, [...containers, ...windows()]));
    },
    close: (node) => mutter.close(node.nodeValue),
    focus: (node) => {
      const target = tree.focus(node, pick(rng, DIRECTIONS));
      if (!target) return;
      display.get_focus_window.mockReturnValue(target.nodeValue);
      wm.updateGroupFocus(target);
    },
    move: (node) => tree.move(node, pick(rng, DIRECTIONS)),
    swap: (node) => tree.swap(node, pick(rng, DIRECTIONS)),
    split: () =>
      command("Split", {
        orientation: pick(rng, [ORIENTATION_TYPES.HORIZONTAL, ORIENTATION_TYPES.VERTICAL]),
      }),
    layout: () => command(pick(rng, ["LayoutToggle", "LayoutStackedToggle", "LayoutTabbedToggle"])),
    monocle: () => wm.toggleWorkspaceMonocle(),
    // What isFloatingExempt reads of a window changes
    resizable: ({ nodeValue }) => (nodeValue._allows_resize = !nodeValue._allows_resize),
    title: ({ nodeValue }) =>
      nodeValue.set_title(pick(rng, ["float-me", "", `t${nodeValue.get_id()}`])),
    wmClass: ({ nodeValue }) => nodeValue.set_wm_class(pick(rng, ["AppA", "AppB", null])),
    type: ({ nodeValue }) =>
      nodeValue.set_window_type(pick(rng, [WindowType.NORMAL, WindowType.DIALOG])),
    transient: (node) => {
      const others = windows().filter((w) => w !== node);
      const parent = chance(rng, 0.5) && others.length > 0 ? pick(rng, others).nodeValue : null;
      mutter.setParent(node.nodeValue, parent);
    },
    above: ({ nodeValue }) =>
      nodeValue.is_above() ? nodeValue.unmake_above() : nodeValue.make_above(),
    fullscreen: ({ nodeValue }) => mutter.setFullscreen(nodeValue, !nodeValue.is_fullscreen()),
    minimize: ({ nodeValue }) =>
      nodeValue.minimized ? nodeValue.unminimize() : nodeValue.minimize(),
    // The user drags the window, and its title changes before the drop
    drag: ({ nodeValue }) => {
      wm._handleGrabOpBegin(display, nodeValue, GrabOp.MOVING);
      nodeValue.set_title(pick(rng, ["float-me", `t${nodeValue.get_id()}`]));
      wm._handleGrabOpEnd(display, nodeValue, GrabOp.MOVING);
    },
    resize: () => (chance(rng, 0.2) ? wm.applyGoldenRatio() : wm.expand(randInt(rng, -400, 400))),
    // A key press resizes the focused window's edge, and its debounced end follows
    keyResize: () => {
      const op = pick(rng, [
        GrabOp.KEYBOARD_RESIZING_N,
        GrabOp.KEYBOARD_RESIZING_S,
        GrabOp.KEYBOARD_RESIZING_E,
        GrabOp.KEYBOARD_RESIZING_W,
      ]);
      wm.resize(op, pick(rng, [-40, 40, 200]));
      wm.timers.clear(KEY_END);
      wm.grab.keyTimeout();
    },
    reset: (node) => tree.resetShares(node.parentNode),
    snap: () =>
      command("SnapLayoutMove", {
        direction: pick(rng, ["Left", "Right", "Center"]),
        amount: 1 / 3,
      }),
    floatToggle: () =>
      command(pick(rng, ["FloatToggle", "FloatClassToggle"]), {
        x: "center",
        y: "center",
        width: 0.5,
        height: 0.5,
      }),
    rules: () => {
      const on = wm.windowProps.overrides.includes(classRule);
      ctx.configMgr.windowProps = { overrides: on ? [titleRule] : [titleRule, classRule] };
      wm._onSettingsChanged("window-overrides-reload-trigger");
    },
    skipWorkspace: () =>
      setting("workspace-skip-tile", settings.get_string("workspace-skip-tile") ? "" : "0"),
    skipMonitor: () =>
      setting("monitor-skip-tile", settings.get_string("monitor-skip-tile") ? "" : "1"),
    tiling: () => setting("tiling-mode-enabled", !settings.get_boolean("tiling-mode-enabled")),
    // Mutter moves the window to the other workspace, and the reconcile that
    // workspace-changed queues re-homes it
    toWorkspace: ({ nodeValue }) => {
      const from = nodeValue.get_workspace();
      const to = ctx.workspaces.find((ws) => ws !== from);
      from._windows.splice(from._windows.indexOf(nodeValue), 1);
      to._windows.push(nodeValue);
      nodeValue.change_workspace(to);
      wm._reconcileWindowHomes();
    },
    toMonitor: ({ nodeValue }) => {
      if (getMonitors(ctx).length > 1) nodeValue.move_to_monitor(1 - nodeValue.get_monitor());
    },
    reorder: () => ctx.workspaceManager.reorder_workspace(ctx.workspaces[0], 1),
    // Forge hears of a maximize as the frame that follows, so only windows
    // that report their frames do it
    ...(frames && {
      maximize: ({ nodeValue }) => {
        if (nodeValue.get_maximize_flags() !== 0) nodeValue.unmaximize(MaximizeFlags.BOTH);
        else nodeValue.maximize(pick(rng, [MaximizeFlags.BOTH, MaximizeFlags.VERTICAL]));
      },
    }),
  };
  // Nested containers holding a float are the hard case: drawn more often
  const names = [
    ...Object.keys(operations),
    ...["split", "split", "split", "add", "add", "layout", "layout", "resizable", "monocle"],
  ];

  try {
    for (let i = 0; i < 3; i++) addWindow(pick(rng, getMonitors(ctx)));
    render();
    for (let i = 0; i < STEPS && session.failures.length === 0; i++) {
      // With tiling off no render runs: turn it back on soon
      const off = !settings.get_boolean("tiling-mode-enabled");
      const at = off && chance(rng, 0.5) ? "tiling" : pick(rng, names);
      Object.assign(session.step, { index: i, at });
      const node = windows().length > 0 ? pick(rng, windows()) : null;
      if (!node && at !== "add") continue;
      if (node && display.get_focus_window() !== node.nodeValue) session.focus(node.nodeValue);
      runTimeouts();
      mutter.settle();
      if (node && !tree.contains(node)) continue;
      operations[at](node);
      session.checkSecondRender();
    }
  } finally {
    session.close();
  }
  return session.failures;
}

/** Run `count` sessions, up to 5 failures. */
function runSessions(count, frames = null) {
  const failures = [];
  for (let seed = 1; seed <= count && failures.length < 5; seed++) {
    failures.push(...runSession(seed, frames));
  }
  return failures;
}

describe("a second render changes nothing", () => {
  it(
    `holds for ${SEED_COUNT} sessions`,
    () => {
      expect(runSessions(SEED_COUNT)).toEqual([]);
    },
    TIMEOUT_MS
  );

  it.each(["sync", "async"])(
    `holds for ${FRAMES_SEED_COUNT} sessions whose windows report their frames (%s)`,
    (frames) => {
      expect(runSessions(FRAMES_SEED_COUNT, frames)).toEqual([]);
    },
    TIMEOUT_MS
  );

  // One that fails here is fixed: remove its entry
  it.each(KNOWN.map((known) => [known.name, known]))("except, still: %s", (_name, known) => {
    const session = createSession({ name: "known", ...known.options });
    try {
      known.meet(session);
      session.checkSecondRender();
      expect(session.failures).toEqual([]);
      expect([...session.met].map(({ name }) => name)).toEqual([known.name]);
    } finally {
      session.close();
    }
  });
});
