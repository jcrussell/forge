/**
 * Global setup helpers for GNOME Shell mocks
 *
 * Factory functions for creating mock GNOME global objects (display, workspace_manager, etc.)
 * that are used across test files. Use installGnomeGlobals() for one-liner setup.
 */

import { vi } from "vitest";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { _parentActor } from "../gnome/St.js";
import { Workspace, Rectangle, crash } from "../gnome/Meta.js";
import { addSignalSupport, JS_EMITTER } from "./signalMixin.js";

/**
 * Default monitor geometry
 */
export const DEFAULT_MONITOR_GEOMETRY = { x: 0, y: 0, width: 1920, height: 1080 };

/**
 * Create a mock display object
 * @param {Object} options - Configuration options
 * @param {number} [options.monitorCount=1] - Number of monitors
 * @param {(string | string[])[]} [options.connectors] - The connector of each monitor, or the
 *   connectors of one that mirrors several; by default DP-1, DP-2, ...
 * @param {Object[]} [options.monitorGeometries] - Array of monitor geometries
 * @param {Function} [options.getFocusWindow] - Custom get_focus_window implementation
 * @returns {Object} Mock display object
 */
export function createMockDisplay(options = {}) {
  const { monitorCount = 1, monitorGeometries = null, getFocusWindow = () => null } = options;
  const connectors =
    options.connectors ?? Array.from({ length: monitorCount }, (_, i) => `DP-${i + 1}`);

  // Generate geometries for each monitor if not provided
  const geometries =
    monitorGeometries ||
    Array.from({ length: monitorCount }, (_, i) => ({
      x: i * DEFAULT_MONITOR_GEOMETRY.width,
      y: 0,
      width: DEFAULT_MONITOR_GEOMETRY.width,
      height: DEFAULT_MONITOR_GEOMETRY.height,
    }));

  const display = {
    // Test hook: the connectors of the monitors there are (changeMonitors)
    _connectors: connectors,
    get_workspace_manager: vi.fn(),
    get_n_monitors: vi.fn(() => display._connectors.length),
    get_focus_window: vi.fn(getFocusWindow),
    get_current_monitor: vi.fn(() => 0),
    get_current_time: vi.fn(() => 12345),
    get_monitor_geometry: vi.fn((index) => {
      // A real Display returns null for an invalid index. Honor an explicit null
      // slot in monitorGeometries so strict tests can exercise that path; a real
      // index still falls back to geometries[0] as before.
      const geom = index in geometries ? geometries[index] : geometries[0];
      return geom == null ? null : new Rectangle(geom);
    }),
    // Mutter maps a rect to the monitor it most overlaps (center fallback). Used
    // by move() to resolve the target monitor's work area for the off-screen
    // clamp. Defaults to 0 when the rect sits outside every monitor.
    get_monitor_index_for_rect: vi.fn((rect) => {
      // GJS rejects a plain object where GI takes a boxed Mtk.Rectangle.
      if (!(rect instanceof Rectangle)) {
        throw new TypeError("Object is not a subclass of GObject_Boxed, it's a Object");
      }
      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      // monitorGeometries may be an array or an object keyed by index.
      const idx = Object.values(geometries).findIndex(
        (g) => g && cx >= g.x && cx < g.x + g.width && cy >= g.y && cy < g.y + g.height
      );
      return idx === -1 ? 0 : idx;
    }),
    get_monitor_scale: vi.fn(() => 1),
    get_primary_monitor: vi.fn(() => 0),
    get_monitor_neighbor_index: vi.fn((index) => {
      if (index < 0 || index >= display.get_n_monitors())
        crash(`get_monitor_neighbor_index(${index})`);
      return -1;
    }),
    get_tab_list: vi.fn(() => []),
    sort_windows_by_stacking: vi.fn((windows) => windows),
  };
  return addSignalSupport(display, "Meta.Display");
}

/**
 * Create a mock monitor manager (global.backend.get_monitor_manager()). A connector keeps
 * its Meta.Monitor object from one configuration to the next.
 * @param {Object} display - The mock display, whose connectors it has
 * @returns {Object} Mock monitor manager
 */
