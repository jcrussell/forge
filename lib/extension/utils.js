/*
 * This file is part of the Forge extension for GNOME
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 * Credits:
 * This file has some code from Dash-To-Panel extension: convenience.js
 * Some code was also adapted from the upstream Gnome Shell source code.
 */

// Gnome imports
import Meta from "gi://Meta";
import St from "gi://St";

// App imports
import { createEnum } from "./enum.js";
import { PIN, PIN_TABLE, holdsPin, nextPin } from "./pin.js";
import { SHELL_MAJOR } from "./shell-version.js";
import { ORIENTATION_TYPES, LAYOUT_TYPES, POSITION } from "./tree.js";
import { GRAB_TYPES } from "./window.js";

// Drop zones for drag-and-drop tiling
export const DROP_ZONES = createEnum(["LEFT", "RIGHT", "TOP", "BOTTOM", "CENTER", "NONE"]);

/**
 * mutter aborts (g_assert) inside get_work_area_current_monitor() when the window
 * has no logical monitor — e.g. a dialog mapped before placement, or during a
 * monitors-changed transition. get_monitor() returns -1 in exactly that case, so
 * gate on it. Returns null when the window has no usable monitor.
 */
export function getWorkAreaSafe(metaWindow) {
  if (!metaWindow || metaWindow.get_monitor() < 0) return null;
  return metaWindow.get_work_area_current_monitor();
}

/**
 * get_monitor_geometry() returns null for an invalid monitor index, and
 * get_current_monitor() can transiently return -1 during monitors-changed /
 * startup. Gate on the index and coerce a null return, so callers get one
 * null-check idiom instead of hand-rolling it at each site.
 */
export function getMonitorGeometrySafe(index) {
  if (index == null || index < 0) return null;
  return global.display.get_monitor_geometry(index) || null;
}

export function resolveX(rectRequest, metaWindow) {
  let metaRect = metaWindow.get_frame_rect();
  let monitorRect = getWorkAreaSafe(metaWindow);
  let val = metaRect.x;
  if (!monitorRect) return val;
  // forge-h0w3: every branch below is work-area relative and the tail adds
  // monitorRect.x back. The fallthrough defaults (an absent x, or an
  // unrecognised string) leave `val` at the ABSOLUTE frame x, which the tail
  // then double-offset — on a secondary monitor at x=1920 that returned
  // 1920 + win.x. Pre-subtracting the origin makes "unspecified" mean "leave the
  // window where it is", matching resolveWidth/resolveHeight.
  val = metaRect.x - monitorRect.x;
  let x = rectRequest.x;
  switch (typeof x) {
    case "string":
      switch (x) {
        case "center":
          val = monitorRect.width * 0.5 - resolveWidth(rectRequest, metaWindow) * 0.5;
          break;
        case "left":
          val = 0;
          break;
        case "right":
          val = monitorRect.width - resolveWidth(rectRequest, metaWindow);
          break;
        default:
          break;
      }
      break;
    case "number":
      val = x;
      break;
    default:
      break;
  }
  val = monitorRect.x + val;
  return val;
}

export function resolveY(rectRequest, metaWindow) {
  let metaRect = metaWindow.get_frame_rect();
  let monitorRect = getWorkAreaSafe(metaWindow);
  let val = metaRect.y;
  if (!monitorRect) return val;
  // forge-h0w3: see resolveX. On the primary monitor the work-area origin is the
  // top-panel height, so an omitted y pushed the window down on every call.
  val = metaRect.y - monitorRect.y;
  let y = rectRequest.y;
  switch (typeof y) {
    case "string":
      switch (y) {
        case "center":
          val = monitorRect.height * 0.5 - resolveHeight(rectRequest, metaWindow) * 0.5;
          break;
        case "top":
          val = 0;
          break;
        case "bottom": // inverse of y=0
          val = monitorRect.height - resolveHeight(rectRequest, metaWindow);
          break;
        default:
          break;
      }
      break;
    case "number":
      val = y;
      break;
    default:
      break;
  }
  val = monitorRect.y + val;
  return val;
}

