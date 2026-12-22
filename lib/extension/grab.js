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
 */

import Meta from "gi://Meta";
import St from "gi://St";

import { Logger } from "../shared/logger.js";
import * as Compat from "./compat.js";
import * as Utils from "./utils.js";
import { GRAB_TYPES, WINDOW_MODES } from "./window.js";

/** @typedef {import("./tree.js").Node} Node */
/** @typedef {import("./window.js").WindowManager} WindowManager */
/** @typedef {{x: number, y: number, width: number, height: number}} Rect */

/**
 * What a grab is in. Mutter runs one pointer grab at a time and resize() one
 * keyboard resize, so the window manager keeps one Grab.
 */
export const GRAB_STATES = Object.freeze({
  IDLE: "IDLE",
  /** A tile is dragged: it may drop on another window when the grab ends */
  MOVE_TILE: "MOVE_TILE",
  /** A move that drops nothing: a float, an untracked window, an op that is no move or resize */
  MOVE_FLOAT: "MOVE_FLOAT",
  /** A pointer resize: the neighbours follow the edge while it runs */
  RESIZE: "RESIZE",
  /** A keyboard resize, until the debounced end after the last press */
  KEY_RESIZE: "KEY_RESIZE",
});

const { IDLE, MOVE_TILE, MOVE_FLOAT, RESIZE, KEY_RESIZE } = GRAB_STATES;

/** The Timers key of a keyboard resize's debounced end */
export const KEY_END = "manual-resize-end";

/** How long after the last key press a keyboard resize ends (Bug #532) */
const KEY_END_MS = 120;

/**
 * The grab in progress, from Mutter's grab-op-begin to its grab-op-end, or from
 * a keyboard resize's first press to its debounced end. Each event the window
 * manager sees during one is a method here that does its own work; release()
 * is the one way out, and resets every field.
 *
 * A record field is written only in this file (eslint no-restricted-syntax);
 * the window manager reads them.
 */
export class Grab {
  /** @type {string} one of GRAB_STATES */
  state = IDLE;
  /** @type {Meta.Window | null} the grabbed window */
  window = null;
  /** @type {Node | null} the grabbed window's node */
  node = null;
  /** @type {Meta.GrabOp | null} the op of the last begin or key press */
  op = null;
  /** @type {Rect | null} the frame at the begin: an end there was Escape */
  startFrame = null;
  /** @type {number[] | null} the pointer at the begin (getDragPointer) */
  startPointer = null;
  /** @type {Rect | null} the node's rect at the begin, less the gaps */
  initRect = null;
  /** @type {Map<Node, Rect> | null} the resize pairs' rects when the resize first reached them */
  pairInitRects = null;
  /** @type {Map<Node, Rect> | null} the enclosing stacked/tabbed containers' rects at the begin */
  ancestorRects = null;
  /** @type {boolean} a keyboard resize the render lays out with the neighbours */
  laidOut = false;
  /** @type {any} the drop preview actor */
  preview = null;
  /** @type {Node | null} the window under the pointer at the last motion */
  target = null;

  /** @param {WindowManager} wm */
  constructor(wm) {
    this._wm = wm;
  }

  /** Every field back to where a new Grab starts */
  _reset() {
    this.state = IDLE;
    this.window = null;
    this.node = null;
    this.op = null;
    this.startFrame = null;
    this.startPointer = null;
    this.initRect = null;
    this.pairInitRects = null;
    this.ancestorRects = null;
    this.laidOut = false;
    this.preview = null;
    this.target = null;
  }

  /**
   * A tile drag freezes the render: the tree would close the dragged tile's
   * slot under it. The freeze is the state, so every way out of MOVE_TILE
   * (release, tilingOff) lifts it.
   */
  get freezesRender() {
    return this.state === MOVE_TILE;
  }

  /** Whether `node` is the window this grab holds */
  holds(node) {
    return this.state !== IDLE && !!node && node === this.node;
  }

