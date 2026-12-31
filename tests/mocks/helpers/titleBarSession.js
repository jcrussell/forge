import { vi } from "vitest";
import GLib from "gi://GLib";
import Shell from "gi://Shell";
import St from "gi://St";
import { GrabOp } from "../gnome/Meta.js";
import { createWindowManagerFixture } from "./testFixtures.js";
import { createMockWindow } from "./mockWindow.js";
import { finalizeWindow } from "./finalizeWindow.js";
import { setPointer } from "./treeHelpers.js";
import { stripOf, tabOf } from "./titleBars.js";

/**
 * Seeded sessions over everything that builds, moves and drops a title bar:
 * windows opening, closing (with a close animation, or finalized before Forge
 * hears), moving between groups, layouts, tile drags that freeze the render,
 * reloads, workspaces and settings. Idles and timeouts run only at a flush, so
 * several changes can reach the tree between two renders.
 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DIRECTIONS = ["Left", "Right", "Up", "Down"];
const EVENTS = Object.entries({
  open: 6,
  nest: 4,
  close: 3,
  destroyLate: 2,
  focus: 4,
  click: 2,
  closeTab: 2,
  move: 5,
  swap: 3,
  swapLast: 1,
  split: 3,
  stacked: 4,
  tabbed: 5,
  layout: 2,
  float: 1,
  minimize: 2,
  unminimize: 2,
  title: 2,
  app: 1,
  drag: 3,
  drop: 3,
  otherMonitor: 1,
  workspace: 1,
  addWorkspace: 1,
  removeWorkspace: 1,
  showTabs: 1,
  monocle: 1,
  tiling: 1,
  reload: 1,
}).flatMap(([name, weight]) => Array(weight).fill(name));

/** Every node of `tree`, containers included. */
export function allNodes(tree) {
  return [tree, ...tree.childNodes.flatMap(allNodes)];
}

/**
 * Run one session. `onSettled(state, at)` is called after each flush.
 * @returns {string[]} what went wrong with the actors, or was thrown or logged
 */
