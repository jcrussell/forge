/**
 * What the mocks claim the shell has.
 *
 * buildContract() walks the mock objects and returns, per object, the members
 * the mock defines and the signals its kind lists (shellSignals.js), with the
 * expression that reaches the real object in a running shell. `make
 * e2e-contract` writes it to tests/e2e/framework/mock-contract.json (not
 * committed), which the e2e contract test
 * (tests/e2e/tests/test_mock_contract.py) checks against the real objects on
 * each GNOME version: a member or signal the shell lacks fails there.
 *
 * A member is any name on the mock or its prototypes that does not start with
 * an underscore (those are the mocks' own state and test hooks).
 */

import * as Main from "resource:///org/gnome/shell/ui/main.js";
import * as Gnome from "../gnome/index.js";
import { SHELL_SIGNALS } from "./shellSignals.js";
import {
  createMockDisplay,
  createMockMonitorManager,
  createMockWorkspaceManager,
  createMockWindowGroup,
  createMockStage,
  createMockOverview,
  installGnomeGlobals,
} from "./globalSetup.js";
import { createMockSettings } from "./testFixtures.js";
import { addSignalSupport } from "./signalMixin.js";

const { Meta, St, Clutter, Gio, GLib, Shell, GObject } = Gnome;

// The mixin's test hooks: the shell has no such methods.
const MIXIN_ONLY = ["hasHandlers", "getHandlerCount"];

/**
 * Members the mocks have and the shell does not: helpers a test calls to play
 * the app or Mutter (the real change has no public setter, or not on every
 * version), and plain fields the mocks keep state in.
 */
const MOCK_ONLY = {
  "Meta.Window": [
    // The mock's state, read by tests
    "id",
    // The app sets these; Mutter has no setter in its API
    "set_wm_class",
    "set_title",
    "set_size_hints_resizable",
    "set_transient_for",
    "set_window_type",
    // Mutter makes a window sticky by itself (workspaces-only-on-primary)
    "stickImplicit",
    // Mutter takes the window's actor and monitor away when it closes
    "unmanage",
  ],
  // Throws where Mutter crashes
  Meta: ["crash"],
  "St.BoxLayout": ["children", "constructParams"],
  "St.Bin": ["children"],
  "St.ScrollView": ["children"],
  "Gio.File": ["path"],
  "Shell.App": ["id", "name"],
  Clutter: ["mockSeat"],
};

/**
 * Members and signals only some GNOME versions have: [since, until] shell majors,
 * either may be null. They are the ones lib/extension/compat.js branches on.
 */
const VERSIONS = {
  "Meta.Window": {
    get_maximized: [null, 48],
    is_maximized: [49, null],
    get_maximize_flags: [49, null],
    set_maximize_flags: [49, null],
    set_unmaximize_flags: [49, null],
    get_min_size: [50, null],
  },
  "Meta.MonitorManager": {
    "monitors-changing": [49, null],
    get_monitors: [49, null],
    get_logical_monitors: [49, null],
  },
  "Meta.LogicalMonitor": { get_number: [49, null], get_monitors: [49, null] },
  "Meta.Monitor": { get_connector: [49, null] },
  "St.BoxLayout": { vertical: [null, 50], orientation: [48, null] },
  "St.ScrollView": { add_actor: [null, 45] },
  Clutter: { get_default_backend: [null, 50] },
  // Meta.Rectangle is a name the shell keeps for Mtk.Rectangle until 48.
  // Mutter 50 dropped is_wayland_compositor (compat.isWaylandCompositor).
  Meta: { Rectangle: [null, 48], is_wayland_compositor: [null, 49] },
};

/**
 * Names the shell lacks on every version and lib/ uses all the same, each with
 * the bead for the fix, as { "Meta.Window": { "notify::x": "forge-xxxx" } }.
 * The contract test checks they are still missing.
 */
const KNOWN_MISSING = {};

/** Every member name on an object and its prototypes, Object.prototype excluded. */
function membersOf(obj) {
  const names = new Set();
  for (let o = obj; o && o !== Object.prototype && o !== Function.prototype; ) {
    for (const name of Object.getOwnPropertyNames(o)) names.add(name);
    o = Object.getPrototypeOf(o);
  }
  const skip = ["constructor", "default", ...MIXIN_ONLY];
  if (typeof obj === "function") skip.push("length", "name", "prototype");
  return [...names].filter((name) => !name.startsWith("_") && !skip.includes(name)).sort();
}