  /**
   * Mutter's grab-op-begin, and each keyboard resize press (keyResize). The
   * grab acts on the window Mutter grabbed, focused or not (forge-1kwe).
   * @param {Meta.Window | null} window
   * @param {Meta.GrabOp} op
   */
  begin(window, op) {
    // Not a grab: Mutter never begins one with this op (meta_window_drag_begin
    // asserts it), but Dash to Panel emits the signal with a null window and op
    // when an app icon is clicked, and no grab-op-end follows. Taken for a grab, it
    // would let go of a keyboard resize before its end, and nothing would end it.
    if (op === Meta.GrabOp.NONE) return;

    const wm = this._wm;
    // A keyboard resize of the same window goes on from its snapshot (a held
    // key, or a pointer grab within the debounce: bug-532, forge-5v6); any other
    // grab still held lets go first. Mutter pairs each begin with an end, so
    // only a missed end leaves a pointer grab held here (forge-h6z9, forge-zr6f).
    if (this.state !== IDLE && !(this.state === KEY_RESIZE && this.window === window)) {
      this.release();
    }
    // The debounced end of a keyboard resize must not fire into this grab
    wm.timers.clear(KEY_END);

    this.op = op;
    wm.trackCurrentMonWs();
    // Bug #151: snapshot the pointer so getDragPointer() can tell a real
    // pointer drag (pointer moves) from a touch/stylus drag (pointer parked).
    this.startPointer = wm.getPointer();
    this.window = window;
    const kind = Utils.grabMode(op);
    this.state = kind === GRAB_TYPES.RESIZING ? RESIZE : MOVE_FLOAT;
    const node = window ? wm.findNodeWindow(window) : null;
    if (!window || !node) return;

    const frameRect = window.get_frame_rect();
    // end() drops only a window that left this frame: Escape puts it back.
    this.startFrame = {
      x: frameRect.x,
      y: frameRect.y,
      width: frameRect.width,
      height: frameRect.height,
    };
    this.node = node;
    // forge-spjt: the render's dialog pass (_placeDialogs) stops recentring a
    // dialog the user has placed.
    node.userPlaced = true;
    // Only the keyboard press that lays the window out sets this again (keyResize);
    // a pointer grab within the debounce must not inherit it.
    this.laidOut = false;
    // A dragged tile is out of the layout (tree.dragged) until the grab lets go
    if (kind === GRAB_TYPES.MOVING && node.mode === WINDOW_MODES.TILE) {
      wm.tree.dragged = node;
      this.state = MOVE_TILE;
    }

    if (!this.initRect) this.initRect = Utils.removeGapOnRect(frameRect, wm.calculateGaps(node));

    // Bug #497 (forge-pak): snapshot the enclosing tabbed/stacked containers'
    // start slices so a tab resize maps onto the container consistently while
    // the tree re-renders mid-drag. forge-ue92: keyed by the containers
    // snapshotted here, not found again from parentNode: end() moves the
    // dragged node (moveWindowToPointer) before the grab is released.
    if (!this.ancestorRects) this.ancestorRects = new Map();
    let ancestor = node.parentNode;
    while (ancestor && ancestor.isStackedOrTabbed()) {
      if (!this.ancestorRects.has(ancestor)) this.ancestorRects.set(ancestor, { ...ancestor.rect });
      ancestor = ancestor.parentNode;
    }
  }

  /**
   * The grabbed window moved or changed size (updateMetaPositionSize, with
   * tiling on): preview the drop of a dragged tile, lay a pointer resize's
   * neighbours out, or let go when the window is maximized.
   * @param {string} from what the render is for
   */
  motion(from) {
    const wm = this._wm;
    const node = /** @type {Node} */ (this.node);
    const window = /** @type {Meta.Window} */ (this.window);
    // A dragged tile is not a tile while dragged: Forge neither rejects nor
    // keeps its maximize
    if (this.state === MOVE_TILE) {
      this._previewDrop();
      return;
    }
    // forge-v4wh: a maximize or fullscreen inside the keyboard-resize debounce
    // arrives here. Fed to _handleResizing, the maximized frame would be taken
    // as a resize of half the monitor and skew the split percents for good.
    // A full maximize kept next to tiled neighbours (_keepsMaximizedTile) ends
    // the grab the same way, without the unmaximize.
    const reject = wm._shouldRejectExternalMaximize(node, window);
    const keptBesideNeighbours =
      wm._keepsMaximizedTile(node) &&
      wm._tiledWindowsOnMonitor(wm.tree.findAncestorMonitor(node)).length > 1;
    if (reject || keptBesideNeighbours) {
      this.maximized(reject, from);
    } else if (
      this.state === RESIZE &&
      Compat.getMaximizeFlags(window) === 0 &&
      !(window.is_fullscreen && window.is_fullscreen())
    ) {
      // Lay the neighbours out while the grab runs, so they follow the resized
      // edge instead of jumping when it ends; move() skips the grabbed window.
      // A keyboard resize (KEY_RESIZE) set the percents when the key was pressed.
      if (wm._handleResizing(node)) wm.renderTree("resize-live");
    }
  }

  /**
   * The grabbed window was maximized and the grab ends there: no debounced end
   * or grab-op-end follows that would let go. Unmaximize it when Forge rejects
   * the maximize, then render: move() skips the grabbed window until now.
   * @param {boolean} reject
   * @param {string} from
   */
  maximized(reject, from) {
    const window = this.window;
    this.release();
    if (reject && window) this._wm._unmaximizeOnceDrawn(window);
    this._wm.renderTree(from);
  }