export function resolveWidth(rectRequest, metaWindow) {
  let metaRect = metaWindow.get_frame_rect();
  let monitorRect = getWorkAreaSafe(metaWindow);
  let val = metaRect.width;
  if (!monitorRect) return val;
  let width = rectRequest.width;
  switch (typeof width) {
    case "number":
      if (Number.isInteger(width) && width != 1) {
        val = width;
      } else {
        let monitorWidth = monitorRect.width;
        val = monitorWidth * width;
      }
      break;
    default:
      break;
  }
  return val;
}

export function resolveHeight(rectRequest, metaWindow) {
  let metaRect = metaWindow.get_frame_rect();
  let monitorRect = getWorkAreaSafe(metaWindow);
  let val = metaRect.height;
  if (!monitorRect) return val;
  let height = rectRequest.height;
  switch (typeof height) {
    case "number":
      if (Number.isInteger(height) && height != 1) {
        val = height;
      } else {
        let monitorHeight = monitorRect.height;
        val = monitorHeight * height;
      }
      break;
    default:
      break;
  }
  return val;
}

export function resolveRect(rectRequest, metaWindow) {
  return {
    x: resolveX(rectRequest, metaWindow),
    y: resolveY(rectRequest, metaWindow),
    width: resolveWidth(rectRequest, metaWindow),
    height: resolveHeight(rectRequest, metaWindow),
  };
}

export function orientationFromDirection(direction) {
  return direction === Meta.MotionDirection.LEFT || direction === Meta.MotionDirection.RIGHT
    ? ORIENTATION_TYPES.HORIZONTAL
    : ORIENTATION_TYPES.VERTICAL;
}

export function orientationFromLayout(layout) {
  switch (layout) {
    case LAYOUT_TYPES.HSPLIT:
    case LAYOUT_TYPES.TABBED:
      return ORIENTATION_TYPES.HORIZONTAL;
    case LAYOUT_TYPES.VSPLIT:
    case LAYOUT_TYPES.STACKED:
      return ORIENTATION_TYPES.VERTICAL;
    default:
      break;
  }
}

export function positionFromDirection(direction) {
  return direction === Meta.MotionDirection.LEFT || direction === Meta.MotionDirection.UP
    ? POSITION.BEFORE
    : POSITION.AFTER;
}

const DIRECTION_STRING_MAP = {
  LEFT: Meta.MotionDirection.LEFT,
  RIGHT: Meta.MotionDirection.RIGHT,
  UP: Meta.MotionDirection.UP,
  DOWN: Meta.MotionDirection.DOWN,
};

export function resolveDirection(directionString) {
  if (directionString) {
    return DIRECTION_STRING_MAP[directionString.toUpperCase()] ?? null;
  }
  return null;
}

export function directionFrom(position, orientation) {
  if (position === POSITION.AFTER) {
    if (orientation === ORIENTATION_TYPES.HORIZONTAL) {
      return Meta.DisplayDirection.RIGHT;
    } else {
      return Meta.DisplayDirection.DOWN;
    }
  } else if (position === POSITION.BEFORE) {
    if (orientation === ORIENTATION_TYPES.HORIZONTAL) {
      return Meta.DisplayDirection.LEFT;
    } else {
      return Meta.DisplayDirection.UP;
    }
  }
}

export function rectContainsPoint(rect, pointP) {
  if (!(rect && pointP)) return false;
  return (
    rect.x <= pointP[0] &&
    pointP[0] <= rect.x + rect.width &&
    rect.y <= pointP[1] &&
    pointP[1] <= rect.y + rect.height
  );
}

/**
 * Whether two rectangles share any area (strict overlap, touching edges do not
 * count). Both rects use the {x, y, width, height} shape.
 */
