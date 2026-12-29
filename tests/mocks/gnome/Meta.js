// Mock Meta namespace (Meta window manager APIs)
import { logError } from "../helpers/logError.js";
import { withSignals } from "../helpers/signalMixin.js";

export class Rectangle {
  constructor(params = {}) {
    this.x = params.x || 0;
    this.y = params.y || 0;
    this.width = params.width || 100;
    this.height = params.height || 100;
  }

  equal(other) {
    return (
      this.x === other.x &&
      this.y === other.y &&
      this.width === other.width &&
      this.height === other.height
    );
  }

  contains_rect(other) {
    return (
      this.x <= other.x &&
      this.y <= other.y &&
      this.x + this.width >= other.x + other.width &&
      this.y + this.height >= other.y + other.height
    );
  }

  overlap(other) {
    return !(
      this.x + this.width <= other.x ||
      other.x + other.width <= this.x ||
      this.y + this.height <= other.y ||
      other.y + other.height <= this.y
    );
  }

  copy() {
    return new Rectangle({
      x: this.x,
      y: this.y,
      width: this.width,
      height: this.height,
    });
  }
}

// A window's actor. Mutter destroys it when the window closes (the model
// Mutter emits its `destroy`); Forge only listens to it.
export class WindowActor extends withSignals(class {}, {
  destroySignal: true,
  kind: "Meta.WindowActor",
}) {
  remove_all_transitions() {
    // Mock method for removing window transitions
  }
}

/**
 * What takes gnome-shell down in Mutter: a g_assert, or a NULL read through. The
 * throw stops the caller, and the log fails the test even where Forge catches it.
 */
export function crash(call) {
  const error = new Error(`gnome-shell crash: ${call}`);
  logError(error);
  throw error;
}

/** Whether Mutter has this monitor; a test with no display has any. */
const hasMonitor = (index) => index < (global.display?.get_n_monitors?.() ?? Infinity);

/**
 * A window crashes where some Mutter from 45 to 51 does: maximize and delete once
 * it is unmanaged (GNOME Shell still plays its close animation), and
 * unmaximize, move_to_monitor and get_work_area_* without a monitor or with one
 * that is gone. Calls that only log a critical there pass.
 */
export class Window extends withSignals(class {}, { kind: "Meta.Window" }) {
  constructor(params = {}) {
    super();
    this.id = params.id ?? Math.random();
    this._rect = params.rect ?? new Rectangle();
    // Use 'in' operator to allow null/empty values to be explicitly set
    this.wm_class = "wm_class" in params ? params.wm_class : "MockApp";
    this.title = "title" in params ? params.title : "Mock Window";
    this.maximized_horizontally = params.maximized_horizontally ?? false;
    this.maximized_vertically = params.maximized_vertically ?? false;
    this.minimized = params.minimized ?? false;
    this.fullscreen = params.fullscreen ?? false;
    this._window_type = "window_type" in params ? params.window_type : WindowType.NORMAL;
    this._override_redirect = params.override_redirect ?? false;
    this._transient_for = "transient_for" in params ? params.transient_for : null;
    this._allows_resize = "allows_resize" in params ? params.allows_resize : true;
    this._workspace = params.workspace ?? null;
    this._monitor = params.monitor ?? 0;
    this._size_hints = params.size_hints ?? null;
    this._on_all_workspaces = params.on_all_workspaces ?? false;
    this._always_on_all_workspaces = params.always_on_all_workspaces ?? false;
    this._unmanaged = false;
  }

  /** What `unmanaged` finds done: no actor, no monitor and no maximize (meta_window_unmanage). */
  unmanage() {
    this._unmanaged = true;
    this._monitor = -1;
    this.maximized_horizontally = false;
    this.maximized_vertically = false;
    this.get_compositor_private = () => null;
  }

  emit(signal, ...args) {
    if (signal === "unmanaged") this.unmanage();
    super.emit(signal, ...args);
  }

  // `size_hints: { min_width, min_height }` sets the minimum size (as a frame size:
  // frame_rect_to_client_rect below adds no frame extents)
  get_min_size() {
    const hints = this._size_hints;
    if (!hints) return [false, 0, 0];
    return [true, hints.min_width ?? 0, hints.min_height ?? 0];
  }