const isEnum = (value) =>
  value !== null &&
  typeof value === "object" &&
  Object.values(value).every((v) => typeof v === "number");

const isClass = (value) => typeof value === "function" && /^class\b/.test(String(value));

/** The names installGnomeGlobals() puts on `global`. */
function installedGlobals() {
  const before = new Set(Object.getOwnPropertyNames(globalThis));
  const ctx = installGnomeGlobals();
  const names = Object.getOwnPropertyNames(globalThis).filter((name) => !before.has(name));
  ctx.cleanup();
  return Object.fromEntries(names.map((name) => [name, null]));
}

/**
 * The mock objects and where the shell keeps the real ones. `real` is evaluated
 * in the shell's Eval scope, where `gi` is imports.gi, `window` is a normal
 * Meta.Window the test opened and `backend` is the Clutter backend.
 */
function mockObjects() {
  const window = new Meta.Window();
  const display = createMockDisplay();
  const monitorManager = createMockMonitorManager(display);
  const [logicalMonitor] = monitorManager.get_logical_monitors();
  const shellMonitors = "global.backend.get_monitor_manager()";
  const shellLogical = `(${shellMonitors}.get_logical_monitors?.()[0] ?? {})`;
  const workspaceManager = createMockWorkspaceManager().workspaceManager;
  return {
    global: [installedGlobals(), "global"],
    "Meta.Display": [display, "global.display"],
    "Meta.Backend": [{ get_monitor_manager: null }, "global.backend"],
    "Meta.MonitorManager": [monitorManager, shellMonitors],
    "Meta.LogicalMonitor": [logicalMonitor, shellLogical],
    "Meta.Monitor": [
      logicalMonitor.get_monitors()[0],
      `(${shellLogical}.get_monitors?.()[0] ?? {})`,
    ],
    "Meta.WorkspaceManager": [workspaceManager, "global.workspace_manager"],
    "Meta.Workspace": [new Meta.Workspace(), "global.workspace_manager.get_active_workspace()"],
    "Meta.Window": [window, "window"],
    "Meta.WindowActor": [window.get_compositor_private(), "window.get_compositor_private()"],
    "Mtk.Rectangle": [new Meta.Rectangle(), "window.get_frame_rect()"],
    "Shell.WM": [addSignalSupport({}, "Shell.WM"), "global.window_manager"],
    "global.window_group": [createMockWindowGroup(), "global.window_group"],
    "global.stage": [createMockStage(), "global.stage"],
    Main: [{ ...Main }, "Main"],
    "Main.overview": [createMockOverview(), "Main.overview"],
    "Main.overview (setup.js)": [Main.overview, "Main.overview"],
    LayoutManager: [Main.layoutManager, "Main.layoutManager"],
    "Main.sessionMode": [Main.sessionMode, "Main.sessionMode"],
    "Main.wm": [Main.wm, "Main.wm"],
    "Main.panel.statusArea.quickSettings": [
      Main.panel.statusArea.quickSettings,
      "Main.panel.statusArea.quickSettings",
    ],
    "GLib.Variant": [new GLib.Variant("u", 1), "new gi.GLib.Variant('u', 1)"],
    "GObject.Object": [new GObject.Object(), "new gi.GObject.Object()"],
    "Clutter.Actor": [new Clutter.Actor(), "new gi.Clutter.Actor()"],
    "Clutter.Backend": [Clutter.get_default_backend(), "backend"],
    "Clutter.Seat": [
      Clutter.get_default_backend().get_default_seat(),
      "backend.get_default_seat()",
    ],
    "St.Widget": [new St.Widget(), "new gi.St.Widget()"],
    "St.Bin": [new St.Bin(), "new gi.St.Bin()"],
    "St.BoxLayout": [new St.BoxLayout(), "new gi.St.BoxLayout()"],
    "St.ScrollView": [new St.ScrollView(), "new gi.St.ScrollView()"],
    "St.Label": [new St.Label(), "new gi.St.Label()"],
    "St.Button": [new St.Button(), "new gi.St.Button()"],
    "St.Icon": [new St.Icon(), "new gi.St.Icon()"],
    "St.ThemeContext": [new St.ThemeContext(), "gi.St.ThemeContext.get_for_stage(global.stage)"],
    "St.Theme": [
      new St.ThemeContext().get_theme(),
      "gi.St.ThemeContext.get_for_stage(global.stage).get_theme()",
    ],
    "St.ThemeNode": [new St.Widget().get_theme_node(), "Main.panel.get_theme_node()"],
    "Gio.Settings": [
      new Gio.Settings("x"),
      "new gi.Gio.Settings({ schema_id: 'org.gnome.mutter' })",
    ],
    "Gio.Settings (fixture)": [
      createMockSettings(),
      "new gi.Gio.Settings({ schema_id: 'org.gnome.mutter' })",
    ],
    "Gio.File": [Gio.File.new_for_path("/tmp"), "gi.Gio.File.new_for_path('/tmp')"],
    "Shell.WindowTracker": [
      Shell.WindowTracker.get_default(),
      "gi.Shell.WindowTracker.get_default()",
    ],
    "Shell.App": [
      Shell.WindowTracker.get_default().get_window_app(window),
      "gi.Shell.AppSystem.get_default().get_running()[0]",
    ],
  };
}