  /** The drop target under the pointer, and its preview */
  _previewDrop() {
    const wm = this._wm;
    const node = /** @type {Node} */ (this.node);
    const target = wm.findNodeWindowAtPointer(node);
    this.target = target;
    if (!target) {
      this.preview?.hide();
      return;
    }
    if (!this.preview) {
      this.preview = new St.Bin();
      global.window_group.add_child(this.preview);
    }
    if (wm.allowDragDropTile()) wm.moveWindowToPointer(node, true);
    else this.preview.hide();
  }

  /**
   * Mutter's grab-op-end, or a keyboard resize's debounced end: drop a dragged
   * tile that left where it began when drag-and-drop tiling allows it, let go,
   * and render. It ends the grab of the window begin took, wherever focus went
   * since (forge-l9xe): a tile drag with no window focused still renders what
   * the drag froze (forge-kg0g). Group focus is the focused window's.
   * @param {Meta.GrabOp | null} op
   */
  end(op) {
    const wm = this._wm;
    const window = this.window;
    if (!window) {
      // A grab of no window, or one already let go (the window closed): still
      // let go, so a stale op cannot defeat the forge-leqs WINDOW_BASE guard in
      // updateMetaWorkspaceMonitor (forge-62ja).
      this.release();
      return;
    }
    const node = wm.findNodeWindow(window);
    try {
      if (this.state === MOVE_TILE && this.holds(node)) {
        // WINDOW_BASE is a grab of the window decoration; COMPOSITOR is a grab the
        // shell asks for, such as the Overview's when Super is pressed.
        const dropOp =
          op === Meta.GrabOp.WINDOW_BASE ||
          op === /** @type {any} */ (Meta.GrabOp).COMPOSITOR ||
          op === Meta.GrabOp.MOVING_UNCONSTRAINED;
        const moved = this._moved(window);
        const allowed = wm.allowDragDropTile();
        this._logDrop(window, op, { dropOp, moved, allowed });
        if (dropOp && moved && allowed) wm.moveWindowToPointer(node);
      }
    } finally {
      // Also when the drop throws: a window left in the drag is out of the
      // layout and keeps its preview on screen until it is dragged again.
      this.release();
      if (Compat.isNotMaximized(window)) wm.renderTree("grab-op-end");
    }
    // Group focus follows focus, not the grab: a dialog focused mid-drag must
    // not be raised under the window the drag let go of.
    const focused = wm.focusMetaWindow && wm.findNodeWindow(wm.focusMetaWindow);
    if (focused) wm.updateGroupFocus(focused);
  }

  /**
   * forge-162k: a window that does not drop where it was dragged (Chrome onto a
   * tabbed container) needs the dragged window's and the target's class and
   * type, the op, and which of the drop's conditions failed.
   * @param {Meta.Window} window
   * @param {Meta.GrabOp | null} op
   * @param {{dropOp: boolean, moved: boolean, allowed: boolean}} conditions
   */
  _logDrop(window, op, { dropOp, moved, allowed }) {
    const describe = (/** @type {Meta.Window | null | undefined} */ w) =>
      w && Utils.isWindowAlive(w) ? `${w.get_wm_class()} (type ${w.get_window_type()})` : "none";
    Logger.debug(
      `grab-op-end: drag of ${describe(window)} onto ${describe(this.target?.nodeValue)}, ` +
        `op ${op}, drop op ${dropOp}, moved ${moved}, drag-drop tiling allowed ${allowed}`
    );
  }

  /**
   * Whether the grabbed window's frame left where it was at the begin. Escape
   * ends Mutter's grab with the same grab-op-end as a release, after putting
   * the frame back at its begin rect (meta-window-drag.c), so a drag that ends
   * there was cancelled and drops nothing, as i3 reverts a tiling drag a key
   * ends. With no begin snapshot the window counts as moved.
   * @param {Meta.Window} window
   */
  _moved(window) {
    const start = this.startFrame;
    if (!start) return true;
    const frame = window.get_frame_rect();
    return (
      frame.x !== start.x ||
      frame.y !== start.y ||
      frame.width !== start.width ||
      frame.height !== start.height
    );
  }