  frame_rect_to_client_rect(rect) {
    return new Rectangle({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
  }

  is_override_redirect() {
    return this._override_redirect ?? false;
  }

  get_frame_rect() {
    return this._rect;
  }

  get_buffer_rect() {
    return this._rect;
  }

  get_work_area_current_monitor() {
    if (this.get_monitor() < 0) crash("get_work_area_current_monitor without a monitor");
    return new Rectangle({ x: 0, y: 0, width: 1920, height: 1080 });
  }

  get_work_area_for_monitor(monitorIndex) {
    if (!hasMonitor(monitorIndex)) crash(`get_work_area_for_monitor(${monitorIndex})`);
    // Default implementation, tests can override this
    return new Rectangle({ x: monitorIndex * 1920, y: 0, width: 1920, height: 1080 });
  }

  move_resize_frame(interactive, x, y, width, height) {
    this._rect = new Rectangle({ x, y, width, height });
  }

  move_frame(interactive, x, y) {
    this._rect.x = x;
    this._rect.y = y;
  }

  get_wm_class() {
    return this.wm_class;
  }

  // Test helper: emulate a late-arriving wm_class (Anki/Opera/Flatpaks report
  // null at map time). Mirrors make_above() — sets the value and fires the
  // notify::wm-class signal Forge listens for. forge-3qq (#482).
  set_wm_class(value) {
    this.wm_class = value;
    this.emit("notify::wm-class", this);
  }

  // Test helper: emulate a title that lands after the window is tracked.
  set_title(value) {
    this.title = value;
    this.emit("notify::title", this);
  }

  get_title() {
    return this.title;
  }

  // Test helper: the app sets a new parent. Forge does not listen for
  // notify::transient-for, so a test renders after it.
  set_transient_for(parent) {
    this._transient_for = parent;
  }

  // Mirrors meta_window_get_workspace(): a sticky window reports the active
  // workspace.
  get_workspace() {
    if (this._on_all_workspaces && global.workspace_manager) {
      return global.workspace_manager.get_active_workspace();
    }
    return this._workspace;
  }

  get_monitor() {
    return this._monitor;
  }

  is_on_all_workspaces() {
    return this._on_all_workspaces;
  }

  // forge-16ms: the user-requested "Always on Visible Workspace" pin, distinct from
  // the EFFECTIVE sticky state Mutter sets implicitly for a non-primary-monitor
  // window under workspaces-only-on-primary=true.
  is_always_on_all_workspaces() {
    return this._always_on_all_workspaces;
  }

  // Test helper: pin/unpin "Always on Visible Workspace" — a USER pin sets both the
  // requested flag and the effective state. forge-yyum.
  stick() {
    this._on_all_workspaces = true;
    this._always_on_all_workspaces = true;
  }

  unstick() {
    this._on_all_workspaces = false;
    this._always_on_all_workspaces = false;
  }

  // forge-16ms: Mutter's IMPLICIT stickiness for a window on a non-primary monitor
  // under workspaces-only-on-primary=true — effective sticky with NO user pin.
  stickImplicit() {
    this._on_all_workspaces = true;
  }

  showing_on_its_workspace() {
    return !this.minimized;
  }

  // meta_window_located_on_workspace(): on_all_workspaces || workspace === ws.
  // NOTE this is workspace-membership only — it is deliberately NOT minimized-
  // aware, matching Mutter. showing_on_its_workspace() above is the other half
  // and is likewise NOT workspace-aware ("would it show on ITS OWN workspace"),
  // so a caller that needs "visible to the user right now" must test both
  // (forge-h7fb).
  located_on_workspace(workspace) {
    return this._on_all_workspaces || this._workspace === workspace;
  }

  change_workspace(workspace) {
    this._workspace = workspace;
  }

  maximize(directions) {
    // Mutter 48: maximize(flags). Mutter 49+: maximize() takes no args and is
    // set_maximize_flags(BOTH) (window.c of 49.0/50.5/51.0).
    this.set_maximize_flags(directions ?? MaximizeFlags.BOTH);
  }

  unmaximize(directions) {
    // Mutter 48: unmaximize(flags). Mutter 49+: unmaximize() == set_unmaximize_flags(BOTH).
    this.set_unmaximize_flags(directions ?? MaximizeFlags.BOTH);
  }

  get_maximized() {
    // Return maximization state as flags
    if (this.maximized_horizontally && this.maximized_vertically) {
      return 3; // BOTH
    }
    if (this.maximized_horizontally) return 1; // HORIZONTAL
    if (this.maximized_vertically) return 2; // VERTICAL
    return 0; // NONE
  }

  is_fullscreen() {
    return this.fullscreen;
  }

  make_fullscreen() {
    this.fullscreen = true;
  }

  unmake_fullscreen() {
    this.fullscreen = false;
  }

  is_above() {
    return this.above || false;
  }

  // MetaStackLayer: META_LAYER_TOP for an Always on Top window that is not maximized
  get_layer() {
    return this.is_above() && !this.is_maximized() ? 4 : 2;
  }

  // meta_window_set_above: no change, no notify::above
  make_above() {
    if (this.above) return;
    this.above = true;
    this.emit("notify::above");
  }

  unmake_above() {
    if (!this.above) return;
    this.above = false;
    this.emit("notify::above");
  }

  // Mutter notifies minimized on every change, animated or not
  minimize() {
    if (this.minimized) return;
    this.minimized = true;
    this.emit("notify::minimized", this);
  }

  unminimize() {
    if (!this.minimized) return;
    this.minimized = false;
    this.emit("notify::minimized", this);
  }

  raise() {
    // Mock raise operation
  }

  lower() {
    // Mock lower operation
  }

  focus(timestamp) {
    // Mock focus operation
  }

  activate(timestamp) {
    this.focus(timestamp);
  }

  delete(timestamp) {
    if (this._unmanaged) crash("delete on an unmanaged window");
  }

  // Mirrors meta_window_allows_resize() (mutter src/core/window.c): false while
  // the window is maximized or fullscreen, whatever its size hints say.
  allows_resize() {
    return this._allows_resize && !this.is_maximized() && !this.fullscreen;
  }

  // The `resizeable` property (has_resize_func): the size hints, and false while
  // fullscreen, but not affected by a maximize.
  get resizeable() {
    return this._allows_resize && !this.fullscreen;
  }

  get_window_type() {
    return this._window_type;
  }

  // Test helper: the window's type changes; Mutter notifies window-type
  // (meta_window_set_type, which is Meta.Window.set_type from Mutter 49). forge-e85.
  set_window_type(type) {
    this._window_type = type;
    this.emit("notify::window-type", this);
  }

  get_transient_for() {
    return this._transient_for;
  }

  find_root_ancestor() {
    let root = this;
    for (let p = this.get_transient_for(); p; p = p.get_transient_for()) root = p;
    return root;
  }

  get_id() {
    return this.id;
  }

  get_client_type() {
    return this._client_type ?? WindowClientType.WAYLAND;
  }

  get_display() {
    return global.display || null;
  }

  move_to_monitor(monitorIndex) {
    if (this._monitor < 0) crash("move_to_monitor without a monitor");
    if (monitorIndex < 0 || !hasMonitor(monitorIndex)) crash(`move_to_monitor(${monitorIndex})`);
    if (monitorIndex === this._monitor) return;
    this._monitor = monitorIndex;
    // meta_window_main_monitor_changed: the display tells, from inside the move
    global.display?.emit?.("window-entered-monitor", global.display, monitorIndex, this);
  }

  appears_focused() {
    return this.appears_focused_value ?? false;
  }

  get_stable_sequence() {
    return this.id;
  }

  get_compositor_private() {
    this._actor ??= new WindowActor();
    return this._actor;
  }

  // Mutter 49+ Meta.Window API (see lib/extension/compat.js). On real Mutter 49+
  // these setters apply immediately; they are not staged for a later maximize().
  set_unmaximize_flags(flags) {
    if (this.get_maximized() & flags && this._monitor < 0) crash("unmaximize without a monitor");
    if (flags & MaximizeFlags.HORIZONTAL) this.maximized_horizontally = false;
    if (flags & MaximizeFlags.VERTICAL) this.maximized_vertically = false;
  }

  set_maximize_flags(flags) {
    if (this._unmanaged) crash("maximize on an unmanaged window");
    if (flags & MaximizeFlags.HORIZONTAL) this.maximized_horizontally = true;
    if (flags & MaximizeFlags.VERTICAL) this.maximized_vertically = true;
  }

  is_maximized() {
    return this.maximized_horizontally && this.maximized_vertically;
  }

  get_maximize_flags() {
    // Same packed-flags representation as get_maximized().
    return this.get_maximized();
  }
}

export class Workspace extends withSignals(class {}, { kind: "Meta.Workspace" }) {
  constructor(params = {}) {
    super();
    this._index = params.index || 0;
    this._windows = [];
  }

  // A workspace of a mock workspace manager has its position in the manager's
  // list (_list), as meta_workspace_index() does. Mutter fails an assertion and
  // returns -1 for a workspace no longer listed (a removed one); this throws.
  index() {
    if (!this._list) return this._index;
    const index = this._list.indexOf(this);
    if (index < 0) throw new Error("meta_workspace_index: assertion 'ret >= 0' failed");
    return index;
  }

  list_windows() {
    return this._windows;
  }

  get_work_area_for_monitor(monitorIndex) {
    // Return default work area for monitor
    return new Rectangle({ x: monitorIndex * 1920, y: 0, width: 1920, height: 1080 });
  }

  activate_with_focus(window, timestamp) {
    // Mock activation
  }
}

// Enums and constants
export const WindowType = {
  NORMAL: 0,
  DESKTOP: 1,
  DOCK: 2,
  DIALOG: 3,
  MODAL_DIALOG: 4,
  TOOLBAR: 5,
  MENU: 6,
  UTILITY: 7,
  SPLASHSCREEN: 8,
  DROPDOWN_MENU: 9,
  POPUP_MENU: 10,
  TOOLTIP: 11,
  NOTIFICATION: 12,
  COMBO: 13,
  DND: 14,
  OVERRIDE_OTHER: 15,
};

export const WindowClientType = {
  WAYLAND: 0,
  X11: 1,
};

export const DisplayDirection = {
  UP: 0,
  DOWN: 1,
  LEFT: 2,
  RIGHT: 3,
};

export const MotionDirection = {
  UP: 0,
  DOWN: 1,
  LEFT: 2,
  RIGHT: 3,
  UP_LEFT: 4,
  UP_RIGHT: 5,
  DOWN_LEFT: 6,
  DOWN_RIGHT: 7,
};

export const Side = {
  LEFT: 1 << 0,
  RIGHT: 1 << 1,
  TOP: 1 << 2,
  BOTTOM: 1 << 3,
};

export const MaximizeFlags = {
  HORIZONTAL: 1 << 0,
  VERTICAL: 1 << 1,
  BOTH: (1 << 0) | (1 << 1),
};

export const GrabOp = {
  NONE: 0,
  MOVING: 1,
  MOVING_UNCONSTRAINED: 1 | 1024,
  KEYBOARD_MOVING: 19,
  RESIZING_NW: 2,
  RESIZING_N: 3,
  RESIZING_NE: 4,
  RESIZING_E: 5,
  RESIZING_SE: 6,
  RESIZING_S: 7,
  RESIZING_SW: 8,
  RESIZING_W: 9,
  KEYBOARD_RESIZING_UNKNOWN: 10,
  KEYBOARD_RESIZING_N: 11,
  KEYBOARD_RESIZING_S: 12,
  KEYBOARD_RESIZING_E: 13,
  KEYBOARD_RESIZING_W: 14,
  KEYBOARD_RESIZING_NW: 15,
  KEYBOARD_RESIZING_NE: 16,
  KEYBOARD_RESIZING_SE: 17,
  KEYBOARD_RESIZING_SW: 18,
  // A distinct value (real Mutter uses bitfield values; tests only need
  // identity). WINDOW_BASE = window-decoration drag.
  WINDOW_BASE: 1024,
};

export const TabList = {
  NORMAL: 0,
  DOCKS: 1,
  GROUP: 2,
  NORMAL_ALL: 3,
};

export const KeyBindingFlags = {
  NONE: 0,
  IS_REVERSED: 1,
  PER_WINDOW: 4,
};

export const KeyBindingAction = {
  NONE: 0,
};

export function external_binding_name_for_action(action) {
  return `binding-${action}`;
}

// Module-level Wayland flag (default false) so tests can exercise the Wayland
// buffer-scale paths that production guards behind is_wayland_compositor().
let _wayland = false;
export function is_wayland_compositor() {
  return _wayland;
}
export function __setWayland(value) {
  _wayland = value;
}

export default {
  WindowClientType,
  Rectangle,
  Window,
  WindowActor,
  Workspace,
  WindowType,
  DisplayDirection,
  MotionDirection,
  Side,
  MaximizeFlags,
  GrabOp,
  TabList,
  KeyBindingFlags,
  KeyBindingAction,
  external_binding_name_for_action,
  is_wayland_compositor,
  __setWayland,
};
