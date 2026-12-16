/**
 * Global setup helpers for GNOME Shell mocks
 *
 * Factory functions for creating mock GNOME global objects (display, workspace_manager, etc.)
 * that are used across test files. Use installGnomeGlobals() for one-liner setup.
 */

import { vi } from "vitest";
import { Workspace, Rectangle } from "../gnome/Meta.js";
import { addSignalSupport, connectObject, disconnectObject } from "./signalMixin.js";

/**
 * Default monitor geometry
 */
export const DEFAULT_MONITOR_GEOMETRY = { x: 0, y: 0, width: 1920, height: 1080 };

/**
 * Create a mock display object
 * @param {Object} options - Configuration options
 * @param {number} [options.monitorCount=1] - Number of monitors
 * @param {Object[]} [options.monitorGeometries] - Array of monitor geometries
 * @param {Function} [options.getFocusWindow] - Custom get_focus_window implementation
 * @returns {Object} Mock display object
 */
export function createMockDisplay(options = {}) {
  const { monitorCount = 1, monitorGeometries = null, getFocusWindow = () => null } = options;

  // Generate geometries for each monitor if not provided
  const geometries =
    monitorGeometries ||
    Array.from({ length: monitorCount }, (_, i) => ({
      x: i * DEFAULT_MONITOR_GEOMETRY.width,
      y: 0,
      width: DEFAULT_MONITOR_GEOMETRY.width,
      height: DEFAULT_MONITOR_GEOMETRY.height,
    }));

  return addSignalSupport({
    get_workspace_manager: vi.fn(),
    get_n_monitors: vi.fn(() => monitorCount),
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
    get_monitor_neighbor_index: vi.fn(() => -1),
    get_tab_list: vi.fn(() => []),
    sort_windows_by_stacking: vi.fn((windows) => windows),
  });
}

/**
 * Create a mock workspace manager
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

  let activeIndex = activeWorkspaceIndex;

  const workspaceManager = addSignalSupport({
    get_n_workspaces: vi.fn(() => wsArray.length),
    get_workspace_by_index: vi.fn((i) => wsArray[i] || new Workspace({ index: i })),
    get_active_workspace_index: vi.fn(() => activeIndex),
    get_active_workspace: vi.fn(() => wsArray[activeIndex]),
    // Mutter's meta_workspace_manager_reorder_workspace: move the workspace,
    // emit active-workspace-changed if the active index moved, then
    // notify::workspace-index on each workspace whose index changed, then
    // workspaces-reordered (no arguments, no per-window signal).
    reorder_workspace: vi.fn((workspace, newIndex) => {
      const index = wsArray.indexOf(workspace);
      if (index === -1 || newIndex === index) return;
      const active = wsArray[activeIndex];
      wsArray.splice(index, 1);
      wsArray.splice(newIndex, 0, workspace);
      wsArray.forEach((ws, i) => (ws._index = i));
      const oldActiveIndex = activeIndex;
      activeIndex = wsArray.indexOf(active);
      if (activeIndex !== oldActiveIndex) workspaceManager.emit("active-workspace-changed");
      for (let i = Math.min(index, newIndex); i <= Math.max(index, newIndex); i++) {
        wsArray[i].emit("notify::workspace-index");
      }
      workspaceManager.emit("workspaces-reordered");
    }),
  });

  return { workspaceManager, workspaces: wsArray };
}

/**
 * Create a mock window_group object
 * @returns {Object} Mock window_group
 */
export function createMockWindowGroup() {
  const children = [];
  // Clutter's add/remove_child reparent the actor, so St.Widget.get_parent()
  // reports the container. Production code relies on that to detach an actor it
  // only holds a reference to — Node._destroyDecoration removes its St.BoxLayout
  // via decoration.get_parent().remove_child(), so a mock that never set the
  // back-reference silently skipped every such removal (forge-21xq).
  const group = {
    _children: children,
    get_children: vi.fn(() => [...children]),
    contains: vi.fn((child) => children.includes(child)),
    add_child: vi.fn((child) => {
      if (children.includes(child)) return;
      children.push(child);
      if (child) child._parent = group;
    }),
    insert_child_below: vi.fn((child, sibling) => {
      if (children.includes(child)) return;
      const index = children.indexOf(sibling);
      children.splice(index === -1 ? children.length : index, 0, child);
      if (child) child._parent = group;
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
  const _signals = {};
  return {
    visible,
    _signals,
    connect: vi.fn((signal, callback) => {
      if (!_signals[signal]) _signals[signal] = [];
      const id = Math.random();
      _signals[signal].push({ id, callback });
      return id;
    }),
    disconnect: vi.fn((id) => {
      for (const signal in _signals) {
        _signals[signal] = _signals[signal].filter((s) => s.id !== id);
      }
    }),
    connectObject,
    disconnectObject,
  };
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
  // Shell window-manager (minimize/unminimize/show-tile-preview signals).
  global.window_manager = addSignalSupport({});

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
    if (!global.Main) global.Main = {};
    const fresh = createMockOverview(options.overview || {});
    if (global.Main.overview) {
      // Reset the shared overview in place rather than replacing the reference,
      // so module-namespace readers (window.js:28 `import * as Main`) observe
      // per-test changes. See forge-7u3.
      Object.assign(global.Main.overview, fresh);
    } else {
      global.Main.overview = fresh;
    }
    overview = global.Main.overview;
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
    delete global.window_manager;
    delete global.window_group;
    delete global.stage;
    delete global.get_current_time;
    delete global.get_pointer;
    delete global.get_window_actors;
    // Reset visibility in place; do NOT delete — that would sever the shared
    // reference module readers rely on (forge-7u3).
    if (global.Main && global.Main.overview) global.Main.overview.visible = false;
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
