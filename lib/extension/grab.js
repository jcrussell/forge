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

import GLib from "gi://GLib";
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
  /**
   * @type {{workspace: Meta.Workspace | null, monitor: number} | null} where a
   * dragged tile was at the begin, its workspace null when it was on all of them.
   * Until the grab lets go the tree takes it to be there (WindowManager._homeOf).
   */
  home = null;
  /** @type {Rect | null} the frame at the begin: an end there was Escape */
  startFrame = null;
  /** @type {number[] | null} the pointer at the begin (getDragPointer) */
  startPointer = null;
  /** @type {Rect | null} the window's frame at the begin, grown by its gaps */
  initRect = null;
  /** @type {Map<Node, Rect> | null} the rects a resize starts from, taken when it first reaches each node */
  pairInitRects = null;
  /** @type {Map<Node, Map<Node, number>> | null} each split a resize wrote to: its tiles' sizes before that */
  startSizes = null;
  /** @type {boolean} a keyboard resize the render lays out with the neighbours */
  laidOut = false;
  /** @type {{width: number, height: number, since: number} | null} the frame's size at a key press, and when a press of this hold first found it (ms) */
  still = null;
  /** @type {boolean} at a key press: the app has had the time to draw the last one */
  drawn = false;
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
    this.home = null;
    this.startFrame = null;
    this.startPointer = null;
    this.initRect = null;
    this.pairInitRects = null;
    this.startSizes = null;
    this.laidOut = false;
    this.still = null;
    this.drawn = false;
    this.preview = null;
    this.target = null;
  }

  /**
   * A tile drag freezes the render: the tree would close the dragged tile's
   * slot under it. The freeze is the state, so every way out of MOVE_TILE
   * (release, untiled) lifts it.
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
    // A grab still held lets go first, so this one starts from the layout as it
    // is now: a keyboard resize within its debounce, or a pointer grab whose end
    // was missed (Mutter pairs each begin with an end; forge-h6z9, forge-zr6f).
    if (this.state !== IDLE) this.release();
    // The debounced end of a keyboard resize must not fire into this grab
    wm.timers.clear(KEY_END);

    this.op = op;
    this.window = window;
    wm.trackCurrentMonWs();
    // Bug #151: snapshot the pointer so getDragPointer() can tell a real
    // pointer drag (pointer moves) from a touch/stylus drag (pointer parked).
    this.startPointer = wm.getPointer();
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
    // A dragged tile is out of the layout (tree.dragged) until the grab lets go
    if (kind === GRAB_TYPES.MOVING && node.mode === WINDOW_MODES.TILE) {
      wm.tree.dragged = node;
      this.state = MOVE_TILE;
      this.home = {
        workspace: window.is_on_all_workspaces() ? null : window.get_workspace(),
        monitor: window.get_monitor(),
      };
    }

    this.initRect = Utils.removeGapOnRect(frameRect, wm.calculateGaps(node));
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

  /**
   * The drop target: what is under the pointer now. Since the last look a window
   * can have opened there, or the target have closed or left the workspace.
   * @param {Node} node the dragged tile
   */
  _findTarget(node) {
    this._wm.trackCurrentMonWs();
    this.target = this._wm.findNodeWindowAtPointer(node);
  }

  /** The drop target under the pointer, and its preview */
  _previewDrop() {
    const wm = this._wm;
    const node = /** @type {Node} */ (this.node);
    this._findTarget(node);
    if (!this.target) {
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
   * tile that left where it began when drag-and-drop tiling allows it, or undo a
   * resize Escape cancelled, let go, and render. It ends the grab of the window
   * begin took, wherever focus went since (forge-l9xe): a tile drag with no
   * window focused still renders what the drag froze (forge-kg0g). Group focus is
   * the focused window's.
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
    let dropped = false;
    try {
      // forge-spjt: the render's dialog pass (_placeDialogs) stops recentring a
      // dialog the user has placed. Escape places nothing.
      if (node && this._moved(window)) node.userPlaced = true;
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
        if (dropOp && moved && allowed) {
          this._findTarget(node);
          dropped = wm.moveWindowToPointer(node);
        }
      } else if (this.state === RESIZE && !this._moved(window)) {
        this._undoResize();
      }
    } finally {
      // Also when the drop throws: a window left in the drag is out of the
      // layout and keeps its preview on screen until it is dragged again.
      this.release(dropped);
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
   * ends, and a resize that ends there resized nothing. With no begin snapshot
   * the window counts as moved.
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
   * and again: each press is a resize by `amount` from where the last one left
   * the layout, whichever way it goes, and restarts one debounced end, so the
   * hold ends once (Bug #532, forge-5v6).
   * @param {Meta.Window} window
   * @param {Meta.GrabOp} op
   * @param {number} amount
   */
  keyResize(window, op, amount) {
    const wm = this._wm;
    const node = wm.findNodeWindow(window);
    const last = this.state === KEY_RESIZE && window === this.window ? this.still : null;
    this.begin(window, op);
    // As in end(), but now: the app may draw it late, and another grab may cut it short
    if (node) node.userPlaced = true;

    // On Wayland the frame lags behind until the app has drawn the last press. A
    // tile resizes from its slot, by what `rect` differs from the frame
    // (_handleResizing), so only `amount` counts.
    const { x, y, width, height } = window.get_frame_rect();
    const rect = { x, y, width, height };
    // Nothing tells a frame the app has yet to draw from one it will not shrink
    // (_refusedSlot) but time: that of a hold's end, unchanged through the hold
    const now = GLib.get_monotonic_time() / 1000;
    const same = last?.width === width && last?.height === height;
    this.still = { width, height, since: last && same ? last.since : now };
    this.drawn = !last || now - this.still.since >= KEY_END_MS;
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
   * The rect of a node on either side of the resized edge when the resize first
   * reached it. forge-12f (gh-305): on X11 one move_resize_frame emits several
   * size-changed events, so _handleResizing runs several times a step with a
   * cumulative change; both sides are anchored on their first rects as the
   * window is on initRect, or each pass debits an already-debited rect again.
   * Both are taken at the first event, so they are of one layout.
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
   * The layout changed under a resize: it goes on from the slots there are now,
   * and from `rect`, the grabbed window's frame now, grown by its gaps. What it
   * undoes when cancelled stays (startSizes).
   * @param {Rect} rect
   */
  restartResize(rect) {
    this.pairInitRects = null;
    this.initRect = rect;
  }

  /**
   * A resize is about to write the shares of `container`, whose tiles are `sizes`
   * long. The first call for a container counts: it is from before the resize.
   * @param {Node} container
   * @param {Map<Node, number>} sizes
   */
  resizes(container, sizes) {
    if (!this.startSizes) this.startSizes = new Map();
    if (!this.startSizes.has(container)) this.startSizes.set(container, sizes);
  }

  /**
   * Give the tiles of every split the resize wrote to the proportions they had
   * before it, in the room they hold together now: one that opened since keeps
   * its share, and one that left has none (forge-jrvo). A container that
   * auto-split put a tile in since has that tile's place.
   */
  _undoResize() {
    const { tree } = this._wm;
    for (const [container, sizes] of this.startSizes ?? []) {
      const size = (/** @type {Node} */ tile) =>
        sizes.get(tile) ?? [...sizes].find(([was]) => tile.contains(was))?.[1] ?? 0;
      const tiles = tree.getTiledChildren(container.childNodes).filter((tile) => size(tile) > 0);
      const held = tiles.reduce((sum, tile) => sum + tile.percent, 0);
      const total = tiles.reduce((sum, tile) => sum + size(tile), 0);
      if (!(held > 0 && total > 0)) continue;
      tree.setShares(container, new Map(tiles.map((t) => [t, (size(t) / total) * held])));
    }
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
   * `window` stopped being a tile: it minimized or floats, tiling turned off, or
   * the tree it was dragged in is gone. If it is the dragged tile, it drags on as
   * a plain move until Mutter's end, which drops nothing and shows no preview. Its
   * place in the tree waits for that end too, as Escape may take the window back.
   * @param {Meta.Window | null} window
   */
  untiled(window) {
    if (this.state !== MOVE_TILE || window !== this.window) return;
    this._thaw();
    this.state = MOVE_FLOAT;
  }

  /**
   * The tree was rebuilt (reloadTree) and its nodes are new. The new tree has
   * no dragged node and its render must run, so a tile drag is one no more
   * (untiled, forge-pqmm). The grab goes on with its window's new node; the
   * snapshots of the old tree's containers go.
   */
  reload() {
    if (this.state === IDLE) return;
    this.untiled(this.window);
    this.node = this.window ? this._wm.findNodeWindow(this.window) : null;
    // The new tree has the window where it is now
    this.home = null;
    this.pairInitRects = null;
    this.startSizes = null;
  }

  /** Forge stops */
  disable() {
    this.release();
  }

  /**
   * Let go: the drop preview comes down, the debounced end is cancelled, the
   * dragged tile is back in the layout and the render runs, and every field
   * resets.
   * @param {boolean} [dropped] whether a drop placed the dragged tile
   */
  release(dropped = false) {
    this._thaw();
    const { home, window } = this;
    this._wm.timers.clear(KEY_END);
    this._reset();
    // Its node stayed where the drag began, whatever monitors and workspaces the
    // window crossed. A drop has placed it; without one it goes to where its window
    // is now, which after Escape is mostly where it was.
    const node = home && !dropped && this._wm._tree ? this._wm.findNodeWindow(window) : null;
    if (node) this._wm.rehomeToLiveLocation(node);
  }

  /**
   * The dragged tile is back in the layout: its preview comes down and the render runs.
   */
  _thaw() {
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