export function createMockMonitorManager(display) {
  const known = new Map();
  const monitor = (connector) => {
    if (!known.has(connector)) known.set(connector, { get_connector: () => connector });
    return known.get(connector);
  };
  const manager = {
    get_monitors: vi.fn(() => display._connectors.flat().map(monitor)),
    get_logical_monitors: vi.fn(() =>
      display._connectors.map((connector, i) => ({
        get_number: () => i,
        get_monitors: () => [connector].flat().map(monitor),
      }))
    ),
  };
  return addSignalSupport(manager, "Meta.MonitorManager");
}

/**
 * The monitors change to those on `connectors`, as Mutter tells of it (GNOME 49 to 51):
 * monitors-changing with every window still where it was, each window's move in the order of
 * `moves`, monitors-changed, then the new work areas. Mutter can tell of a window that
 * stays on its monitor too. With no monitor left the windows are on none, untold.
 * @param {(string | string[])[]} connectors
 * @param {[Object, number][]} moves - Each window and the monitor it is on afterwards
 */
export function changeMonitors(connectors, moves) {
  const { display } = global;
  const manager = global.backend.get_monitor_manager();
  display._connectors = connectors;
  manager.emit("monitors-changing", manager);
  for (const [metaWindow, monitor] of moves) {
    metaWindow._monitor = monitor;
    if (monitor >= 0) display.emit("window-entered-monitor", display, monitor, metaWindow);
  }
  manager.emit("monitors-changed", manager);
  display.emit("workareas-changed", display);
}

/**
 * Create a mock workspace manager
 *
 * Its workspaces report their position in its list as their index(), and
 * append_new_workspace, remove_workspace and reorder_workspace change the list
 * and emit the manager's signals in the order meta-workspace-manager.c does.
 * Like every mock emit, they pass the emitter as the first argument.
 *
 * @param {Object} options - Configuration options
 * @param {number} [options.workspaceCount=1] - Number of workspaces
 * @param {number} [options.activeWorkspaceIndex=0] - Active workspace index
 * @param {Workspace[]} [options.workspaces] - Pre-created workspace objects
 * @returns {Object} Mock workspace manager and workspaces array
 */
export function createMockWorkspaceManager(options = {}) {
  const { workspaceCount = 1, activeWorkspaceIndex = 0, workspaces = null } = options;

  // Create workspaces if not provided
  const wsArray =
    workspaces || Array.from({ length: workspaceCount }, (_, i) => new Workspace({ index: i }));
  for (const ws of wsArray) ws._list = wsArray;
  let active = wsArray[activeWorkspaceIndex];

  const workspaceManager = {
    get_n_workspaces: vi.fn(() => wsArray.length),
    get_workspace_by_index: vi.fn((i) => wsArray[i] ?? null),
    get_active_workspace_index: vi.fn(() => wsArray.indexOf(active)),
    get_active_workspace: vi.fn(() => active),
    // append_workspace_internal: activating comes before workspace-added
    append_new_workspace: vi.fn((activate) => {
      const ws = new Workspace();
      ws._list = wsArray;
      wsArray.push(ws);
      if (activate) {
        active = ws;
        workspaceManager.emit("active-workspace-changed", workspaceManager);
      }
      workspaceManager.emit("workspace-added", workspaceManager, wsArray.length - 1);
      return ws;
    }),
    // remove_workspace_internal: relocate the windows to a neighbour, activate
    // it if the removed workspace was active, drop it from the list, emit
    // active-workspace-changed if the active index shifted, then
    // workspace-removed with the index it had. Each window it relocates
    // (set_workspace_state) is added to the neighbour, which emits
    // window-added (meta_workspace_add_window), then emits workspace-changed.
    remove_workspace: vi.fn((ws) => {
      const index = wsArray.indexOf(ws);
      if (index < 0 || wsArray.length === 1) return;
      const neighbour = wsArray[index - 1] ?? wsArray[index + 1];
      for (const metaWindow of [...ws._windows]) {
        ws._windows.splice(ws._windows.indexOf(metaWindow), 1);
        metaWindow.change_workspace?.(neighbour);
        neighbour._windows.push(metaWindow);
        neighbour.emit("window-added", neighbour, metaWindow);
        metaWindow.emit?.("workspace-changed", metaWindow);
      }
      if (ws === active) {
        active = neighbour;
        workspaceManager.emit("active-workspace-changed", workspaceManager);
      }
      const activeIndexChanged = index < wsArray.indexOf(active);
      wsArray.splice(index, 1);
      if (activeIndexChanged) workspaceManager.emit("active-workspace-changed", workspaceManager);
      workspaceManager.emit("workspace-removed", workspaceManager, index);
    }),
    // Mutter's meta_workspace_manager_reorder_workspace: move the workspace,
    // emit active-workspace-changed if the active index moved, then
    // notify::workspace-index on each workspace whose index changed, then
    // workspaces-reordered (no arguments, no per-window signal).
    reorder_workspace: vi.fn((workspace, newIndex) => {
      const index = wsArray.indexOf(workspace);
      if (index === -1 || newIndex === index) return;
      const activeIndex = wsArray.indexOf(active);
      wsArray.splice(index, 1);
      wsArray.splice(newIndex, 0, workspace);
      if (wsArray.indexOf(active) !== activeIndex) {
        workspaceManager.emit("active-workspace-changed", workspaceManager);
      }
      for (let i = Math.min(index, newIndex); i <= Math.max(index, newIndex); i++) {
        wsArray[i].emit("notify::workspace-index");
      }
      workspaceManager.emit("workspaces-reordered", workspaceManager);
    }),
  };
  addSignalSupport(workspaceManager, "Meta.WorkspaceManager");

  return { workspaceManager, workspaces: wsArray };
}