/** The namespaces, their enums' members and their classes' static members. */
function namespaceObjects() {
  const objects = {};
  for (const [ns, mock] of Object.entries(Gnome)) {
    if (ns === "default") continue;
    objects[ns] = [mock, `gi.${ns}`];
    for (const [name, value] of Object.entries(mock)) {
      if (name.startsWith("_") || name === "default") continue;
      if (!isEnum(value) && !isClass(value)) continue;
      if (membersOf(value).length > 0) objects[`${ns}.${name}`] = [value, `gi.${ns}.${name}`];
    }
  }
  return objects;
}

/**
 * The mock classes with instance members that no object in `instances` is an
 * instance of: only their static members would be looked up in the shell.
 * @param {Object<string, Object>} namespaces the mock namespaces by name
 * @param {Object[]} instances
 * @returns {string[]} "<namespace>.<class>" names
 */
export function classesWithoutInstance(namespaces, instances) {
  const names = [];
  for (const [ns, mock] of Object.entries(namespaces)) {
    for (const [name, value] of Object.entries(mock)) {
      if (!isClass(value) || membersOf(value.prototype).length === 0) continue;
      if (!instances.some((instance) => instance instanceof value)) names.push(`${ns}.${name}`);
    }
  }
  return names;
}

/**
 * @returns {Object<string, {real: string, members: string[],
 *   signals: string[], mockOnly: string[], versions: Object<string, Array<number|null>>,
 *   knownMissing: Object<string, string>}>}
 */
export function buildContract() {
  const contract = {};
  const kinds = new Set();
  const add = (name, mock, real) => {
    const mockOnly = MOCK_ONLY[name] ?? [];
    const kind = mock?._signalKind;
    if (kind) kinds.add(kind);
    contract[name] = {
      real,
      members: membersOf(mock).filter((member) => !mockOnly.includes(member)),
      signals: SHELL_SIGNALS[kind] ?? [],
      mockOnly,
      versions: VERSIONS[name] ?? {},
      knownMissing: KNOWN_MISSING[name] ?? {},
    };
  };
  const objects = mockObjects();
  for (const [name, [mock, real]] of Object.entries(objects)) add(name, mock, real);
  // A class is recorded under "<name> class": its instances have the plain name
  for (const [name, [mock, real]] of Object.entries(namespaceObjects())) {
    add(name in contract ? `${name} class` : name, mock, real);
  }
  const unchecked = Object.keys(SHELL_SIGNALS).filter((kind) => !kinds.has(kind));
  if (unchecked.length > 0) throw new Error(`no mock object has the kind ${unchecked}`);
  const { default: _default, ...namespaces } = Gnome;
  const unlisted = classesWithoutInstance(
    namespaces,
    Object.values(objects).map(([mock]) => mock)
  );
  if (unlisted.length > 0) throw new Error(`mockObjects() has no instance of ${unlisted}`);
  return contract;
}