export function rectsOverlap(a, b) {
  if (!(a && b)) return false;
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

const VERTICAL_GRABS = new Set([
  Meta.GrabOp.RESIZING_N,
  Meta.GrabOp.RESIZING_S,
  Meta.GrabOp.KEYBOARD_RESIZING_N,
  Meta.GrabOp.KEYBOARD_RESIZING_S,
]);

const HORIZONTAL_GRABS = new Set([
  Meta.GrabOp.RESIZING_E,
  Meta.GrabOp.RESIZING_W,
  Meta.GrabOp.KEYBOARD_RESIZING_E,
  Meta.GrabOp.KEYBOARD_RESIZING_W,
]);

export function orientationFromGrab(grabOp) {
  if (VERTICAL_GRABS.has(grabOp)) return ORIENTATION_TYPES.VERTICAL;
  if (HORIZONTAL_GRABS.has(grabOp)) return ORIENTATION_TYPES.HORIZONTAL;
  return ORIENTATION_TYPES.NONE;
}

const BEFORE_GRABS = new Set([
  Meta.GrabOp.RESIZING_W,
  Meta.GrabOp.RESIZING_N,
  Meta.GrabOp.KEYBOARD_RESIZING_W,
  Meta.GrabOp.KEYBOARD_RESIZING_N,
]);

const AFTER_GRABS = new Set([
  Meta.GrabOp.RESIZING_E,
  Meta.GrabOp.RESIZING_S,
  Meta.GrabOp.KEYBOARD_RESIZING_E,
  Meta.GrabOp.KEYBOARD_RESIZING_S,
]);

export function positionFromGrabOp(grabOp) {
  if (BEFORE_GRABS.has(grabOp)) return POSITION.BEFORE;
  if (AFTER_GRABS.has(grabOp)) return POSITION.AFTER;
  return POSITION.UNKNOWN;
}

// Mask to strip META_GRAB_OP_WINDOW_FLAG_UNCONSTRAINED (bit 1024)
const GRAB_OP_UNCONSTRAINED_MASK = ~1024;

export function normalizeGrabOp(grabOp) {
  return grabOp & GRAB_OP_UNCONSTRAINED_MASK;
}

// All resize grab-ops recognized by Forge
const RESIZE_GRAB_OPS = new Set([
  Meta.GrabOp.RESIZING_N,
  Meta.GrabOp.RESIZING_E,
  Meta.GrabOp.RESIZING_W,
  Meta.GrabOp.RESIZING_S,
  Meta.GrabOp.RESIZING_NE,
  Meta.GrabOp.RESIZING_NW,
  Meta.GrabOp.RESIZING_SE,
  Meta.GrabOp.RESIZING_SW,
  Meta.GrabOp.KEYBOARD_RESIZING_N,
  Meta.GrabOp.KEYBOARD_RESIZING_E,
  Meta.GrabOp.KEYBOARD_RESIZING_W,
  Meta.GrabOp.KEYBOARD_RESIZING_S,
  Meta.GrabOp.KEYBOARD_RESIZING_UNKNOWN,
]);

export function allowResizeGrabOp(grabOp) {
  return RESIZE_GRAB_OPS.has(normalizeGrabOp(grabOp));
}

export function grabMode(grabOp) {
  grabOp = normalizeGrabOp(grabOp);
  if (RESIZE_GRAB_OPS.has(grabOp)) {
    return GRAB_TYPES.RESIZING;
  } else if (
    grabOp === Meta.GrabOp.KEYBOARD_MOVING ||
    grabOp === Meta.GrabOp.MOVING ||
    grabOp === Meta.GrabOp.MOVING_UNCONSTRAINED
  ) {
    return GRAB_TYPES.MOVING;
  }
  return GRAB_TYPES.UNKNOWN;
}

export function decomposeGrabOp(grabOp) {
  grabOp = normalizeGrabOp(grabOp);
  switch (grabOp) {
    case Meta.GrabOp.RESIZING_NE:
      return [Meta.GrabOp.RESIZING_N, Meta.GrabOp.RESIZING_E];
    case Meta.GrabOp.RESIZING_NW:
      return [Meta.GrabOp.RESIZING_N, Meta.GrabOp.RESIZING_W];
    case Meta.GrabOp.RESIZING_SE:
      return [Meta.GrabOp.RESIZING_S, Meta.GrabOp.RESIZING_E];
    case Meta.GrabOp.RESIZING_SW:
      return [Meta.GrabOp.RESIZING_S, Meta.GrabOp.RESIZING_W];
    default:
      return [grabOp];
  }
}

const GRAB_TO_DIRECTION = new Map([
  [Meta.GrabOp.RESIZING_E, Meta.MotionDirection.RIGHT],
  [Meta.GrabOp.KEYBOARD_RESIZING_E, Meta.MotionDirection.RIGHT],
  [Meta.GrabOp.RESIZING_W, Meta.MotionDirection.LEFT],
  [Meta.GrabOp.KEYBOARD_RESIZING_W, Meta.MotionDirection.LEFT],
  [Meta.GrabOp.RESIZING_N, Meta.MotionDirection.UP],
  [Meta.GrabOp.KEYBOARD_RESIZING_N, Meta.MotionDirection.UP],
  [Meta.GrabOp.RESIZING_S, Meta.MotionDirection.DOWN],
  [Meta.GrabOp.KEYBOARD_RESIZING_S, Meta.MotionDirection.DOWN],
]);

export function directionFromGrab(grabOp) {
  return GRAB_TO_DIRECTION.get(grabOp);
}

export function removeGapOnRect(rectWithGap, gap) {
  rectWithGap.x -= gap;
  rectWithGap.y -= gap;
  rectWithGap.width += gap * 2;
  rectWithGap.height += gap * 2;
  return rectWithGap;
}

/**
 * A destroyed MetaWindow's GJS wrapper throws on any method call once
 * finalized ("Object Meta.Window ... has been already deallocated");
 * probe with get_id(). Null/undefined are dead by definition. Note the
 * probe cannot detect a disposed-but-not-yet-finalized wrapper - callers
 * should pair it with a structural check (e.g. the node's parentNode).
 */
export function isWindowAlive(metaWindow) {
  if (!metaWindow) return false;
  try {
    metaWindow.get_id();
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * What Forge keeps about one Meta.Window, on the window itself (`_forge`), so
 * it outlives the window's tree node (a tree reload rebuilds the nodes).
 * @typedef {object} WindowState
 * @property {string} pin who holds its always-on-top pin (pin.js); written
 *   through setPin
 * @property {{x: number, y: number, width: number, height: number} | null} requestedRect
 *   the rect move() last asked Mutter for
 * @property {number | null} focusTime when the window last had focus (monotonic),
 *   the order _captureFocusRestore ranks by
 */

/** @returns {WindowState} */
function newWindowState() {
  return { pin: PIN.NONE, requestedRect: null, focusTime: null };
}

/**
 * Forge's state for `metaWindow`: the only way to it (eslint.config.js keeps
 * other `_forge` members off the window).
 * @param {Meta.Window & {_forge?: WindowState}} metaWindow
 * @returns {WindowState}
 */
export function windowState(metaWindow) {
  return (metaWindow._forge ??= newWindowState());
}

/** What a window Forge has kept nothing about reads as; frozen, so no write lands. */
const NO_WINDOW_STATE = Object.freeze(newWindowState());

/**
 * Forge's state for `metaWindow`, to read: unlike windowState it adds no
 * record to a window that has none. A read can reach a finalized wrapper (a
 * sibling ranked while a window closes, forge-dvce), and setting an expando on
 * one makes GJS log a critical.
 * @param {Meta.Window & {_forge?: WindowState}} metaWindow
 * @returns {Readonly<WindowState>}
 */
export function peekWindowState(metaWindow) {
  return metaWindow._forge ?? NO_WINDOW_STATE;
}

/**
 * Forget what Forge kept about a window it lets go of (disable, a window it no
 * longer manages, an unmanaged one). What must outlive the release stays: the
 * pin state, so disable() can still lift Forge's pins after it releases the
 * windows, and the focus time, which orders focus across a re-enable. The
 * record is reset in place, so code holding it across a release still writes
 * the window's state.
 * @param {Meta.Window & {_forge?: WindowState}} metaWindow
 */
export function resetWindowState(metaWindow) {
  const state = windowState(metaWindow);
  Object.assign(state, newWindowState(), { pin: state.pin, focusTime: state.focusTime });
}

/**
 * Move a window's pin state for `event` (pin.js) and make Mutter match it:
 * above while Forge holds the pin, not above once it does not. An event the
 * table does not list for the window's state leaves the window alone. It
 * does not suppress the notify::above it may cause: a caller that does not
 * want it read as the user's runs it in _withSuppressedAboveHandler.
 * @param {Meta.Window} metaWindow
 * @param {string} event a key of pin.js PIN_TABLE
 */
export function setPin(metaWindow, event) {
  const state = windowState(metaWindow);
  const before = state.pin;
  state.pin = nextPin(before, event);
  if (!(before in PIN_TABLE[event])) return;
  if (holdsPin(state.pin)) {
    if (!metaWindow.is_above()) metaWindow.make_above();
  } else if (metaWindow.is_above()) {
    metaWindow.unmake_above();
  }
}

/**
 * Whether `value` is in the comma-separated skip list `settingKey`
 * (workspace-skip-tile, monitor-skip-tile).
 * @param {import('gi://Gio').default.Settings | null | undefined} settings
 * @param {string} settingKey
 * @param {number} value
 */
export function inSkipList(settings, settingKey, value) {
  const skipStr = settings?.get_string(settingKey);
  if (!skipStr || skipStr.trim() === "") return false;
  return skipStr.split(",").some((item) => item.trim() === `${value}`);
}

/**
 * The desktop window: DESKTOP type on X11, and on Wayland the NORMAL "gjs"
 * window Desktop Icons NG maps. Its class is the generic "gjs", shared by any GJS
 * app without a program name, so its title tells it apart: "Desktop Icons N" when
 * created, and "@!x,y;BDHF" after a monitor change. Its shell side reads the
 * letters after ";" as flags, B meaning "keep at the bottom", like a desktop.
 */
export function isDesktopWindow(metaWindow) {
  return (
    metaWindow.get_window_type() === Meta.WindowType.DESKTOP ||
    (metaWindow.wm_class === "gjs" && /^(Desktop Icons |@!.*;\w*B)/.test(metaWindow.title ?? ""))
  );
}

/**
 * A window Mutter still manages. Once a window is unmanaged its compositor
 * actor is gone, and raise()/focus()/activate() on it fail Mutter assertions
 * (meta_window_set_stack_position_no_sync: 'window->stack_position >= 0') on
 * every close, alt-tab or swap (forge-ext/forge#524).
 */
export function isWindowManaged(metaWindow) {
  return isWindowAlive(metaWindow) && metaWindow.get_compositor_private?.() !== null;
}

export function safeRaise(metaWindow) {
  if (isWindowManaged(metaWindow)) metaWindow.raise();
}

export function safeFocus(metaWindow, time) {
  if (isWindowManaged(metaWindow)) metaWindow.focus(time);
}

export function safeActivate(metaWindow, time) {
  if (isWindowManaged(metaWindow)) metaWindow.activate(time);
}

/**
 * Close a window. Its tab outlives it while GNOME Shell plays the close animation,
 * and before Mutter 48.6 and 49.1 a second close then crashes the shell on Wayland.
 */
export function safeDelete(metaWindow, time) {
  if (isWindowManaged(metaWindow)) metaWindow.delete(time);
}

// Credits: PopShell. A given `wmClass` must match exactly, so a title alone
// (e.g. a browser tab named "Forge Settings - GitHub") can't match (forge-cxxo).
export function findWindowWith(title, wmClass) {
  let display = global.display;
  let type = Meta.TabList.NORMAL_ALL;
  let workspaceMgr = display.get_workspace_manager();
  let workspaces = workspaceMgr.get_n_workspaces();

  // forge-m46q: Mutter workspace indices are 0..n-1. This used to run 1..n, so
  // workspace 0 was never scanned and the last iteration passed an out-of-range
  // index — masked only because get_workspace_by_index(n) returns null and
  // get_tab_list(type, null) means "all workspaces", so the accidental final
  // sweep covered workspace 0 at the cost of n redundant full scans.
  for (let wsId = 0; wsId < workspaces; wsId++) {
    let workspace = workspaceMgr.get_workspace_by_index(wsId);
    for (const metaWindow of display.get_tab_list(type, workspace)) {
      if (
        metaWindow.title &&
        title &&
        (metaWindow.title === title || metaWindow.title.includes(title)) &&
        (!wmClass || metaWindow.get_wm_class() === wmClass)
      ) {
        return metaWindow;
      }
    }
  }

  return undefined;
}

const OPPOSITE_DIRECTION_MAP = {
  [Meta.MotionDirection.LEFT]: Meta.MotionDirection.RIGHT,
  [Meta.MotionDirection.RIGHT]: Meta.MotionDirection.LEFT,
  [Meta.MotionDirection.UP]: Meta.MotionDirection.DOWN,
  [Meta.MotionDirection.DOWN]: Meta.MotionDirection.UP,
};

export function oppositeDirectionOf(direction) {
  return OPPOSITE_DIRECTION_MAP[direction];
}

export function _disableDecorations() {
  let decos = global.window_group
    .get_children()
    .filter((a) => /** @type {{ type?: string }} */ (a).type != null);
  decos.forEach((d) => {
    global.window_group.remove_child(d);
    d.destroy();
  });
}

export function dpi() {
  return St.ThemeContext.get_for_stage(
    /** @type {import('gi://Clutter').default.Stage} */ (global.stage)
  ).scale_factor;
}

export function isGnomeGTE(majorVersion) {
  return SHELL_MAJOR >= majorVersion;
}

/**
 * Calculate drop regions for drag-and-drop tiling.
 * Given a target rectangle and a region width ratio, returns five regions:
 * left, right, top, bottom edges and center.
 *
 * @param {Object} targetRect - The target window's frame rectangle {x, y, width, height}
 * @param {number} regionWidth - Ratio of edge region width (0.0-0.5, e.g., 0.3 for 30%)
 * @returns {Object} Object with left, right, top, bottom, center region rectangles
 */
export function calculateDropRegions(targetRect, regionWidth) {
  return {
    left: {
      x: targetRect.x,
      y: targetRect.y,
      width: targetRect.width * regionWidth,
      height: targetRect.height,
    },
    right: {
      x: targetRect.x + targetRect.width * (1 - regionWidth),
      y: targetRect.y,
      width: targetRect.width * regionWidth,
      height: targetRect.height,
    },
    top: {
      x: targetRect.x,
      y: targetRect.y,
      width: targetRect.width,
      height: targetRect.height * regionWidth,
    },
    bottom: {
      x: targetRect.x,
      y: targetRect.y + targetRect.height * (1 - regionWidth),
      width: targetRect.width,
      height: targetRect.height * regionWidth,
    },
    center: {
      x: targetRect.x + targetRect.width * regionWidth,
      y: targetRect.y + targetRect.height * regionWidth,
      width: targetRect.width * (1 - regionWidth * 2),
      height: targetRect.height * (1 - regionWidth * 2),
    },
  };
}

/**
 * Check if a drop zone is horizontal (LEFT or RIGHT).
 * @param {string} zone - DROP_ZONES value
 * @returns {boolean}
 */
export function isHorizontalZone(zone) {
  return zone === DROP_ZONES.LEFT || zone === DROP_ZONES.RIGHT;
}

/**
 * Check if a drop zone is a "before" position (LEFT or TOP).
 * @param {string} zone - DROP_ZONES value
 * @returns {boolean}
 */
export function isBeforeZone(zone) {
  return zone === DROP_ZONES.LEFT || zone === DROP_ZONES.TOP;
}

/**
 * Detect which drop zone the pointer is in.
 * Priority: center first, then left/right before top/bottom.
 *
 * @param {Object} regions - Drop regions from calculateDropRegions()
 * @param {number[]} pointer - Pointer coordinates [x, y]
 * @returns {string} DROP_ZONES value (LEFT, RIGHT, TOP, BOTTOM, CENTER, or NONE)
 */
export function detectDropZone(regions, pointer) {
  if (rectContainsPoint(regions.center, pointer)) {
    return DROP_ZONES.CENTER;
  }
  if (rectContainsPoint(regions.left, pointer)) {
    return DROP_ZONES.LEFT;
  }
  if (rectContainsPoint(regions.right, pointer)) {
    return DROP_ZONES.RIGHT;
  }
  if (rectContainsPoint(regions.top, pointer)) {
    return DROP_ZONES.TOP;
  }
  if (rectContainsPoint(regions.bottom, pointer)) {
    return DROP_ZONES.BOTTOM;
  }
  return DROP_ZONES.NONE;
}