/**
 * Create a mock window_group object
 * @returns {Object} Mock window_group
 */
export function createMockWindowGroup() {
  const children = [];
  // Clutter's add/remove_child reparent the actor, so St.Widget.get_parent()
  // reports the container. A mock that never set the back-reference
  // silently skips a removal through get_parent().remove_child() (forge-21xq).
  const group = {
    _children: children,
    get_children: vi.fn(() => [...children]),
    contains: vi.fn((child) => children.includes(child)),
    add_child: vi.fn((child) => {
      if (children.includes(child)) return;
      _parentActor(child, group);
      children.push(child);
    }),
    insert_child_above: vi.fn((child, sibling) => {
      if (children.includes(child)) return;
      _parentActor(child, group);
      const index = children.indexOf(sibling);
      children.splice(index === -1 ? children.length : index + 1, 0, child);
    }),
    insert_child_below: vi.fn((child, sibling) => {
      if (children.includes(child)) return;
      _parentActor(child, group);
      const index = children.indexOf(sibling);
      children.splice(index === -1 ? children.length : index, 0, child);
    }),
    remove_child: vi.fn((child) => {
      const index = children.indexOf(child);
      if (index !== -1) children.splice(index, 1);
      if (child && child._parent === group) child._parent = null;
    }),
    // Clutter restacks a child just above `sibling` (or on top when it's null)
    set_child_above_sibling: vi.fn((child, sibling) => {
      const index = children.indexOf(child);
      if (index === -1) return;
      children.splice(index, 1);
      const at = sibling ? children.indexOf(sibling) + 1 : children.length;
      children.splice(at, 0, child);
    }),
    // ...and just below `sibling` (or at the bottom when it's null)
    set_child_below_sibling: vi.fn((child, sibling) => {
      const index = children.indexOf(child);
      if (index === -1) return;
      children.splice(index, 1);
      const at = sibling ? children.indexOf(sibling) : 0;
      children.splice(at, 0, child);
    }),
  };
  return group;
}

/**
 * Create a mock stage object
 * @param {Object} options - Configuration options
 * @param {number} [options.width=1920] - Stage width
 * @param {number} [options.height=1080] - Stage height
 * @returns {Object} Mock stage
 */
