/**
 * The signals each kind of shell object has, by the name it has in GJS.
 *
 * A mock built with a kind (withSignals / addSignalSupport) throws on connect,
 * connectObject and emit for a name that is not in its list, as GObject does
 * for a signal the class does not have. The e2e contract test
 * (tests/e2e/tests/test_mock_contract.py) looks every name up on the real
 * class, on each GNOME version.
 *
 * - `notify::<property>`: GObject accepts any detail on `notify`, so a wrong
 *   property name connects and never fires. Here each one is listed, and the
 *   contract test checks that the property exists.
 * - `<signal>::*`: a detailed signal, connected bare or with any detail.
 *   GObject.Object is the base of Forge's own classes, whose properties are
 *   not listed anywhere, so it takes any `notify` detail.
 *
 * A list holds what Forge and its tests use, not everything the class has.
 */

const CLUTTER_ACTOR = ["destroy", "key-press-event", "button-press-event", "button-release-event"];
const ST_WIDGET = [...CLUTTER_ACTOR];

export const SHELL_SIGNALS = {
  "GObject.Object": ["notify::*"],
  "Meta.Display": [
    "window-created",
    "grab-op-begin",
    "grab-op-end",
    "restacked",
    "window-entered-monitor",
    "showing-desktop-changed",
    "in-fullscreen-changed",
    "workareas-changed",
    "notify::focus-window",
  ],
  "Meta.MonitorManager": ["monitors-changing", "monitors-changed"],
  "Meta.WorkspaceManager": [
    "showing-desktop-changed",
    "workspace-added",
    "workspace-removed",
    "workspaces-reordered",
    "active-workspace-changed",
  ],
  "Meta.Workspace": ["window-added", "notify::workspace-index"],
  "Meta.Window": [
    "position-changed",
    "size-changed",
    "unmanaging",
    "unmanaged",
    "focus",
    "workspace-changed",
    "notify::minimized",
    "notify::fullscreen",
    "notify::above",
    "notify::title",
    "notify::wm-class",
    "notify::window-type",
  ],
  "Meta.WindowActor": ["destroy", "first-frame"],
  "Shell.WM": ["minimize", "unminimize", "show-tile-preview"],
  "Clutter.Actor": CLUTTER_ACTOR,
  "St.Widget": ST_WIDGET,
  "St.Button": [...ST_WIDGET, "clicked"],
  "Gio.Settings": ["changed::*"],
  // Main.layoutManager (a GObject; Main.overview and Main.sessionMode are JS
  // EventEmitters, which take any name)
  LayoutManager: ["monitors-changed"],
};