export function runTitleBarSession(seed, { steps = 40, onSettled = () => {} } = {}) {
  const rng = mulberry32(seed);
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const failures = [];
  let at = `seed ${seed} start`;
  const fail = (message) => failures.push(`${at}: ${message}`);

  // Every tab and strip built, to find one that is neither shown nor destroyed
  const built = [];
  const RealBoxLayout = St.BoxLayout;
  St.BoxLayout = class BoxLayout extends RealBoxLayout {
    constructor(params) {
      super(params);
      built.push(this);
    }
  };

  const pending = new Map();
  let nextId = 1;
  const later = (_priority, ...rest) => {
    pending.set(nextId, rest.at(-1));
    return nextId++;
  };
  vi.spyOn(GLib, "idle_add").mockImplementation(later);
  vi.spyOn(GLib, "timeout_add").mockImplementation(later);
  vi.spyOn(GLib.Source, "remove").mockImplementation((id) => pending.delete(id));
  const loggedError = vi.spyOn(global, "logError").mockImplementation((e) => fail(`logged ${e}`));
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

  const apps = new Map();
  vi.spyOn(Shell.WindowTracker, "get_default").mockReturnValue({
    get_window_app: (window) => apps.get(window) ?? null,
  });
  const newApp = (name) => ({
    get_name: () => name,
    create_icon_texture: () => new St.Icon({ icon_name: name }),
  });

  const ctx = createWindowManagerFixture({
    globals: { display: { monitorCount: 2 }, workspaceManager: { workspaceCount: 2 } },
  });
  const { windowManager: wm, display, workspaceManager, windowGroup, settings } = ctx;
  ctx.extension.keybindings = { allowDragDropTile: () => true };

  const metas = []; // the windows Mutter lists
  const closing = []; // unmanaged, their actors in the close animation
  const stack = []; // bottom first, as Mutter stacks them
  let focused = null;
  let held = null;
  let count = 0;

  display.get_focus_window.mockImplementation(() => focused);
  display.get_tab_list.mockImplementation((_type, ws) =>
    metas.filter((w) => !ws || w.get_workspace() === ws)
  );
  display.sort_windows_by_stacking.mockImplementation((windows) =>
    [...windows].sort((a, b) => stack.indexOf(a) - stack.indexOf(b))
  );

  // Mutter's sync: it lowers each window actor in turn to the bottom
  const syncStack = () => {
    for (const w of [...stack].reverse()) windowGroup.set_child_below_sibling(w.actor, null);
    display.emit("restacked", display);
  };
  const focus = (window) => {
    if (focused === window || !metas.includes(window)) return;
    if (focused) focused.appears_focused = false;
    focused = window;
    window.appears_focused = true;
    window.emit("focus", window);
  };

  const flush = () => {
    for (let round = 0; pending.size; round++) {
      if (round > 50) {
        fail("the main loop never settles");
        break;
      }
      for (const [id, run] of [...pending]) {
        if (!pending.has(id)) continue;
        if (run() !== GLib.SOURCE_CONTINUE) pending.delete(id);
      }
    }
  };

  const open = () => {
    const name = `w${count++}`;
    const window = createMockWindow({
      id: name,
      title: name,
      wm_class: name,
      workspace: workspaceManager.get_active_workspace(),
      monitor: display.get_current_monitor(),
      rect: { x: 10, y: 10, width: 400, height: 300 },
    });
    window.actor = window.get_compositor_private();
    window.actor.meta_window = window;
    window.raise = () => {
      stack.splice(stack.indexOf(window), 1);
      stack.push(window);
      syncStack();
    };
    window.focus = () => focus(window);
    window.activate = () => {
      window.raise();
      focus(window);
    };
    window.delete = () => close(window);
    // Some apps resolve only after the window maps (forge-2uc0)
    if (rng() < 0.85) apps.set(window, newApp(name));
    metas.push(window);
    stack.push(window);
    windowGroup.add_child(window.actor);
    wm.trackWindow(display, window);
    focus(window);
  };
  const destroyActor = (window) => {
    closing.splice(closing.indexOf(window), 1);
    stack.splice(stack.indexOf(window), 1);
    window.actor.emit("destroy", window.actor);
    windowGroup.remove_child(window.actor);
  };
  function close(window) {
    window.emit("unmanaging", window);
    metas.splice(metas.indexOf(window), 1);
    if (focused === window) focused = null;
    if (held === window) endDrag();
    window.get_compositor_private = () => null;
    window.change_workspace(null);
    window.emit("unmanaged", window);
    closing.push(window);
    const next = metas.filter((w) => !w.minimized).at(-1);
    if (!focused && next) focus(next);
    const how = rng();
    if (how < 0.6) destroyActor(window);
    else if (how < 0.75) finalizeWindow(window); // before Forge hears of the destroy
  }
  const beginDrag = () => {
    if (held || !focused) return;
    held = focused;
    const frame = held.get_frame_rect();
    setPointer(frame.x + 10, frame.y + 10);
    wm._handleGrabOpBegin(display, held, GrabOp.MOVING);
  };
  function endDrag() {
    const window = held;
    held = null;
    wm._handleGrabOpEnd(display, window, GrabOp.MOVING);
  }

  const command = (name, extra = {}) => wm.command({ name, ...extra });
  // A group stays one most of the time, or few sessions would show any tab
  const toggleGroup = (name) => {
    const group = focused && wm.tree.findNode(focused)?.parentNode;
    if (!group?.isStackedOrTabbed() || rng() < 0.3) command(name);
  };
  const run = {
    open: () => metas.length < 10 && open(),
    // A group holding a split, which gets a tab of its own (forge-37r)
    nest: () => {
      const outer = focused;
      if (!outer || metas.length > 8) return;
      for (const orientation of ["horizontal", "vertical"]) {
        command("Split", { orientation });
        open();
        flush();
      }
      outer.activate();
      toggleGroup(pick(["LayoutTabbedToggle", "LayoutStackedToggle"]));
    },
    close: () => metas.length && close(pick(metas)),
    destroyLate: () => closing.length && destroyActor(pick(closing)),
    focus: () => metas.length && pick(metas).activate(),
    click: () => {
      const node = metas.length && wm.tree.findNode(pick(metas));
      const strip = node && stripOf(wm.tree, node.parentNode);
      const tab = strip?.visible && tabOf(wm.tree, node);
      if (tab && strip.contains(tab)) tab.get_child_at_index(1).emit("clicked");
    },
    // Also of a window that plays its close animation: its tab is still there
    closeTab: () => {
      const node = wm.tree.findNode(pick([...metas, ...closing]));
      const tab = node && tabOf(wm.tree, node);
      const closeButton = tab?.get_child_at_index(2);
      closeButton?.emit("clicked", closeButton);
    },
    move: () => command("Move", { direction: pick(DIRECTIONS) }),
    swap: () => command("Swap", { direction: pick(DIRECTIONS) }),
    swapLast: () => command("WindowSwapLastActive"),
    split: () => command("Split", { orientation: pick(["horizontal", "vertical"]) }),
    stacked: () => toggleGroup("LayoutStackedToggle"),
    tabbed: () => toggleGroup("LayoutTabbedToggle"),
    layout: () => command("LayoutToggle"),
    float: () =>
      command("FloatToggle", { mode: "float", x: "center", y: "center", width: 0.5, height: 0.5 }),
    minimize: () => metas.length && pick(metas).minimize(),
    unminimize: () => metas.find((w) => w.minimized)?.unminimize(),
    title: () => metas.length && pick(metas).set_title(`title${Math.floor(rng() * 100)}`),
    app: () => {
      const window = metas.length && pick(metas);
      if (!window) return;
      apps.set(window, newApp(`late-${window.id}`));
      window.set_wm_class(`late-${window.id}`);
    },
    drag: beginDrag,
    drop: () => {
      if (!held) return;
      const over = pick(metas).get_frame_rect();
      setPointer(over.x + over.width * rng(), over.y + over.height * rng());
      wm.updateMetaPositionSize(held, "position-changed");
      if (rng() < 0.6) endDrag();
    },
    otherMonitor: () => {
      const window = metas.length && pick(metas);
      if (window) window.move_to_monitor(1 - window.get_monitor());
    },
    workspace: () => {
      const window = metas.length && pick(metas);
      if (!window) return;
      const target = pick(ctx.workspaces);
      if (target === window.get_workspace()) return;
      window.change_workspace(target);
      target.emit("window-added", target, window);
      window.emit("workspace-changed", window);
    },
    addWorkspace: () => ctx.workspaces.length < 4 && workspaceManager.append_new_workspace(false),
    removeWorkspace: () => {
      const gone = pick(ctx.workspaces);
      if (ctx.workspaces.length < 2) return;
      gone._windows = metas.filter((w) => w.get_workspace() === gone);
      const neighbour = ctx.workspaces[ctx.workspaces.indexOf(gone) - 1] ?? ctx.workspaces[1];
      neighbour._windows = [];
      workspaceManager.remove_workspace(gone);
    },
    showTabs: () => command("ShowTabDecorationToggle"),
    monocle: () => command("WorkspaceMonocleToggle"),
    tiling: () => {
      settings.set_boolean("tiling-mode-enabled", !settings.get_boolean("tiling-mode-enabled"));
      wm._onSettingsChanged("tiling-mode-enabled");
    },
    reload: () => wm.reloadTree("session"),
  };

  const state = { wm, windowGroup, metas, closing, built, windows: () => [...metas, ...closing] };
  try {
    wm._bindSignals();
    ["focus-border-toggle", "split-border-toggle"].forEach((k) => settings.set_boolean(k, true));
    for (let i = 0; i < 3; i++) open();
    for (let step = 0; step < steps; step++) {
      const event = pick(EVENTS);
      at = `seed ${seed} step ${step} (${event})`;
      run[event]();
      checkActors(state, fail, false);
      if (rng() < 0.3) continue; // more changes before the render
      flush();
      checkActors(state, fail, true);
      onSettled(state, at);
    }
    at = `seed ${seed} disable`;
    wm.disable();
    checkLeftovers(state, fail);
  } catch (e) {
    fail(`threw ${e.stack.split("\n").slice(0, 6).join(" ")}`);
  } finally {
    warned.mock.calls
      .map(([...args]) => args.join(" "))
      .filter((m) => /decoration|tab|strip|title bar|finalized|deallocated/i.test(m))
      .forEach((m) => fail(`warned ${m}`));
    St.BoxLayout = RealBoxLayout;
    loggedError.mockRestore();
    vi.restoreAllMocks();
    ctx.cleanup();
  }
  return failures;
}