export function createMockStage(options = {}) {
  const { width = 1920, height = 1080 } = options;
  let keyFocus = null;
  return {
    get_width: vi.fn(() => width),
    get_height: vi.fn(() => height),
    get_key_focus: vi.fn(() => keyFocus),
    set_key_focus: vi.fn((actor) => {
      keyFocus = actor;
    }),
    // Clutter's pick over windows whose input region fills their frame: the surface actor of
    // the topmost shown window whose frame rect contains the point, a child of its window
    // actor. Stub it for a click-through window.
    get_actor_at_pos: vi.fn((_pickMode, x, y) => {
      const windowActor = (global.get_window_actors?.() ?? []).findLast((actor) => {
        const metaWindow = actor.meta_window;
        if (!metaWindow || actor.visible === false || metaWindow.minimized) return false;
        const { x: wx, y: wy, width, height } = metaWindow.get_frame_rect();
        return x >= wx && x <= wx + width && y >= wy && y <= wy + height;
      });
      return windowActor ? { get_parent: () => windowActor } : null;
    }),
  };
}

/**
 * Create a mock overview object
 * @param {Object} options - Configuration options
 * @param {boolean} [options.visible=false] - Whether overview is visible
 * @returns {Object} Mock overview
 */
export function createMockOverview(options = {}) {
  const { visible = false } = options;
  return addSignalSupport({ visible }, JS_EMITTER);
}

/**
 * Install all GNOME globals in one call
 *
 * @param {Object} options - Configuration options
 * @param {Object} [options.display] - Display options (see createMockDisplay)
 * @param {Object} [options.workspaceManager] - Workspace manager options (see createMockWorkspaceManager)
 * @param {Object} [options.windowGroup] - Window group options (or false to skip)
 * @param {Object} [options.stage] - Stage options (or false to skip)
 * @param {Object} [options.overview] - Overview options (or false to skip)
 * @returns {Object} Object containing all created mocks and a cleanup function
 *
 * @example
 * // Simple usage
 * let ctx;
 * beforeEach(() => { ctx = installGnomeGlobals(); });
 * afterEach(() => { ctx.cleanup(); });
 *
 * @example
 * // With options
 * const ctx = installGnomeGlobals({
 *   display: { monitorCount: 2 },
 *   workspaceManager: { workspaceCount: 3 }
 * });
 */
export function installGnomeGlobals(options = {}) {
  const displayOpts = options.display || {};
  const wmOpts = options.workspaceManager || {};

  // Create display
  const display = createMockDisplay(displayOpts);

  // Create workspace manager and link to display
  const { workspaceManager, workspaces } = createMockWorkspaceManager(wmOpts);
  display.get_workspace_manager.mockReturnValue(workspaceManager);

  // Install globals
  global.display = display;
  global.workspace_manager = workspaceManager;
  const monitorManager = createMockMonitorManager(display);
  global.backend = { get_monitor_manager: () => monitorManager };
  // Shell window-manager (minimize/unminimize/show-tile-preview signals).
  global.window_manager = addSignalSupport({}, "Shell.WM");

  // Optional globals
  let windowGroup = null;
  if (options.windowGroup !== false) {
    windowGroup = createMockWindowGroup();
    global.window_group = windowGroup;
  }

  let stage = null;
  if (options.stage !== false) {
    stage = createMockStage(options.stage || {});
    global.stage = stage;
  }

  let overview = null;
  if (options.overview !== false) {
    // Reset the overview of the mocked ui/main.js module in place: lib/ reads
    // it through `import * as Main`, so a new object would not reach it
    // (forge-7u3).
    overview = Object.assign(Main.overview, createMockOverview(options.overview || {}));
  }

  // Common global functions
  global.get_current_time = vi.fn(() => 12345);
  global.get_pointer = vi.fn(() => [0, 0, 0]);
  global.get_window_actors = vi.fn(() => []);

  // Cleanup function
  const cleanup = () => {
    vi.clearAllTimers();
    delete global.display;
    delete global.workspace_manager;
    delete global.backend;
    delete global.window_manager;
    delete global.window_group;
    delete global.stage;
    delete global.get_current_time;
    delete global.get_pointer;
    delete global.get_window_actors;
    Main.overview.visible = false;
  };

  return {
    display,
    workspaceManager,
    workspaces,
    windowGroup,
    stage,
    overview,
    cleanup,
  };
}

export default {
  DEFAULT_MONITOR_GEOMETRY,
  createMockDisplay,
  createMockWorkspaceManager,
  createMockWindowGroup,
  createMockStage,
  createMockOverview,
  installGnomeGlobals,
};