  /**
   * A keyboard resize press of the focused window. A held key presses again
   * and again: each press resizes on from the first press's snapshot, and
   * restarts one debounced end, so the grab stays open for the whole hold and
   * the resize accumulates smoothly (Bug #532, forge-5v6).
   * @param {Meta.Window} window
   * @param {Meta.GrabOp} op
   * @param {number} amount
   */
  keyResize(window, op, amount) {
    const wm = this._wm;
    // A held key resizes from where the previous press laid the window out: on
    // Wayland its frame lags behind until the app has drawn the new size.
    const node = wm.findNodeWindow(window);
    const repeat = this.holds(node) && this.laidOut && node?.renderRect;

    this.begin(window, op);

    const from = repeat || window.get_frame_rect();
    const rect = { x: from.x, y: from.y, width: from.width, height: from.height };
    switch (Utils.directionFromGrab(op)) {
      case Meta.MotionDirection.RIGHT:
        rect.width += amount;
        break;
      case Meta.MotionDirection.LEFT:
        rect.width += amount;
        rect.x -= amount;
        break;
      case Meta.MotionDirection.UP:
        // forge-74em: N/UP grows the TOP edge, so shift y up (mirror of LEFT).
        rect.height += amount;
        rect.y -= amount;
        break;
      case Meta.MotionDirection.DOWN:
        // S/DOWN grows the BOTTOM edge, so y stays put (mirror of RIGHT).
        rect.height += amount;
        break;
    }

    // Before the window is moved: its size-changed (synchronous on X11) must see
    // that this press already set the percents.
    this.state = KEY_RESIZE;

    // A tiled window with a resize pair is laid out with its neighbours by the
    // render, from the size asked for: it stops where a neighbour reaches its
    // minimum size instead of growing over it (forge-ext/forge#546). Otherwise
    // (a float, a lone window, the screen edge) the window is moved directly.
    const laidOut =
      !!node?.isTile() &&
      wm._handleResizing(node, Utils.removeGapOnRect({ ...rect }, wm.calculateGaps(node)));
    if (node) this.laidOut = laidOut;
    if (laidOut) {
      wm.renderTree("keyboard-resize");
    } else {
      wm.move(window, rect, null, {
        skipOffscreenClamp: true,
        commitDuringGrab: true,
        userAction: true,
      });
    }

    wm.timers.timeout(KEY_END, KEY_END_MS, () => this.keyTimeout());
  }

  /** A keyboard resize's debounced end: the last press was a while ago */
  keyTimeout() {
    if (this.state === KEY_RESIZE) this.end(this.op);
  }

  /**
   * The resize pair's rect when the resize first reached it. forge-12f (gh-305):
   * on X11 one move_resize_frame emits several size-changed events, so
   * _handleResizing runs several times a step with a cumulative change; the
   * pair is anchored on its first rect as the window is on initRect, or each
   * pass debits its already-debited rect again.
   * @param {Node} pair
   * @returns {Rect}
   */
  pairInitRect(pair) {
    if (!this.pairInitRects) this.pairInitRects = new Map();
    const rect = this.pairInitRects.get(pair) ?? { ...pair.rect };
    this.pairInitRects.set(pair, rect);
    return rect;
  }

  /**
   * A window leaves (closed, or no longer one Forge manages): let go of it if
   * it is the grabbed one.
   * @param {Meta.Window} window
   */
  gone(window) {
    if (this.state !== IDLE && window === this.window) this.release();
  }

  /**
   * Tiling turned off: every window floats, so a dragged tile drags on as a
   * plain move, which drops nothing and shows no preview.
   */
  tilingOff() {
    if (this.state !== MOVE_TILE) return;
    this._undrag();
    this.state = MOVE_FLOAT;
  }

  /**
   * The tree was rebuilt (reloadTree) and its nodes are new. The new tree has
   * no dragged node and its render must run, so a tile drag lets go of its
   * drag and goes on as a plain move until Mutter's end, which drops nothing
   * (forge-pqmm). Any other grab goes on with its window's new node; the
   * snapshots of the old tree's containers go.
   */
  reload() {
    if (this.state === IDLE) return;
    if (this.state === MOVE_TILE) {
      this._undrag();
      this.state = MOVE_FLOAT;
    }
    this.node = this.window ? this._wm.findNodeWindow(this.window) : null;
    this.pairInitRects = null;
    this.ancestorRects = null;
  }

  /** Forge stops */
  disable() {
    this.release();
  }

  /**
   * Let go: the drop preview comes down, the debounced end is cancelled, the
   * dragged tile is back in the layout and the render runs, and every field
   * resets.
   */
  release() {
    this._undrag();
    this._wm.timers.clear(KEY_END);
    this._reset();
  }

  /** A dragged tile is back in the layout: its preview comes down and the render runs */
  _undrag() {
    const wm = this._wm;
    // Bug #175: the preview always comes down, whatever throws
    if (this.preview) {
      try {
        this.preview.hide();
        if (global.window_group?.contains(this.preview)) {
          global.window_group.remove_child(this.preview);
        }
        this.preview.destroy();
      } catch (e) {
        Logger.warn(`Failed to cleanup preview hint: ${e}`);
      }
    }
    this.preview = null;
    this.target = null;
    // The tree is gone once Forge is disabled
    if (this.state === MOVE_TILE && wm._tree) wm._tree.dragged = null;
  }
}