const isTab = (actor) => actor.style_class.includes("window-tabbed-tab");
const isBorder = (actor) => /-border\b/.test(actor.style_class ?? "");
const isStrip = (actor) => actor.style_class.includes("window-tabbed-bg");

/**
 * Each border in window_group is one of a window of the tree. Each strip there is the strip of one container of the tree and
 * holds only the tabs of its children, and no actor in reach is destroyed.
 * Settled, none built is left over either.
 */
function checkActors({ wm, windowGroup, windows, built }, fail, settled) {
  const tree = wm.tree;
  const nodes = allNodes(tree);
  for (const node of nodes) {
    if (tabOf(tree, node)?.__finalized) fail(`the tab of a ${node.nodeType} is destroyed`);
    if (stripOf(tree, node)?.__finalized) fail(`the strip of a ${node.nodeType} is destroyed`);
  }
  if (!settled) return;
  const tracked = windows().filter((window) => tree.findNode(window));
  const borders = tracked.flatMap((window) =>
    Object.values(wm.decorationManager.bordersOf(window.actor))
  );
  const strays = windowGroup.get_children().filter((a) => isBorder(a) && !borders.includes(a));
  if (strays.length) fail(`${strays.length} borders of no window of the tree`);
  const strips = new Map(nodes.map((node) => [stripOf(tree, node), node]));
  const tabs = new Set(nodes.map((node) => tabOf(tree, node)));
  for (const actor of built) {
    if (actor.__finalized) continue;
    if (isStrip(actor)) {
      const con = strips.get(actor);
      if (!con) fail("a strip belongs to no container of the tree");
      else if (!windowGroup.contains(actor)) fail("a strip is outside window_group");
      else {
        const own = new Set(con.childNodes.map((child) => tabOf(tree, child)));
        if (actor.get_children().some((tab) => !own.has(tab))) fail("a strip shows another's tab");
      }
    } else if (isTab(actor) && !tabs.has(actor)) fail("a tab belongs to no node of the tree");
  }
}

/** Once Forge is disabled every tab, strip and border on screen is gone. */
function checkLeftovers({ windowGroup, built }, fail) {
  const left = built.filter((actor) => !actor.__finalized && windowGroup.contains(actor));
  if (left.length) fail(`${left.length} strips outlive disable`);
  const borders = windowGroup.get_children().filter(isBorder);
  if (borders.length) fail(`${borders.length} borders outlive disable`);
}
