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

// Gnome imports
import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import GObject from "gi://GObject";
import Meta from "gi://Meta";
import Mtk from "gi://Mtk";
import St from "gi://St";

// Gnome Shell imports
import * as Main from "resource:///org/gnome/shell/ui/main.js";

// Shared state
import { Logger } from "../shared/logger.js";

// App imports
import { createEnum } from "./enum.js";
import * as Utils from "./utils.js";
import { PIN, nextPin } from "./pin.js";
import {
  calculateDropRegions,
  detectDropZone,
  DROP_ZONES,
  isHorizontalZone,
  isBeforeZone,
} from "./utils.js";
import {
  Tree,
  Queue,
  Node,
  POSITION,
  LAYOUT_TYPES,
  ORIENTATION_TYPES,
  NODE_TYPES,
} from "./tree.js";
import { PREFS_TITLE } from "../shared/settings.js";
import { CommandHandler } from "./command.js";
import { DecorationManager } from "./decoration.js";
import { FocusManager } from "./focus.js";
import * as Compat from "./compat.js";
import { SHELL_MAJOR } from "./shell-version.js";

/** @typedef {import('../../extension.js').default} ForgeExtension */
/**
 * A window's compositor actor (Clutter.Actor) carrying Forge's per-window bookkeeping
 * expandos: the tiled/split border Bins and the actor-level signal-handler ids that
 * get_compositor_private() returns untyped. Cast the compositor actor to this at the
 * point of retrieval so the attached fields are visible.
 * @typedef {import('gi://Clutter').default.Actor & {
 *   border?: St.Bin,
 *   splitBorder?: St.Bin,
 *   actorSignals?: number[],
 * }} ForgeActor
 */
/**
 * A Meta.Window carrying Forge's window-level bookkeeping expandos: signal-handler
 * ids, the stacked-raise debounce source id and the first-frame guard
 * (_awaitFirstFrame). The rest of what Forge keeps about a window is its
 * record, Utils.windowState.
 * @typedef {Meta.Window & {
 *   windowSignals?: number[],
 *   forgeAwaitingFirstFrame?: boolean,
 *   forgeNewDialog?: boolean,
 *   _forgeStackTimeoutId?: number,
 * }} ForgeMetaWindow
 */
/**
 * Meta.GrabOp members that exist on some supported GNOME versions but are absent
 * from the meta-13 (GNOME 45) typings. Accessing them through this keeps the
 * version probes type-checked without asserting the members are always present
 * (they resolve to undefined where the running Mutter lacks them).
 * @typedef {typeof Meta.GrabOp & { COMPOSITOR?: number, RESIZING_UNKNOWN?: number }} GrabOpCompat
 */

export const WINDOW_MODES = createEnum(["FLOAT", "TILE", "GRAB_TILE", "DEFAULT"]);

// Simplify the grab modes
export const GRAB_TYPES = createEnum(["RESIZING", "MOVING", "UNKNOWN"]);

// forge-zlg: golden-ratio reciprocal (1/φ). The focused window claims this share
// of its split pair; the pair gets the remainder (1 - GOLDEN).
const GOLDEN = 0.6180339887;

// Bug #351 fix: Window types that shouldn't be tiled (browser popups, tooltips, etc.)
const INVALID_WINDOW_TYPES = new Set([
  Meta.WindowType.UTILITY,
  Meta.WindowType.POPUP_MENU,
  Meta.WindowType.DROPDOWN_MENU,
  Meta.WindowType.TOOLTIP,
]);

const VALID_WINDOW_TYPES = new Set([
  Meta.WindowType.NORMAL,
  Meta.WindowType.MODAL_DIALOG,
  Meta.WindowType.DIALOG,
]);

/**
 * Disconnect all signals from a target and clear the array
 * @param {Object} target - The object to disconnect signals from
 * @param {number[] | null | undefined} signals - Array of signal IDs
 */
function disconnectSignals(target, signals) {
  if (!target || !signals) return;
  for (const signal of signals) {
    // Bug #328: a finalized GObject wrapper throws on disconnect; one bad
    // target must not abort cleanup of the remaining signals/targets.
    try {
      target.disconnect(signal);
    } catch (e) {
      Logger.debug(`disconnect on disposed target skipped: ${e}`);
    }
  }
  signals.length = 0;
}

// Popups that close when their window loses the focus (focus on hover must leave them alone)
const POPUP_WINDOW_TYPES = [
  Meta.WindowType.DROPDOWN_MENU,
  Meta.WindowType.POPUP_MENU,
  Meta.WindowType.MENU,
  Meta.WindowType.COMBO,
  Meta.WindowType.TOOLTIP,
  Meta.WindowType.DND,
];

/** @typedef {(wm: WindowManager, key: string, settings: import('gi://Gio').default.Settings) => void} SettingEffect */

/** @type {SettingEffect} */
const render = (wm, key) => wm.renderTree(key);
/** @type {SettingEffect} Renders through a grab's freeze too. */
const renderNow = (wm, key) => wm.renderTree(key, true);
/** The window manager does nothing when the setting changes. */
const NOTHING = null;

/**
 * What the window manager does when a setting changes, for every key of the
 * main schema. A key the layout or the decorations read needs an effect, or
 * the screen keeps the old value until something else renders (forge-0v0i).
 * A unit test fails while the schema has a key this table lacks.
 * @type {Record<string, SettingEffect | null>}
 */
export const SETTING_EFFECTS = {
  // Turning tiling off keeps the tree but floats every window; turning it on
  // re-tiles the ones it floated. Only a change of value counts: GSettings can
  // emit changed for a write of the same value, and a second float would mark
  // every window as floated by the user.
  "tiling-mode-enabled": (wm, key, settings) => {
    const enabled = settings.get_boolean(key);
    if (enabled === wm._tilingModeEnabled) return;
    wm._tilingModeEnabled = enabled;
    if (enabled) wm.unfloatAllWindows();
    else wm.floatAllWindows();
    wm.renderTree(key);
  },
  "focus-border-toggle": render,
  "focus-border-hidden-on-single": render,
  "split-border-toggle": render,
  "showtab-decoration-enabled": render,
  "window-maximize-on-single": render,

  "window-gap-size": renderNow,
  "window-gap-size-increment": renderNow,
  "window-gap-hidden-on-single": renderNow,
  "window-margin-top": renderNow,
  "window-margin-bottom": renderNow,
  "window-margin-left": renderNow,
  "window-margin-right": renderNow,
  "stacked-tab-bar-height": renderNow,
  "tab-position": renderNow,
  "workspace-skip-tile": (wm, key) => {
    wm._pinAllWithTilingOff();
    wm.renderTree(key, true);
  },
  "monitor-skip-tile": (wm, key) => {
    wm._pinAllWithTilingOff();
    wm.renderTree(key, true);
  },

  "stacked-tiling-mode-enabled": (wm, key) => wm._handleLayoutModeToggle(key, LAYOUT_TYPES.STACKED),
  "tabbed-tiling-mode-enabled": (wm, key) => wm._handleLayoutModeToggle(key, LAYOUT_TYPES.TABBED),
  "focus-on-hover-enabled": (wm, key, settings) => {
    wm.shouldFocusOnHover = settings.get_boolean(key);
    if (wm.shouldFocusOnHover) wm.pointerLoopInit();
  },
  "float-always-on-top-enabled": (wm, key, settings) => {
    if (settings.get_boolean(key)) wm.restoreAlwaysFloat();
    else wm.cleanupAlwaysFloat();
  },
  // Prefs bumps this after it saves window rules, so the shell does not
  // overwrite them. Live per-window (wmId) FloatToggle overrides from this
  // session are kept (forge-8rm6).
  "window-overrides-reload-trigger": (wm) => wm.reloadWindowOverrides(false),
  "css-updated": (wm) => wm.theme?.reloadStylesheet(),
  // Written into overrides.css, so a change from gsettings or a settings.json
  // import reaches the stylesheet without the Preferences window (forge-py0f).
  // The split hint is shortened by the radius when the borders are laid out, so
  // the radius also renders.
  "focus-border-radius": (wm, key) => {
    wm.theme?.syncSettingsToCss();
    wm.renderTree(key);
  },
  "tabbed-tab-margin": (wm) => wm.theme?.syncSettingsToCss(),

  // Read when the action they configure next runs
  "default-window-layout": NOTHING,
  "new-window-placement": NOTHING,
  "auto-split-enabled": NOTHING,
  "auto-exit-tabbed": NOTHING,
  "auto-reorient-on-close": NOTHING,
  "auto-unmaximize-for-tiling": NOTHING,
  "dnd-center-layout": NOTHING,
  "preview-hint-enabled": NOTHING,
  "move-pointer-focus-enabled": NOTHING,
  "focus-on-hover-tiling-only": NOTHING,
  "resize-amount": NOTHING,
  "launch-app-command": NOTHING,

  // Another component reacts: the indicator, the GNOME overrides in
  // extension.js, the logger and ConfigSync
  "quick-settings-enabled": NOTHING,
  "tray-icon-enabled": NOTHING,
  "disable-edge-tiling": NOTHING,
  "log-level": NOTHING,
  "logging-enabled": NOTHING,
  "config-file-sync-enabled": NOTHING,

  // State the GNOME overrides, the config migration and ConfigSync keep for
  // themselves. Nothing reads css-last-update any more.
  "gnome-overrides-snapshot": NOTHING,
  "css-last-update": NOTHING,
  "config-version": NOTHING,
  "config-last-import": NOTHING,
  "config-last-export": NOTHING,
  "config-sync-mtimes": NOTHING,
};

export class WindowManager extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  /** @type {ForgeExtension} */
  ext;
  /** @type {Tree | null} */
  _tree;
  /** @type {number} GLib source id for the pointer-focus debounce (0 when idle); see FocusManager */
  _pointerFocusTimeoutId;
  /** @type {Meta.Window | null} window the focus-on-hover poll last saw under the pointer */
  _lastHoveredWindow;
  /** @type {number[] | null} pointer [x, y] at that poll */
  _lastHoverPointer;
  /** @type {number} GLib source id for the workspace window-add debounce (0 when idle); see WorkspaceManager */
  _wsWindowAddSrcId;

  /** @param {ForgeExtension} ext */
  constructor(ext) {
    super();
    this.ext = ext;
    this.prefsTitle = PREFS_TITLE;
    this.reloadWindowOverrides();
    this._tree = new Tree(this);
    // Owns decoration/border rendering. Decoration methods are signal/render-driven
    // (never invoked during this constructor), so building it here is safe.
    this.decorationManager = new DecorationManager(this._tree, this);
    // Owns the focus/pointer-follow cluster. Constructed BEFORE the pointerLoopInit()
    // call below (which delegates to it when focus-on-hover is enabled), so it must
    // exist by then.
    this.focusManager = new FocusManager(this._tree, this);
    this.eventQueue = new Queue();
    this.theme = this.ext.theme;
    this.lastFocusedWindow = null;
    this.shouldFocusOnHover = this.ext.settings?.get_boolean("focus-on-hover-enabled") ?? false;

    this._commandHandler = new CommandHandler(this);

    Logger.info("forge initialized");

    if (this.shouldFocusOnHover) {
      // Start the pointer loop to observe the pointer position
      // and change the focus window accordingly
      this.pointerLoopInit();
    }
  }

  pointerLoopInit() {
    return this.focusManager.pointerLoopInit();
  }

  /**
   * Load window overrides, apply an update function, then save.
   * @param {Function} updateFn - Receives (overrides, wmClass, wmId), returns updated overrides
   * @param {Meta.Window} metaWindow
   * @param {boolean} withWmId
   */
  _updateWindowOverrides(updateFn, metaWindow, withWmId) {
    // windowDestroy runs the remove path on EVERY close, and a fast/Wayland close
    // can finalize the wrapper before this runs — get_wm_class()/get_id() would
    // throw "already deallocated" and abort the rest of windowDestroy (forge-h7ba).
    if (!Utils.isWindowAlive(metaWindow)) return;
    const configMgr = this.ext.configMgr;
    if (!configMgr) return;
    // During a float toggle press, steps update the press's working copy, which
    // toggleFloatingMode writes once at the end.
    let currentProps = this._pendingWindowProps ?? configMgr.windowProps;
    let wmClass = metaWindow.get_wm_class();
    let wmId = metaWindow.get_id();
    const before = JSON.stringify(currentProps.overrides);
    currentProps.overrides = updateFn(currentProps.overrides, wmClass, wmId, withWmId);
    // ALWAYS refresh the WM cache from this fresh config read: other writers
    // (prefs, the e2e bridge) update configMgr without touching this.windowProps,
    // and isFloatingExempt reads the cache — keeping a stale one misroutes the
    // next float toggle (caught on the F39 lane).
    this.windowProps = currentProps;
    // Skip the DISK write when the list is unchanged — windowDestroy runs the
    // remove path on EVERY close.
    if (this._pendingWindowProps || JSON.stringify(currentProps.overrides) === before) return;
    configMgr.windowProps = currentProps;
  }

  // Add a {wmClass, [wmId], mode} override for this window, de-duping against an
  // existing same-mode rule. Per-window (withWmId) and class-wide (!withWmId)
  // rules are kept distinct (Bug #172/#453).
  _addModeOverride(metaWindow, withWmId, mode) {
    this._updateWindowOverrides(
      (overrides, wmClass, wmId, withWmId) => {
        for (let override of overrides) {
          if (override.mode !== mode) continue;
          if (withWmId) {
            if (override.wmClass === wmClass && override.wmId === wmId) return overrides;
          } else {
            if (override.wmClass === wmClass && !override.wmId && !override.wmTitle)
              return overrides;
          }
        }
        overrides.push({
          wmClass: wmClass,
          wmId: withWmId ? wmId : undefined,
          mode: mode,
        });
        return overrides;
      },
      metaWindow,
      withWmId
    );
  }

  // Remove the {wmClass, [wmId], mode} overrides Forge writes for this window.
  // Title-bearing and comma-list rules are user-authored or bundled, so they are
  // left alone; a per-window remove (withWmId) leaves class-wide rules intact
  // (#172), and a class-wide remove leaves other windows' per-window rules. This
  // window's own per-window rule matches on wmId alone (unique within a session),
  // so either remove also drops a rule written before a late-class app reported
  // its class.
  _removeModeOverride(metaWindow, withWmId, mode) {
    this._updateWindowOverrides(
      (overrides, wmClass, wmId, withWmId) => {
        return overrides.filter(
          (override) =>
            !(
              override.mode === mode &&
              !override.wmTitle &&
              (override.wmId === wmId ||
                (!withWmId && override.wmClass === wmClass && !override.wmId))
            )
        );
      },
      metaWindow,
      withWmId
    );
  }

  // Remove this window's per-window rules of both modes in one write, when it closes.
  removeWindowOverrides(metaWindow) {
    this._updateWindowOverrides(
      (overrides, _wmClass, wmId) =>
        overrides.filter((override) => override.wmTitle || override.wmId !== wmId),
      metaWindow,
      true
    );
  }

  // Whether the bundled config/windows.json has a class-only tile rule for this class.
  _hasBundledClassTileRule(wmClass) {
    const defaults = this.ext.configMgr?.loadDefaultWindowConfigContents?.()?.overrides ?? [];
    return defaults.some(
      (o) => o.mode === "tile" && o.wmClass === wmClass && !o.wmTitle && !o.wmId
    );
  }

  addFloatOverride(metaWindow, withWmId) {
    this._addModeOverride(metaWindow, withWmId, "float");
  }

  removeFloatOverride(metaWindow, withWmId) {
    this._removeModeOverride(metaWindow, withWmId, "float");
  }

  addTileOverride(metaWindow, withWmId) {
    this._addModeOverride(metaWindow, withWmId, "tile");
  }

  removeTileOverride(metaWindow, withWmId) {
    this._removeModeOverride(metaWindow, withWmId, "tile");
  }

  // One toggle step toward tiled (wasExempt) or floating, with a class-wide or
  // per-window rule.
  _toggleModeOverride(metaWindow, withWmId, wasExempt) {
    if (wasExempt) {
      // Toward TILED. Drop any float override this window owns; if it is still
      // exempt (forge-fxf #387: floated only by a broader class rule), add a
      // winning tile override.
      // The class-wide toggle also puts back a bundled class tile rule, which the
      // float direction removed, so a float/tile round trip of a bundled rule
      // leaves the rules as they were (forge-xgrn); a comma-list float rule such as Steam's is
      // outranked rather than deleted (forge-2l83).
      this.removeFloatOverride(metaWindow, withWmId);
      if (
        this.isFloatingExempt(metaWindow) ||
        (!withWmId && this._hasBundledClassTileRule(metaWindow.get_wm_class()))
      ) {
        this.addTileOverride(metaWindow, withWmId);
      }
      return;
    }
    // Toward FLOATING. Drop any tile override this window owns (clean
    // reversibility); if it is still tiled, add a float override.
    this.removeTileOverride(metaWindow, withWmId);
    if (!this.isFloatingExempt(metaWindow)) this.addFloatOverride(metaWindow, withWmId);
  }

  /**
   * @returns {boolean} whether the press changed the rule decision for the window
   */
  toggleFloatingMode(action, metaWindow) {
    let nodeWindow = this.findNodeWindow(metaWindow);
    if (!nodeWindow || !action) return false;
    if (nodeWindow.nodeType !== NODE_TYPES.WINDOW) return false;

    // A window with no class has no class to toggle: a class-wide rule with no
    // class would match every window, so fall back to the per-window toggle.
    let withWmId = action.name === "FloatToggle" || !metaWindow.get_wm_class();

    // A press flips the window, like i3's `floating toggle` (forge-8ajc). It
    // tries each step in turn and stops at the first that flips the window; a
    // step that doesn't puts the rules back as they were, so a press never
    // leaves a rule that lost under the precedence (docs/user/rules.md) or
    // deletes one it couldn't replace. The class toggle first drops this
    // window's own per-window rule of the other mode (the per-window toggle's
    // one step starts with that), then tries its class rule, then falls back to
    // a per-window rule. A window a title tile rule tiles stays tiled under both
    // toggles. The steps run on a working copy of the rules (forge-eycu), written
    // once at the end and only if it changed, so a press that changes nothing
    // leaves windows.json as the user wrote it.
    const configMgr = this.ext.configMgr;
    const pending = configMgr?.windowProps;
    if (pending) this.windowProps = pending;
    const startOverrides = [...(pending?.overrides ?? [])];
    const start = JSON.stringify(startOverrides);
    const wasExempt = this.isFloatingExempt(metaWindow);
    const steps = withWmId
      ? [() => this._toggleModeOverride(metaWindow, true, wasExempt)]
      : [
          () => this._removeModeOverride(metaWindow, true, wasExempt ? "float" : "tile"),
          () => this._toggleModeOverride(metaWindow, false, wasExempt),
          () => this._toggleModeOverride(metaWindow, true, wasExempt),
        ];
    this._pendingWindowProps = pending;
    let completed = false;
    try {
      for (const step of steps) {
        const before = [...(pending?.overrides ?? [])];
        step();
        if (this.isFloatingExempt(metaWindow) !== wasExempt) break;
        if (pending) pending.overrides = before;
      }
      completed = true;
    } finally {
      this._pendingWindowProps = null;
      if (pending) {
        // A step that threw leaves a half-applied list: keep the rules as they were.
        if (!completed) pending.overrides = startOverrides;
        this.windowProps = pending;
        if (completed && JSON.stringify(pending.overrides) !== start) {
          configMgr.windowProps = pending;
        }
      }
    }

    // Bug #319: use the float setter so Forge's pin marker is handled. Mirror
    // processFloats so the node reflects the new decision before the trailing
    // renderTree reconciles the whole tree.
    nodeWindow.float =
      this.isFloatingExempt(metaWindow) ||
      !this.isActiveWindowWorkspaceTiled(metaWindow) ||
      !this.isActiveWindowMonitorTiled(metaWindow);
    return this.isFloatingExempt(metaWindow) !== wasExempt;
  }

  queueEvent(eventObj, interval = 220) {
    // forge-2hbi: one event drains per interval, so a burst (held Super+J/K
    // autorepeats ~30/s) built a backlog seconds long. An event whose callback
    // reads live state opts in to coalescing: the pending one covers the repeat.
    if (eventObj.coalesce && this.eventQueue.has((e) => e.name === eventObj.name)) return;
    this.eventQueue.enqueue(eventObj);

    if (!this._queueSourceId) {
      this._queueSourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, interval, () => {
        const currEventObj = this.eventQueue.dequeue();
        if (currEventObj) {
          try {
            currEventObj.callback();
          } catch (e) {
            // Bug #531: an uncaught throw would remove this source with
            // _queueSourceId still set, silencing the queue forever.
            Logger.warn(`queueEvent: ${currEventObj.name} callback failed: ${e}`);
          }
        }
        const result = this.eventQueue.length !== 0;
        if (!result) {
          this._queueSourceId = 0;
        }
        return result;
      });
    }
  }

  /**
   * This is the central place to bind all the non-window signals.
   */
  _bindSignals() {
    if (this._signalsBound) return;

    const display = global.display;
    const shellWm = global.window_manager;

    // The process-wide sources below track their handlers under this manager
    // with connectObject; _removeSignals drops them with disconnectObject(this).
    display.connectObject(
      "window-created",
      (_display, metaWindow) => {
        // _placeDialog places a new transient once; one tracked again on a
        // tree reload keeps its place.
        /** @type {ForgeMetaWindow} */ (metaWindow).forgeNewDialog = true;
        this._awaitFirstFrame(metaWindow, () => this.trackWindow(_display, metaWindow));
      },
      "grab-op-begin",
      this._handleGrabOpBegin.bind(this),
      // GNOME restacks the window actors when a window or menu opens or is
      // raised, which can leave the focus border over a menu (forge-ext/forge#176)
      "restacked",
      () => {
        this._restackBorders();
        this.decorationManager.restackDecorations();
      },
      "window-entered-monitor",
      (_, monitor, metaWindow) => {
        this.updateMetaWorkspaceMonitor("window-entered-monitor", monitor, metaWindow);
        this.trackCurrentMonWs();
      },
      "grab-op-end",
      this._handleGrabOpEnd.bind(this),
      "showing-desktop-changed",
      () => {
        this.hideWindowBorders();
        this.updateDecorationLayout();
      },
      "in-fullscreen-changed",
      () => {
        // forge-zo4: renderTree reconciles fullscreen float demotion (after
        // processFloats, or at once while renders are suppressed), so floats
        // drop below a newly-fullscreen window.
        this.renderTree("full-screen-changed");
      },
      "workareas-changed",
      this._onWorkareasChanged.bind(this),
      this
    );

    shellWm.connectObject(
      "minimize",
      (_shellwm, actor) =>
        this._onMinimizeChange("minimize", { hideBorders: true, metaWindow: actor?.meta_window }),
      "unminimize",
      (_shellwm, actor) => this._onMinimizeChange("unminimize", { metaWindow: actor?.meta_window }),
      "show-tile-preview",
      (_, _metaWindow, _rect, _num) => {
        // Empty
      },
      this
    );

    const globalWsm = global.workspace_manager;

    globalWsm.connectObject(
      "showing-desktop-changed",
      () => {
        this.hideWindowBorders();
        this.updateDecorationLayout();
      },
      "workspace-added",
      (_, wsIndex) => {
        // If a node with this index already exists, shift existing nodes up first
        if (this.tree.findNode(`ws${wsIndex}`)) {
          this.tree.workspaceManager.renumberWorkspacesAfterAddition(wsIndex);
        }
        this.tree.addWorkspace(wsIndex);
        this._rehomeStickyWindows();
        this.trackCurrentMonWs();
        this.workspaceAdded = true;
        this.renderTree("workspace-added");
      },
      "workspace-removed",
      (_, wsIndex) => {
        // forge-ojew: re-home surviving windows off the doomed workspace BEFORE
        // removeChild splices the subtree out, otherwise they are stranded.
        this._rehomeWorkspaceWindowsBeforeRemoval(wsIndex);
        this.tree.removeWorkspace(wsIndex);
        this.tree.workspaceManager.renumberWorkspacesAfterRemoval(wsIndex);
        this.trackCurrentMonWs();
        this.workspaceRemoved = true;
        this.updateDecorationLayout();
        this.renderTree("workspace-removed");
      },
      // forge-2s5b: reorder_workspace() changes workspace indices without
      // emitting workspace-added/removed or per-window workspace-changed.
      "workspaces-reordered",
      () => {
        this._syncWorkspaceOrder();
        this.trackCurrentMonWs();
        this.renderTree("workspaces-reordered");
      },
      "active-workspace-changed",
      () => {
        // Bug #374 fix: Set flag to prevent focus jumping during workspace transitions
        this._workspaceChanging = true;
        // A reorder that moves the active index emits this before
        // workspaces-reordered, with the indices already changed.
        this._syncWorkspaceOrder();
        this.hideWindowBorders();
        this._rehomeStickyWindows();
        this.trackCurrentMonWs();
        this.updateDecorationLayout();
        this.renderTree("active-workspace-changed");
        // Clear previous timer to avoid races on rapid workspace switches
        this._clearTimeoutId("_workspaceChangingTimeoutId");
        // Clear flag after workspace animation completes (300ms)
        this._workspaceChangingTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
          this._workspaceChangingTimeoutId = 0;
          this._workspaceChanging = false;
          return false;
        });
      },
      this
    );

    let numberOfWorkspaces = globalWsm.get_n_workspaces();

    for (let i = 0; i < numberOfWorkspaces; i++) {
      let workspace = globalWsm.get_workspace_by_index(i);
      if (!workspace) continue;
      this.bindWorkspaceSignals(workspace);
    }

    let settings = this.ext.settings;

    /** The tiling-mode-enabled value the windows were last floated or tiled for. */
    this._tilingModeEnabled = settings?.get_boolean("tiling-mode-enabled") ?? true;
    settings?.connectObject(
      "changed",
      (_, settingName) => this._onSettingsChanged(settingName),
      this
    );

    Main.overview.connectObject(
      "hiding",
      () => {
        this.fromOverview = true;
        const eventObj = {
          name: "focus-after-overview",
          callback: () => {
            const focusNodeWindow = this.tree.findNode(this.focusMetaWindow);
            this.updateGroupFocus(focusNodeWindow);
            this.movePointerWith(focusNodeWindow);
          },
        };
        this.queueEvent(eventObj);
      },
      "showing",
      () => {
        this.toOverview = true;
      },
      this
    );

    this._signalsBound = true;
  }

  /**
   * Handle the display's "workareas-changed" signal. The monitor-count guard keeps
   * windows attached to the tree during transient monitor loss (KVM switch, lock).
   */
  _onWorkareasChanged(_display) {
    if (global.display.get_n_monitors() == 0) {
      Logger.debug(`workareas-changed: no monitors, ignoring signal`);
      return;
    }
    // Consume the flags unconditionally: a workspace change on an EMPTY tree
    // must not leave them set, or the next unrelated workareas-changed (dock
    // autohide, strut change) takes the expensive re-track branch instead of
    // a plain re-render.
    const needsRetrack = this.workspaceAdded || this.workspaceRemoved;
    this.workspaceAdded = false;
    this.workspaceRemoved = false;
    if (this.tree.getNodeByType("WINDOW").length > 0) {
      if (needsRetrack) {
        this.trackCurrentWindows();
      } else {
        this.renderTree("workareas-changed");
      }
    }
  }

  /**
   * Iterate the live FLOAT windows in the tree. Centralizes the mode filter and
   * the Utils.isWindowAlive() probe (forge-h7ba) so the always-on-top pin/unpin
   * paths can't throw on a finalized Meta.Window wrapper mid-forEach and leave
   * the remaining floats mis-pinned.
   */
  _forEachFloatNode(fn) {
    this.allNodeWindows.forEach((w) => {
      if (w.mode !== WINDOW_MODES.FLOAT) return;
      const metaWindow = w.nodeValue;
      if (!Utils.isWindowAlive(metaWindow)) return;
      fn(metaWindow, w);
    });
  }

  cleanupAlwaysFloat() {
    // Always-on-top was turned off: lift every pin Forge gave a float, dialogs
    // included. Dialogs are kept above the tiled grid by raise-on-focus, not a
    // global pin, so a dialog exception here would only strand a popup above
    // other floats. A pin the user set from the window menu has no marker and
    // stays, and so does the float it makes (isFloatingExempt).
    this._forEachFloatNode((metaWindow) => this._liftForgePin(metaWindow, "setting-off"));
  }

  /**
   * Lift the always-on-top pin Forge gave a float, if it gave one, a pin
   * already lowered for a fullscreen window included, as Forge (the above
   * handler does not read it as the user's unpin).
   * @param {Meta.Window} metaWindow
   * @param {string} event the PIN_TABLE event that lifts it
   */
  _liftForgePin(metaWindow, event) {
    this._withSuppressedAboveHandler(() => Utils.setPin(metaWindow, event));
  }

  /** Whether Forge's pin on this window is lowered under a fullscreen window. */
  _pinDemoted(nodeWindow) {
    const metaWindow = nodeWindow?.nodeValue;
    return !!metaWindow && Utils.windowState(metaWindow).pin === PIN.DEMOTED;
  }

  restoreAlwaysFloat() {
    // Pin through the float setter, which marks the pins as Forge's (so
    // _floatsByRole does not read them as user "Always on Top" pins) and holds
    // a fullscreen window's pin lowered until it leaves fullscreen (Bug #289).
    // With tiling off every window floats; only the ones that float for a
    // reason of their own are pinned. A float on a monitor with a fullscreen
    // window drops below it.
    const tiling = this.ext.settings?.get_boolean("tiling-mode-enabled") ?? true;
    this._forEachFloatNode((metaWindow, node) => {
      if (!tiling && !this._floatsForOwnReason(metaWindow)) return;
      node.float = true;
    });
    this._reconcileFullscreenFloatDemotion();
  }

  /**
   * Whether a window floats for a reason of its own (a rule, its role or size,
   * a workspace or monitor that does not tile), as processFloats decides it:
   * with tiling off, the windows Forge pins (float-always-on-top-enabled).
   */
  _floatsForOwnReason(metaWindow) {
    return (
      this.isFloatingExempt(metaWindow) ||
      !this.isActiveWindowWorkspaceTiled(metaWindow) ||
      !this.isActiveWindowMonitorTiled(metaWindow)
    );
  }

  /**
   * With tiling off no render runs processFloats, which pins the floats: pin a
   * window that floats for a reason of its own (the float setter pins) and lift
   * Forge's pin from one that floats only because tiling is off, then lower the
   * pins under a fullscreen window as a render would.
   */
  _pinWithTilingOff(nodeWindow) {
    if (this.ext.settings?.get_boolean("tiling-mode-enabled") !== false) return;
    this._decidePinWithTilingOff(nodeWindow);
    this._reconcileFullscreenFloatDemotion();
  }

  /**
   * With tiling off, re-decide every window's pin after the reasons to float
   * change (a skip list, the window rules), then lower the pins under a
   * fullscreen window, as a render does after processFloats.
   */
  _pinAllWithTilingOff() {
    if (this.ext.settings?.get_boolean("tiling-mode-enabled") !== false) return;
    this.allNodeWindows.forEach((w) => {
      if (Utils.isWindowAlive(w.nodeValue)) this._decidePinWithTilingOff(w);
    });
    this._reconcileFullscreenFloatDemotion();
  }

  /** The tiling-off pin of one window; a float lowered for a fullscreen window stays lowered. */
  _decidePinWithTilingOff(nodeWindow) {
    const metaWindow = nodeWindow.nodeValue;
    if (!this._floatsForOwnReason(metaWindow)) this._liftForgePin(metaWindow, "tiling-off");
    else if (!this._pinDemoted(nodeWindow)) nodeWindow.float = true;
  }

  /**
   * forge-zo4 (#460): when a window goes fullscreen, Forge-pinned always-on-top
   * floats on the SAME monitor must drop below it instead of rendering over the
   * fullscreen surface. Recomputed from scratch on every (arg-less, infrequent)
   * in-fullscreen-changed, so no persistent per-monitor count is kept — a
   * float's DEMOTED pin (pin.js) carries the "restore me once my monitor has
   * no fullscreen window" intent. Mirrors cleanupAlwaysFloat's
   * dialog/transient exclusion and only ever touches floats Forge itself pinned.
   * A pinned float that is itself fullscreen gives up the pin the same way
   * while it is fullscreen (Bug #289: an above window that is not maximized
   * stacks in Mutter's top layer, over windows a fullscreen one would not be).
   */
  _reconcileFullscreenFloatDemotion() {
    if (!this.tree) return;
    if (!this.ext.settings) return;
    // Only meaningful when Forge manages float stacking.
    if (!this.ext.settings.get_boolean("float-always-on-top-enabled")) {
      this._restoreAllDemotedFloats();
      return;
    }

    const nodes = this.allNodeWindows;
    // Count qualifying fullscreen windows per monitor (dialogs/transients are
    // forced above by design and never block floats).
    const fullscreenCounts = new Map();
    nodes.forEach((w) => {
      const metaWindow = w.nodeValue;
      // forge-olv3: windowDestroy calls this synchronously pre-prune, so a
      // finalized wrapper's is_fullscreen() would throw and abort the destroy.
      if (!Utils.isWindowAlive(metaWindow) || !metaWindow.is_fullscreen()) return;
      if (this._isDialogLike(metaWindow)) return;
      const monIdx = this._monitorIndexOfNode(w);
      fullscreenCounts.set(monIdx, (fullscreenCounts.get(monIdx) || 0) + 1);
    });

    this._withSuppressedAboveHandler(() => {
      nodes.forEach((w) => {
        if (w.mode !== WINDOW_MODES.FLOAT) return;
        const metaWindow = w.nodeValue;
        // forge-olv3: skip finalized wrappers (is_above/is_fullscreen would throw
        // out of the synchronous windowDestroy path), mirroring _forEachFloatNode.
        if (!Utils.isWindowAlive(metaWindow)) return;
        const blocked = (fullscreenCounts.get(this._monitorIndexOfNode(w)) || 0) > 0;

        const fullscreen = metaWindow.is_fullscreen();
        // Demote: a Forge-pinned float that is fullscreen, or on a monitor that
        // has a fullscreen window and is not a dialog. Never a user pin.
        const pin = Utils.windowState(metaWindow).pin;
        if (
          (pin === PIN.FORGE || pin === PIN.DEMOTED) &&
          metaWindow.is_above() &&
          (fullscreen || (blocked && !this._isDialogLike(metaWindow)))
        ) {
          Utils.setPin(metaWindow, "fullscreen-up");
          // unmake_above() only drops the always-on-top pin; e2e
          // (test_fullscreen_demote_float) showed the float still stacks above
          // the fullscreen window in the normal layer, so lower it explicitly.
          // The fullscreen window itself stays where it is.
          if (!fullscreen) metaWindow.lower();
          return;
        }

        // Restore: a previously-demoted float that is not fullscreen and whose
        // monitor is now clear.
        if (!blocked && !fullscreen && pin === PIN.DEMOTED) {
          Utils.setPin(metaWindow, "fullscreen-gone");
        }
      });
    });
  }

  /** forge-zo4: re-pin every float Forge demoted for a fullscreen window. */
  _restoreAllDemotedFloats() {
    if (!this.tree) return;
    this._withSuppressedAboveHandler(() => {
      this.allNodeWindows.forEach((w) => {
        if (this._pinDemoted(w)) Utils.setPin(w.nodeValue, "fullscreen-gone");
      });
    });
  }

  /**
   * forge-zo4: run `fn` while suppressing _handleUserAboveChange so Forge's own
   * make_above/unmake_above (which emit notify::above) are not mistaken for the
   * user toggling "Always on Top".
   */
  _withSuppressedAboveHandler(fn) {
    const prev = this._suppressAboveHandler;
    this._suppressAboveHandler = true;
    try {
      fn();
    } finally {
      this._suppressAboveHandler = prev;
    }
  }

  /** forge-zo4: dialogs/transients are always-above by design — never demote them. */
  _isDialogLike(metaWindow) {
    return (
      metaWindow.get_window_type() === Meta.WindowType.DIALOG ||
      metaWindow.get_window_type() === Meta.WindowType.MODAL_DIALOG ||
      metaWindow.get_transient_for() !== null
    );
  }

  /**
   * forge-zo4: monitor index for a window node — tree ancestor first
   * (authoritative for tree-scoped reasoning), else the window's own monitor.
   */
  _monitorIndexOfNode(node) {
    const monNode = this.tree.findAncestorMonitor(node);
    if (monNode) return Utils.monitorIndex(monNode.nodeValue);
    return node.nodeValue ? node.nodeValue.get_monitor() : -1;
  }

  trackCurrentMonWs() {
    let metaWindow = this.focusMetaWindow;
    if (!metaWindow) return;
    const currentMonitor = global.display.get_current_monitor();
    const currentWorkspace = global.display.get_workspace_manager().get_active_workspace_index();

    let currentMonWs = Utils.createMonitorWorkspaceId(currentMonitor, currentWorkspace);
    // A focused window can transiently report no workspace (creation, Wayland
    // race). get_workspace().index() would throw on null — bail like the
    // !currentWsNode guard below; tracking re-runs on the next focus.
    const activeWorkspace = metaWindow.get_workspace();
    if (!activeWorkspace) return;
    let activeMetaMonWs = Utils.createMonitorWorkspaceId(
      metaWindow.get_monitor(),
      activeWorkspace.index()
    );
    let currentWsNode = this.tree.findNode(`ws${currentWorkspace}`);

    if (!currentWsNode) {
      return;
    }

    // Search for all the valid windows on the workspace
    const monWindows = currentWsNode.getNodeByType(NODE_TYPES.WORKSPACE).flatMap((ws) => {
      return ws
        .getNodeByType(NODE_TYPES.WINDOW)
        .filter(
          (w) =>
            // forge-0qx7: runs from raw signal handlers before pruneDeadWindows,
            // so a finalized wrapper's .minimized would throw and abort tracking.
            Utils.isWindowAlive(w.nodeValue) &&
            !w.nodeValue.minimized &&
            w.isTile() &&
            w.nodeValue !== metaWindow &&
            // The searched window should be on the same monitor workspace
            // This ensures that Forge already updated the workspace node tree:
            currentMonWs === activeMetaMonWs
        )
        .map((w) => w.nodeValue);
    });

    this.sortedWindows = global.display.sort_windows_by_stacking(monWindows).reverse();
  }

  /**
   * Bind signals to a workspace for window tracking.
   * Delegates to WorkspaceManager.
   * @param {Meta.Workspace} metaWorkspace - The workspace to bind signals to
   */
  bindWorkspaceSignals(metaWorkspace) {
    if (this.tree && this.tree.workspaceManager) {
      this.tree.workspaceManager.bindWorkspaceSignals(metaWorkspace);
    }
  }

  /**
   * Execute a command action.
   * Delegates to CommandHandler.
   * @param {Object} action - The action to execute
   */
  command(action) {
    this._commandHandler.execute(action);
  }

  resize(grabOp, amount) {
    let metaWindow = this.focusMetaWindow;
    if (!metaWindow) return;
    let display = global.display;

    // A maximized (or edge-snapped) window is restored first: grown from its
    // full-screen frame, it covered its neighbours and the top bar until the next
    // render put it back in its slot. The next press resizes from the slot.
    if (Compat.getMaximizeFlags(metaWindow) !== 0) {
      this._unmaximizeOnceDrawn(metaWindow);
      this.renderTree("keyboard-resize-restore");
      return;
    }

    // A held key resizes from where the previous press laid the window out: on
    // Wayland its frame lags behind until the app has drawn the new size.
    const focusNodeWindow = this.findNodeWindow(metaWindow);
    const repeat = focusNodeWindow?.grabLaidOut && focusNodeWindow.renderRect;

    // forge-h6z9's cross-window flush now lives at the top of _handleGrabOpBegin
    // (forge-zr6f), which this calls immediately below — so it covers this path
    // (focus drifted between two keyboard resizes) and the pointer-grab path
    // alike. metaWindow is this.focusMetaWindow, the same key it compares on.
    this._handleGrabOpBegin(display, metaWindow, grabOp);

    const from = repeat ? focusNodeWindow.renderRect : metaWindow.get_frame_rect();
    let rect = { x: from.x, y: from.y, width: from.width, height: from.height };
    let direction = Utils.directionFromGrab(grabOp);

    switch (direction) {
      case Meta.MotionDirection.RIGHT:
        rect.width = rect.width + amount;
        break;
      case Meta.MotionDirection.LEFT:
        rect.width = rect.width + amount;
        rect.x = rect.x - amount;
        break;
      case Meta.MotionDirection.UP:
        // forge-74em: N/UP grows the TOP edge, so shift y up (mirror of LEFT).
        rect.height = rect.height + amount;
        rect.y = rect.y - amount;
        break;
      case Meta.MotionDirection.DOWN:
        // S/DOWN grows the BOTTOM edge, so y stays put (mirror of RIGHT).
        rect.height = rect.height + amount;
        break;
    }

    // forge-h6z9: remember which window the pending end belongs to so a later
    // cross-window resize can flush it (above), and a real pointer grab
    // beginning within the debounce can cancel it (see _handleGrabOpBegin). Set
    // before the window is moved: its size-changed (synchronous on X11) must see
    // that this press already set the percents.
    this._manualResizeEndWindow = metaWindow;

    // A tiled window with a resize pair is laid out with its neighbours by the
    // render, from the size asked for: it stops where a neighbour reaches its
    // minimum size instead of growing over it (forge-ext/forge#546). Otherwise
    // (a float, a lone window, the screen edge) the window is moved directly.
    const laidOut =
      focusNodeWindow?.isTile() &&
      this._handleResizing(
        focusNodeWindow,
        Utils.removeGapOnRect({ ...rect }, this.calculateGaps(focusNodeWindow))
      );
    if (focusNodeWindow) focusNodeWindow.grabLaidOut = !!laidOut;
    if (laidOut) {
      this.renderTree("keyboard-resize");
    } else {
      this.move(metaWindow, rect, null, {
        skipOffscreenClamp: true,
        commitDuringGrab: true,
        userAction: true,
      });
    }

    // Bug #532 (forge-5v6): on key auto-repeat each press calls resize() again.
    // Restart a single debounced grab-end instead of queueing one per press, so
    // the grab (and its frozen initRect) stays open for the whole hold and the
    // resize accumulates smoothly.
    if (this._manualResizeEndId) {
      GLib.source_remove(this._manualResizeEndId);
    }
    this._manualResizeEndId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
      this._manualResizeEndId = 0;
      this._manualResizeEndWindow = null;
      this._handleGrabOpEnd(display, metaWindow, grabOp);
      return false;
    });
  }

  /**
   * forge-gm0z: grow (or, with a negative amount, shrink) the focused tiled
   * window on BOTH axes.
   *
   * This replaces the old WindowExpand/WindowShrink path that fired four
   * overlapping wm.resize() grabs (N, S, W, E). Those calls all wrote the single
   * shared this.grabOp, and _handleResizing is async/signal-driven, so by the
   * time the signals fired only the last op (RESIZING_E) survived — the window
   * never grew vertically, and a rightmost-column window with no right sibling
   * did not grow at all.
   *
   * The grab machinery is bypassed entirely: percents are adjusted directly
   * against the focused node's split pair in its parent (one axis) and, when
   * nested, against the enclosing container's split pair in the grandparent (the
   * other axis), then the tree is re-rendered. This is the two-axis behavior the
   * 4-call burst INTENDED.
   *
   * @param {number} amount - pixels to grow each affected edge by (negative shrinks).
   */
  expand(amount) {
    if (!amount) return;
    let focusNodeWindow = this.findNodeWindow(this.focusMetaWindow);
    if (!focusNodeWindow || !focusNodeWindow.isTile()) return;

    // Grow the focused window in its own split (one orientation), and the
    // enclosing container in the grandparent split (the other orientation), so
    // the window claims space on both axes like the original 4-call burst meant.
    let changed = this._expandNodeAgainstPair(focusNodeWindow, amount);
    let container = focusNodeWindow.parentNode;
    if (container && container.isCon()) {
      changed = this._expandNodeAgainstPair(container, amount) || changed;
    }

    if (changed) this.renderTree("window-expand");
  }

  /** forge-gm0z: WindowShrink is WindowExpand with a negative amount. */
  shrink(amount) {
    this.expand(-amount);
  }

  /**
   * forge-gm0z: grow `node` by `deltaPx` against its split pair within its
   * parent, debiting the pair, then normalize — mirroring the sameParent branch
   * of _handleResizing (window.js:3158+) so manual resize and expand/shrink stay
   * consistent. The split pair is the next tiled sibling, or the previous one
   * when `node` is the last child. Returns true when a percent was changed.
   */
  _expandNodeAgainstPair(node, deltaPx) {
    const parent = node.parentNode;
    if (!parent || parent.isStackedOrTabbed()) return false;

    const tiled = this.tree.getTiledChildren(parent.childNodes);
    if (tiled.length <= 1) return false;

    const orientation = Utils.orientationFromLayout(parent.layout);
    const parentRect = parent.rect;
    if (!parentRect) return false;
    const parentSize =
      orientation === ORIENTATION_TYPES.HORIZONTAL ? parentRect.width : parentRect.height;
    if (!parentSize || parentSize <= 0) return false;

    const index = tiled.indexOf(node);
    if (index < 0) return false;
    // Pair with the next tiled sibling, or the previous one when `node` is last.
    const pair = index + 1 < tiled.length ? tiled[index + 1] : tiled[index - 1];
    if (!pair) return false;

    const delta = deltaPx / parentSize;
    node.percent = this._effectivePercent(node, orientation, parentSize) + delta;
    pair.percent = this._effectivePercent(pair, orientation, parentSize) - delta;
    this._normalizeSiblingPercents(parent);
    return true;
  }

  /**
   * forge-gm0z: a node's share of its parent split. Prefer the stored percent;
   * fall back to its current rect proportion (as _normalizeSiblingPercents does)
   * so expand works even before any manual resize has set an explicit percent.
   */
  _effectivePercent(node, orientation, parentSize) {
    if (node.percent && node.percent > 0) return node.percent;
    if (node.rect && parentSize > 0) {
      const size =
        orientation === ORIENTATION_TYPES.HORIZONTAL ? node.rect.width : node.rect.height;
      return size / parentSize;
    }
    return 0;
  }

  /**
   * forge-zlg: resize the focused tiled window to the golden-ratio share of its
   * split, on demand. Unlike expand()/shrink() (a pixel delta applied on both
   * axes), this sets an ABSOLUTE ratio on a SINGLE axis — golden ratio is a
   * statement about one split, and a two-axis pass would compound to ~0.382 in
   * nested layouts. No-op (no render) when there is no focused tiled window.
   */
  applyGoldenRatio() {
    let focusNodeWindow = this.findNodeWindow(this.focusMetaWindow);
    if (!focusNodeWindow || !focusNodeWindow.isTile()) return;
    if (this._goldenRatioAgainstPair(focusNodeWindow)) {
      this.renderTree("window-golden-ratio");
    }
  }

  /**
   * forge-zlg: give `node` the golden share of the space it shares with its split
   * pair, debiting the pair — mirroring _expandNodeAgainstPair() (same guards and
   * pair-selection) but absolute instead of incremental. The pair is the next
   * tiled sibling, or the previous one when `node` is last, so the FOCUSED window
   * takes the larger (φ) share regardless of its position. Operating on the
   * pair's combined share (not the whole parent) leaves any other siblings in a
   * 3+ window split untouched. Returns true when a percent was changed.
   */
  _goldenRatioAgainstPair(node) {
    const parent = node.parentNode;
    if (!parent || parent.isStackedOrTabbed()) return false;

    const tiled = this.tree.getTiledChildren(parent.childNodes);
    if (tiled.length <= 1) return false;

    const orientation = Utils.orientationFromLayout(parent.layout);
    const parentRect = parent.rect;
    if (!parentRect) return false;
    const parentSize =
      orientation === ORIENTATION_TYPES.HORIZONTAL ? parentRect.width : parentRect.height;
    if (!parentSize || parentSize <= 0) return false;

    const index = tiled.indexOf(node);
    if (index < 0) return false;
    const pair = index + 1 < tiled.length ? tiled[index + 1] : tiled[index - 1];
    if (!pair) return false;

    const combined =
      this._effectivePercent(node, orientation, parentSize) +
      this._effectivePercent(pair, orientation, parentSize);
    node.percent = combined * GOLDEN;
    pair.percent = combined * (1 - GOLDEN);
    this._normalizeSiblingPercents(parent);
    return true;
  }

  disable() {
    Utils._disableDecorations();
    this._removeSignals();
    // Lift every always-on-top pin Forge gave a window, a float demoted for a
    // fullscreen window, a dragged float and a Wayland focus pin (forge-ph7f)
    // included, so none outlives Forge; a pin the user set stays. A dead
    // window is skipped, not thrown on, so the rest of the teardown runs.
    this.allNodeWindows.forEach((node) => {
      if (Utils.isWindowAlive(node.nodeValue)) this._liftForgePin(node.nodeValue, "disable");
    });
    // Release any preview hint left over from an in-progress drag before dropping the tree.
    this.allNodeWindows.forEach((node) => this._grabCleanup(node));
    this._draggedNodeWindow = null;
    // forge-ph7f: cancel any pending per-window Wayland stacking pin timer;
    // the pin itself was lifted above.
    this.allNodeWindows.forEach((node) => {
      const mw = node.nodeValue;
      if (!mw) return;
      if (mw._forgeStackTimeoutId) {
        GLib.Source.remove(mw._forgeStackTimeoutId);
        mw._forgeStackTimeoutId = 0;
      }
    });
    // forge-h6jc: remove the tree's scaffold bins from window_group before
    // dropping the tree, otherwise the root/workspace/monitor St.Bins leak.
    this._tree?.destroy();
    this._tree = null;
    this.disabled = true;
    Logger.debug(`extension:disable`);
  }

  enable() {
    this._bindSignals();
    this.reloadTree("enable");
    Logger.debug(`extension:enable`);
  }

  findNodeWindow(metaWindow) {
    return this.tree.findNode(metaWindow);
  }

  /** @returns {ForgeMetaWindow} */
  get focusMetaWindow() {
    return global.display.get_focus_window();
  }

  get tree() {
    if (!this._tree) {
      this._tree = new Tree(this);
    }
    return this._tree;
  }

  get kbd() {
    // forge-3jx9: resolve live. The extension constructs WindowManager before
    // Keybindings, so snapshotting this.ext.keybindings in the constructor froze
    // an undefined value forever, making allowDragDropTile() throw on every drag.
    return this.ext.keybindings;
  }

  get windowsActiveWorkspace() {
    let wsManager = global.workspace_manager;
    return global.display.get_tab_list(Meta.TabList.NORMAL_ALL, wsManager.get_active_workspace());
  }

  get windowsAllWorkspaces() {
    let wsManager = global.workspace_manager;
    let windowsAll = [];

    for (let i = 0; i < wsManager.get_n_workspaces(); i++) {
      windowsAll.push(
        ...global.display.get_tab_list(Meta.TabList.NORMAL_ALL, wsManager.get_workspace_by_index(i))
      );
    }
    windowsAll.sort((w1, w2) => {
      return w1.get_stable_sequence() - w2.get_stable_sequence();
    });
    return windowsAll;
  }

  getWindowsOnWorkspace(workspaceIndex) {
    const workspaceNode = this.tree.findNode(`ws${workspaceIndex}`);
    const workspaceWindows = workspaceNode.getNodeByType(NODE_TYPES.WINDOW);
    return workspaceWindows;
  }

  _handleLayoutModeToggle(settingName, layoutType) {
    let settings = this.ext.settings;
    if (!settings) return;
    if (!settings.get_boolean(settingName)) {
      let nodes = this.tree.getNodeByLayout(layoutType);
      nodes.forEach((node) => {
        node.prevLayout = node.layout;
        node.restoreSplitLayout(this.determineSplitLayout());
      });
    } else {
      let splitNodes = this.tree.getNodeByLayout(LAYOUT_TYPES.HSPLIT);
      splitNodes.push(...this.tree.getNodeByLayout(LAYOUT_TYPES.VSPLIT));
      splitNodes.forEach((node) => {
        if (node.prevLayout && node.prevLayout === layoutType) {
          node.setGroupLayout(layoutType);
        }
      });
    }
    this.renderTree(settingName);
  }

  determineSplitLayout() {
    // if the monitor width is less than height, the monitor could be vertical orientation;
    const monitorRect = Utils.getMonitorGeometrySafe(global.display.get_current_monitor());
    if (!monitorRect) return LAYOUT_TYPES.HSPLIT; // sensible default when geometry unavailable
    return monitorRect.width < monitorRect.height ? LAYOUT_TYPES.VSPLIT : LAYOUT_TYPES.HSPLIT;
  }

  /**
   * Bug #311 fix: Determine split layout based on a given rect's dimensions
   * For nested splits, use the container's available space instead of monitor dimensions.
   * @param {Object} rect - Rectangle with width and height properties
   * @returns {string} LAYOUT_TYPES.VSPLIT or LAYOUT_TYPES.HSPLIT
   */
  determineSplitLayoutForRect(rect) {
    if (!rect) return this.determineSplitLayout();
    if (rect.width < rect.height) {
      return LAYOUT_TYPES.VSPLIT;
    }
    return LAYOUT_TYPES.HSPLIT;
  }

  /**
   * Apply default layout to a container after creation
   * Called after tree.split() to set tabbed/stacked if configured
   */
  applyDefaultLayoutToContainer(container) {
    if (!container) return;
    const settings = this.ext.settings;
    if (!settings) return;
    const defaultLayout = settings.get_string("default-window-layout");
    if (defaultLayout === "tabbed" && settings.get_boolean("tabbed-tiling-mode-enabled")) {
      container.layout = LAYOUT_TYPES.TABBED;
    } else if (defaultLayout === "stacked" && settings.get_boolean("stacked-tiling-mode-enabled")) {
      container.layout = LAYOUT_TYPES.STACKED;
    }
  }

  floatWorkspace(workspaceIndex) {
    const workspaceWindows = this.getWindowsOnWorkspace(workspaceIndex);
    if (!workspaceWindows) return;
    workspaceWindows.forEach((w) => {
      w.float = true;
    });
  }

  unfloatWorkspace(workspaceIndex) {
    const workspaceWindows = this.getWindowsOnWorkspace(workspaceIndex);
    if (!workspaceWindows) return;
    workspaceWindows.forEach((w) => {
      w.tile = true;
    });
  }

  /**
   * Feature #287: Toggle monocle mode - tab all windows on current workspace
   * When enabled, all tiled windows move to a single tabbed container
   * When disabled, returns to normal tiled layout
   */
  toggleWorkspaceMonocle() {
    const workspaceIndex = global.display.get_workspace_manager().get_active_workspace_index();
    const workspaceNode = this.tree.findNode(`ws${workspaceIndex}`);
    if (!workspaceNode) return;

    // Find the first monitor container in this workspace
    const monitorNodes = workspaceNode.getNodeByType(NODE_TYPES.MONITOR);
    if (!monitorNodes || monitorNodes.length === 0) return;

    const monitorNode = monitorNodes[0];
    const tiledWindows = this.tree.getTiledChildren(monitorNode.childNodes);

    if (tiledWindows.length === 0) return;

    // forge-wf49: collect the tiled leaf windows to move into the monocle. INCLUDE
    // minimized windows: leaving them behind strands a nested CON that the prune
    // loop can't empty, so the monitor keeps 2 CONs and the user can never exit
    // monocle. (Float/grab-tile are still excluded — they aren't part of the grid.)
    const collectMonocleLeaves = () =>
      monitorNode.getNodeByType(NODE_TYPES.WINDOW).filter((w) => !w.isFloat() && !w.isGrabTile());

    // Check if we're already in monocle mode (single tabbed container holding ALL
    // tiled windows). forge-wf49: the last two clauses require the single CON to be
    // the monitor's ONLY tiled child — otherwise a loose tiled window beside a
    // user-made tabbed group is misread as monocle and the toggle destructively
    // flattens the group instead of entering monocle.
    const containerNodes = monitorNode.getNodeByType(NODE_TYPES.CON);
    const isMonocle =
      containerNodes.length === 1 &&
      containerNodes[0].layout === LAYOUT_TYPES.TABBED &&
      containerNodes[0].childNodes.length > 1 &&
      tiledWindows.length === 1 &&
      tiledWindows[0] === containerNodes[0];

    if (isMonocle) {
      // Exit monocle: change container to split layout
      containerNodes[0].restoreSplitLayout(this.determineSplitLayout());
      this.tree.resetSiblingPercent(containerNodes[0]);
    } else {
      // Enter monocle: gather all tiled LEAF windows (recursively, across any
      // existing containers) and move them into one tabbed container.
      //
      // forge-a34.7: the original code called the non-existent
      // this.tree.moveNode and threw. A naive fix using
      // getTiledChildren(monitorNode.childNodes) is also wrong: that returns the
      // monitor's *direct* children, which for a nested layout is the CON node
      // itself (not the windows inside it) — appending that CON into itself
      // makes a self-referential cycle and renderTree recurses forever. So we
      // collect leaf WINDOW nodes (getNodeByType is recursive) and never append
      // a container into itself.
      let leafWindows = collectMonocleLeaves();
      if (leafWindows.length === 0) return;

      let targetContainer = containerNodes[0];
      if (!targetContainer) {
        // No container yet: push the first window down into a fresh container.
        // split() replaces the window node with a new one inside the container,
        // so re-collect the leaf set afterwards.
        this.tree.split(leafWindows[0], ORIENTATION_TYPES.HORIZONTAL, true);
        targetContainer = leafWindows[0].parentNode;
        leafWindows = collectMonocleLeaves();
      }

      // Node.appendChild reparents (removing from the previous parent first).
      for (const window of leafWindows) {
        if (window.parentNode !== targetContainer) {
          targetContainer.appendChild(window);
        }
      }

      // Prune containers left empty by the moves so the monitor keeps exactly
      // one container — the exit path detects monocle via
      // containerNodes.length === 1, and a surviving empty/nested CON would
      // make the next toggle re-enter instead of restoring the split. Loop
      // until stable because removing a child CON can empty its parent.
      let prunedAny = true;
      while (prunedAny) {
        prunedAny = false;
        for (const con of monitorNode.getNodeByType(NODE_TYPES.CON)) {
          if (con !== targetContainer && con.childNodes.length === 0 && con.parentNode) {
            con.parentNode.removeChild(con);
            this.tree._forgetRemoved(con);
            prunedAny = true;
          }
        }
      }

      // The container may carry a partial-width percent (e.g. inherited from the
      // split above); reset its siblings so the monocle container fills the
      // monitor work area instead of rendering at the pre-monocle width.
      this.tree.resetSiblingPercent(targetContainer.parentNode);
      targetContainer.layout = LAYOUT_TYPES.TABBED;
      targetContainer.lastTabFocus = this.focusMetaWindow;
    }

    this.renderTree("workspace-monocle-toggle");
  }

  hideActorBorder(...a) {
    return this.decorationManager.hideActorBorder(...a);
  }

  hideWindowBorders(keepActiveTabOf = null) {
    return this.decorationManager.hideWindowBorders(keepActiveTabOf);
  }

  // Window movement API
  // Bug #224 fix: Align dimension to buffer scale (for Wayland HiDPI)
  _alignToBufferScale(value, scale = 2) {
    return Math.round(value / scale) * scale;
  }

  // Bug #1: getWorkAreaSafe() returns the window's CURRENT monitor's work area,
  // so clamping a cross-monitor destination rect against it snaps the window back
  // onto the source monitor. Resolve the work area from the TARGET rect's monitor
  // instead. Falls back to the current-monitor work area when the per-rect APIs
  // are unavailable (keeps single-monitor behavior unchanged).
  /** The monitor a rect lands on, as Mutter decides it (the primary when off all). */
  _monitorIndexForRect(rect) {
    // GI takes an Mtk.Rectangle, not a plain {x, y, width, height}.
    const { x, y, width, height } = rect;
    return global.display.get_monitor_index_for_rect(new Mtk.Rectangle({ x, y, width, height }));
  }

  _resolveTargetWorkArea(metaWindow, rect, workArea) {
    if (workArea) return workArea;
    const monitorIdx = this._monitorIndexForRect(rect);
    if (monitorIdx >= 0) {
      const wa = global.workspace_manager
        .get_active_workspace()
        .get_work_area_for_monitor(monitorIdx);
      if (wa) return wa;
    }
    return Utils.getWorkAreaSafe(metaWindow);
  }

  move(
    metaWindow,
    rect,
    workArea = null,
    { skipOffscreenClamp = false, commitDuringGrab = false, userAction = false } = {}
  ) {
    if (!metaWindow) return;
    // forge-r2k9: don't reposition a window under a live interactive grab — an
    // out-of-band render (tree.apply @ tree.js) would teleport it mid-drag/resize.
    // The old `metaWindow.grabbed` guard tested a Meta.Window property Forge never
    // sets, so it never fired; use Forge's own grab state (grabMode /
    // _draggedNodeWindow, set in _handleGrabOpBegin) instead. Interactive grabs
    // reposition via move_frame() directly, not through move(), so this doesn't
    // fight the gesture.
    // forge-t7qh: the synchronous keyboard-resize path (resize() @ this file) sets
    // grabMode itself and then relies on THIS move() to commit the frame and fire
    // size-changed. That is an in-band commit, not an out-of-band teleport, so it
    // opts out via commitDuringGrab; without it, keyboard resize is a total no-op.
    // A keyboard-resized tiled window that the render lays out with its
    // neighbours (grabLaidOut, see resize()) is the same in-band commit.
    const grabbedNode = this.findNodeWindow(metaWindow);
    if (
      !commitDuringGrab &&
      grabbedNode &&
      !grabbedNode.grabLaidOut &&
      (grabbedNode.grabMode || grabbedNode === this._draggedNodeWindow)
    )
      return;

    let x = rect.x;
    let y = rect.y;
    let width = rect.width;
    let height = rect.height;

    // Keep a window that can't shrink to its slot within the work area, so its
    // controls (close button) stay reachable instead of spilling off the edge.
    const hints = Compat.getMinFrameSize(metaWindow);
    const minW = hints?.min_width ?? width;
    const minH = hints?.min_height ?? height;
    if (minW > width || minH > height) {
      const wa = this._resolveTargetWorkArea(metaWindow, rect, workArea);
      if (wa) {
        if (minW > width) x = Math.max(wa.x, Math.min(x, wa.x + wa.width - minW));
        if (minH > height) y = Math.max(wa.y, Math.min(y, wa.y + wa.height - minH));
      }
    }

    // Bug #224 fix: Align dimensions to buffer scale on Wayland
    if (Compat.isWaylandCompositor()) {
      const scale = Utils.dpi(); // Get display scale factor
      if (scale > 1) {
        x = this._alignToBufferScale(x, scale);
        y = this._alignToBufferScale(y, scale);
        width = this._alignToBufferScale(width, scale);
        height = this._alignToBufferScale(height, scale);
      }
    }

    // forge-aydd: keep the committed frame within the work area. Paths that bypass
    // computeSizes (keyboard resize() of a float, rectForMonitor() onto a smaller
    // monitor, a stale float rect) can hand move() a rect whose right/bottom runs
    // off-screen. Position-only — never shrink — so this generalizes the Bug #117
    // min-size clamp above rather than fighting it: Mutter commits max(width, minW),
    // so clamp by that effective size. A window larger than the whole work area pins
    // to the top-left (controls reachable). Runs after buffer-scale alignment (so it
    // can't be nudged back out) and before the frame-match early-return (so the early
    // return sees the clamped position).
    // A resize must change size only, never reposition (Bug #6), so it passes
    // skipOffscreenClamp to let the dragged edge grow off-screen instead of
    // shifting the whole window up/left.
    if (!skipOffscreenClamp) {
      const wa = this._resolveTargetWorkArea(metaWindow, rect, workArea);
      if (wa) {
        const ew = Math.max(width, minW);
        const eh = Math.max(height, minH);
        if (x + ew > wa.x + wa.width) x = Math.max(wa.x, wa.x + wa.width - ew);
        if (y + eh > wa.y + wa.height) y = Math.max(wa.y, wa.y + wa.height - eh);
      }
    }

    // forge-wsc (#351) / forge-05l (#454): renderTree fires on every tracked
    // focus change and tree.apply() re-moves every tiled window, so an
    // unchanged frame was re-asserted (and its in-flight shell animations
    // stripped) on every render. Skip when the window already sits at the
    // rect Mutter would commit (min-size hints hold the frame at min_* when
    // the slot is smaller). Any maximized axis must not skip: move() doubles
    // as the un-maximizer for the render pipeline.
    // On Wayland the frame changes only when the app commits a resize it was
    // sent, so a frame at the target can still be about to commit an earlier
    // request: skip only if the last request was this rect too.
    const frame = metaWindow.get_frame_rect();
    const requested = Utils.windowState(metaWindow).requestedRect;
    if (
      Compat.getMaximizeFlags(metaWindow) === 0 &&
      frame.x === x &&
      frame.y === y &&
      frame.width === Math.max(width, minW) &&
      frame.height === Math.max(height, minH) &&
      (!requested ||
        (requested.x === x &&
          requested.y === y &&
          requested.width === width &&
          requested.height === height))
    ) {
      // Already placed: its open effect is untouched, so later moves strip.
      metaWindow.firstRender = false;
      return;
    }

    // Mutter 51 crashes the shell when a window that is not ready is unmaximized
    // or resized: meta_window_move_resize_internal warns (priv->is_ready), then
    // segfaults (forge-ext/forge#588). The first-frame handler renders it again.
    if (metaWindow.forgeAwaitingFirstFrame) return;

    Compat.unmaximize(metaWindow);
    metaWindow.forgeMaximizedOnSingle = false;

    let windowActor = /** @type {ForgeActor} */ (metaWindow.get_compositor_private());
    if (!windowActor) return;
    // Bug #530: keep the map/open effect (GNOME Shell's or an animation
    // extension's like Burn My Windows) on a new window's first placement.
    // Forge never adds actor transitions itself, so stripping is only needed
    // on later re-renders to cancel in-flight shell effects.
    if (metaWindow.firstRender) {
      metaWindow.firstRender = false;
    } else {
      windowActor.remove_all_transitions();
    }

    // Position and size in one request: on Wayland GNOME applies both together
    // once the app has drawn the new size. A separate move_frame() first would
    // show the window at its new position with its old size meanwhile, so a slow
    // app's window slid instead of resizing (forge-ext/forge#544, #551).
    // A move is not a user action. When Mutter clamps a user action's size to
    // the window's size hints (a minimum larger than the slot, a fixed size),
    // it resizes from the window's old rect and drops the move, so the window
    // stayed where it was, over its neighbours (forge-kf27). Only a keyboard
    // resize is one: it resizes from the window's own rect.
    // Mutter records a window's monitor (where it returns after a monitor
    // change) only for a user action or move_to_monitor(), so a move to
    // another monitor goes there first. A window without a monitor has none
    // to leave: move_to_monitor() reads it unchecked and crashes the shell.
    const targetMonitor = this._monitorIndexForRect({ x, y, width, height });
    const monitor = metaWindow.get_monitor();
    if (monitor >= 0 && targetMonitor >= 0 && targetMonitor !== monitor) {
      metaWindow.move_to_monitor(targetMonitor);
    }
    metaWindow.move_resize_frame(userAction, x, y, width, height);
    Utils.windowState(metaWindow).requestedRect = { x, y, width, height };
  }

  /**
   * Unmaximize a window outside move(). Mutter 51 crashes the shell when a window
   * that is not ready is unmaximized (see move()), so one still awaiting its first
   * frame is left alone: its first-frame render unmaximizes it through move().
   * @param {ForgeMetaWindow} metaWindow
   */
  _unmaximizeOnceDrawn(metaWindow) {
    if (!metaWindow.forgeAwaitingFirstFrame) Compat.unmaximize(metaWindow);
  }

  /**
   * Where a window is going: a tiled window's laid-out rect, since on Wayland its
   * frame only moves once the app has drawn the new size (its position arrives
   * with its size); otherwise its current frame.
   */
  _targetRect(nodeWindow) {
    if (nodeWindow.isTile() && nodeWindow.renderRect) return nodeWindow.renderRect;
    return nodeWindow.nodeValue.get_frame_rect();
  }

  /**
   * Track a new window (`track`) with move() holding back until its actor paints
   * its first frame (forge-ext/forge#588, GNOME 51). The guard is set before
   * tracking, which can already move the window (moveCenter); the handler then
   * joins the actor's tracked signals so disable() releases it. A window Forge
   * doesn't track gets neither. The render goes straight to renderTree (already
   * deferred to idle and coalesced), not through the event queue, where it would
   * wait behind every event the new window queued.
   */
  _awaitFirstFrame(metaWindow, track) {
    const windowActor = /** @type {ForgeActor} */ (metaWindow?.get_compositor_private());
    if (!windowActor) {
      track();
      return;
    }
    metaWindow.forgeAwaitingFirstFrame = true;
    const signalId = windowActor.connect("first-frame", () => {
      metaWindow.forgeAwaitingFirstFrame = false;
      this.renderTree("window-first-frame", true);
    });
    try {
      track();
    } finally {
      if (windowActor.actorSignals) {
        windowActor.actorSignals.push(signalId);
      } else {
        windowActor.disconnect(signalId);
        metaWindow.forgeAwaitingFirstFrame = false;
      }
    }
  }

  moveCenter(metaWindow) {
    if (!metaWindow) return;
    let frameRect = metaWindow.get_frame_rect();
    const rectRequest = {
      x: "center",
      y: "center",
      width: frameRect.width,
      height: frameRect.height,
    };

    this.move(metaWindow, Utils.resolveRect(rectRequest, metaWindow));
  }

  rectForMonitor(node, targetMonitor) {
    if (!node || (node && node.nodeType !== NODE_TYPES.WINDOW)) return null;
    if (targetMonitor < 0) return null;
    let currentWorkArea = Utils.getWorkAreaSafe(node.nodeValue);
    let nextWorkArea = node.nodeValue.get_work_area_for_monitor(targetMonitor);

    if (currentWorkArea && nextWorkArea) {
      let rect = node.rect;
      if (!rect && node.mode === WINDOW_MODES.FLOAT) {
        rect = node.nodeValue.get_frame_rect();
      }
      let hRatio = 1;
      let wRatio = 1;

      hRatio = nextWorkArea.height / currentWorkArea.height;
      wRatio = nextWorkArea.width / currentWorkArea.width;
      rect.height *= hRatio;
      rect.width *= wRatio;

      // forge-cm69: rect.{x,y} are ABSOLUTE stage coordinates, so the remap must
      // offset relative to the source work area before scaling and re-add the
      // destination origin. Using absolute coords directly placed the window
      // off-screen whenever the source monitor was not at the origin (3+ monitor
      // rows). One affine helper keeps both axes consistent (DRY).
      const remapAxis = (coord, curOrigin, curSize, nextOrigin, nextSize) =>
        ((coord - curOrigin) / curSize) * nextSize + nextOrigin;

      rect.y = remapAxis(
        rect.y,
        currentWorkArea.y,
        currentWorkArea.height,
        nextWorkArea.y,
        nextWorkArea.height
      );
      rect.x = remapAxis(
        rect.x,
        currentWorkArea.x,
        currentWorkArea.width,
        nextWorkArea.x,
        nextWorkArea.width
      );
      return rect;
    }
    return null;
  }

  _clearTimeoutId(propertyName) {
    if (this[propertyName]) {
      GLib.Source.remove(this[propertyName]);
      this[propertyName] = 0;
    }
  }

  _removeSignals() {
    // First and before the guard, so a _bindSignals that threw partway or a later
    // step that throws here can't leave a handler on these process-lifetime sources.
    // disconnectObject is a no-op for nothing tracked; ?. covers a global already gone.
    this.ext.settings?.disconnectObject(this);
    global.display?.disconnectObject(this);
    global.window_manager?.disconnectObject(this);
    global.workspace_manager?.disconnectObject(this);
    Main.overview?.disconnectObject(this);
    // _bindSignals binds the workspaces before the settings and the overview
    this._tree?.workspaceManager?.destroy();

    if (!this._signalsBound) return;

    // forge-lvhp: windowsAllWorkspaces (get_tab_list NORMAL_ALL) excludes
    // DIALOG/MODAL_DIALOG, but trackWindow connects windowSignals/actorSignals to
    // those window types too — so a still-open tracked dialog would keep live
    // handlers bound to this disabled manager. Union the tab list with the tree's
    // WINDOW nodes (which include dialogs) so every tracked window is
    // disconnected. The tree is still live here (nulled later in disable());
    // de-dup by metaWindow identity.
    const allWindows = /** @type {Set<ForgeMetaWindow>} */ (
      new Set(this.windowsAllWorkspaces || [])
    );
    for (const wNode of this._tree ? this._tree.getNodeByType(NODE_TYPES.WINDOW) : []) {
      if (wNode.nodeValue) allWindows.add(wNode.nodeValue);
    }

    for (const metaWindow of allWindows) this._releaseWindow(metaWindow);

    this._clearTimeoutId("_renderTreeSrcId");
    this._clearTimeoutId("_reloadTreeSrcId");
    this._clearTimeoutId("_wsWindowAddSrcId");
    this._wsWindowAddQueue = null; // forge-wqlx: drain the pending re-home queue
    this._clearTimeoutId("_windowHomeReconcileSrcId");
    this._clearTimeoutId("_queueSourceId");
    this._clearTimeoutId("_manualResizeEndId");
    this._clearTimeoutId("_pointerFocusTimeoutId");
    this._lastHoveredWindow = null;
    this._lastHoverPointer = null;
    this._clearTimeoutId("_workspaceChangingTimeoutId");

    this._signalsBound = false;
  }

  /**
   * Disconnect a window's per-window and per-actor signals and drop its border
   * bins. Used for every window on disable and for a window that stops being a
   * window Forge manages (forge-e85).
   * @param {ForgeMetaWindow} metaWindow
   */
  _releaseWindow(metaWindow) {
    disconnectSignals(metaWindow, metaWindow.windowSignals);
    metaWindow.windowSignals = undefined;
    // Forget what Forge kept about it: tracked again later, the window may
    // have been moved meanwhile.
    Utils.resetWindowState(metaWindow);

    // bug-328: a window finalized (closed) while still referenced by a tree
    // WINDOW node throws on EVERY method — not just disconnect(). Probing
    // get_compositor_private() on such a wrapper would throw here, OUTSIDE
    // disconnectSignals' try/catch, aborting cleanup for every remaining
    // window (the g_signal_handler_disconnect storm this pass hardens against).
    // A finalized window's actor died with it, so there is nothing to clean.
    // An unmanaged window in its close animation no longer returns its actor
    // (Mutter clears it at unmanage, before the actor's destroy); its tree node
    // still holds the actor, as it does for windowDestroy's lookup.
    let windowActor = Utils.isWindowAlive(metaWindow)
      ? /** @type {ForgeActor} */ (
          metaWindow.get_compositor_private() ?? this._tree?.findNode(metaWindow)?.windowActor
        )
      : null;
    if (windowActor) {
      disconnectSignals(windowActor, windowActor.actorSignals);
      windowActor.actorSignals = undefined;
      // The first-frame handler that would clear this is gone, and a window
      // tracked again later doesn't go through _awaitFirstFrame.
      metaWindow.forgeAwaitingFirstFrame = false;
    }

    if (windowActor && windowActor.border) {
      windowActor.border.hide();
      if (global.window_group) {
        global.window_group.remove_child(windowActor.border);
      }
      windowActor.border = undefined;
    }

    if (windowActor && windowActor.splitBorder) {
      windowActor.splitBorder.hide();
      if (global.window_group) {
        global.window_group.remove_child(windowActor.splitBorder);
      }
      windowActor.splitBorder = undefined;
    }
  }

  renderTree(from, force = false) {
    if (!this.ext.settings) return;
    // forge-ds8f: a force render renders through a freeze, then the idle that
    // renders next (possibly one already pending) re-freezes. The debt lives on
    // the instance so a pending idle honours it, and any explicit freeze/unfreeze
    // (e.g. grab-op-end) settles it before it fires. With tiling off no idle is
    // queued to pay that debt, so the freeze stays.
    if (force && this._freezeRender && this.ext.settings.get_boolean("tiling-mode-enabled")) {
      this.unfreezeRender();
      this._refreezeAfterRender = true;
    }
    if (this._renderSuppressed()) {
      // No render runs (frozen, or tiling off), so lower or restore the pins
      // under a fullscreen window here.
      this._reconcileFullscreenFloatDemotion();
      this.updateDecorationLayout();
      this.updateBorderLayout();
    } else {
      if (!this._renderTreeSrcId) {
        this._renderTreeSrcId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
          try {
            // forge-opsl, forge-obka.5: re-check at FIRE time, not just call time.
            // A render scheduled earlier must not reflow the tree if a later path
            // froze rendering (e.g. grab-op-begin) or the user turned tiling off.
            if (this._renderSuppressed()) return false;
            // forge-4b6: must run before anything walks the tree — one dead
            // wrapper would throw out of this callback and abort the render.
            this.tree.pruneDeadWindows();
            this.processFloats();
            // forge-zo4: processFloats re-pins always-on-top floats via `set float`,
            // so the fullscreen demotion must run AFTER it to win, on every render.
            this._reconcileFullscreenFloatDemotion();
            this.tree.render(from);
            this.handleMaximizeOnSingle();
            this.updateDecorationLayout();
            this.updateBorderLayout();
          } finally {
            // Bug #531: a throw above must not leave the id set, or every
            // future renderTree() no-ops and new windows stay floating.
            this._renderTreeSrcId = 0;
            if (this._refreezeAfterRender) this.freezeRender();
          }
          return false;
        });
      }
    }
  }

  // Rendering is skipped while frozen (mid-grab) or while tiling is off.
  _renderSuppressed() {
    return this._freezeRender || !this.ext.settings?.get_boolean("tiling-mode-enabled");
  }

  processFloats() {
    const floatedByRule = [];
    const dropping = [];
    const taking = [];
    this.allNodeWindows.forEach((nodeWindow) => {
      let metaWindow = nodeWindow.nodeValue;
      // forge-te9o: never touch a node mid-drag. The float setter writes mode =
      // TILE, which would clobber GRAB_TILE and silently kill the in-flight drag.
      // Mirrors getTiledChildren's GRAB_TILE exclusion.
      if (nodeWindow.isGrabTile()) return;
      // forge-580l: a window Mutter has unmanaged (its close animation) keeps
      // its mode. Its workspace is null by then, which reads as one that tiles.
      if (!Utils.isWindowManaged(metaWindow)) return;
      const exempt = this.isFloatingExempt(metaWindow);
      // Feature #295: Also check if monitor should be tiled
      if (
        exempt ||
        !this.isActiveWindowWorkspaceTiled(metaWindow) ||
        !this.isActiveWindowMonitorTiled(metaWindow)
      ) {
        if (exempt && nodeWindow.isTile()) floatedByRule.push(nodeWindow);
        // A window a rule floats gives up its share. One whose workspace or
        // monitor stops tiling keeps it, as turning tiling off does, and so
        // does one floated only for a missing title or class, which can be
        // brief (_floatsByRole).
        if (
          exempt &&
          !nodeWindow.sharePending &&
          metaWindow.get_wm_class() &&
          metaWindow.get_title()
        ) {
          dropping.push(nodeWindow);
        }
        nodeWindow.float = true;
        if (!nodeWindow.userPlaced) this._placeDialog(metaWindow);
      } else {
        nodeWindow.float = false;
        if (nodeWindow.sharePending) taking.push(nodeWindow);
      }
    });
    // After the loop, once every window has its mode: the shares go to and come
    // from the siblings that tile. A minimized window takes its share when it
    // unminimizes (forge-dm2a).
    dropping.forEach((n) => this.tree.dropShare(n));
    taking
      .filter((n) => this.tree.getTiledChildren([n]).length > 0)
      .forEach((n) => this.tree.takeShare(n));
    const focusMetaWindow = this.focusMetaWindow;
    const focusNodeWindow = focusMetaWindow ? this.findNodeWindow(focusMetaWindow) : null;
    // A tiled window a rule now floats (the class toggle's other windows, a
    // title rule after a retitle) keeps its frame, where the tiles that take
    // its space would cover it. Raise it above them, under a focused float.
    // Not a float demoted under a fullscreen window (forge-5l9b), nor one that
    // shares its monitor and workspace with a fullscreen window it would cover.
    const fullscreen = this.allNodeWindows
      .map((n) => n.nodeValue)
      .filter((w) => Utils.isWindowAlive(w) && w.is_fullscreen());
    const underFullscreen = (w) =>
      fullscreen.some(
        (f) =>
          f !== w && f.get_monitor() === w.get_monitor() && f.get_workspace() === w.get_workspace()
      );
    const raisable = floatedByRule.filter(
      (n) => !this._pinDemoted(n) && !underFullscreen(n.nodeValue)
    );
    if (raisable.length > 0) {
      raisable.forEach((n) => Utils.safeRaise(n.nodeValue));
      if (focusNodeWindow?.isFloat() && !this._pinDemoted(focusNodeWindow)) {
        Utils.safeRaise(focusMetaWindow);
      }
    }
    // A focused window that tiles again (float toggle, tiling mode, a late
    // wm-class) shows in its groups without a focus change to record it.
    if (focusNodeWindow?.isWindow() && focusNodeWindow.isTile()) {
      this.tree.rememberShownWindow(focusNodeWindow);
    }
  }

  /**
   * Mutter centres a dialog over its parent, but on X11 it cascades a
   * normal-typed transient (a GTK4 window with a transient parent) to the work
   * area's corner. When a new dialog first shows (once Mutter has placed it)
   * and is not centred over its parent, centre it there, as i3 does with a
   * floating transient.
   *
   * forge-2ew: later, recenter it only when it overlaps a tiled window other
   * than its own parent, where it would be occluded. Non-transient floats, and
   * dialogs the user has moved or resized (node.userPlaced), are left where the
   * user put them.
   * @param {ForgeMetaWindow} metaWindow
   */
  _placeDialog(metaWindow) {
    const parent = metaWindow.get_transient_for && metaWindow.get_transient_for();
    if (!parent || metaWindow.forgeAwaitingFirstFrame) return;

    const dialogRect = metaWindow.get_frame_rect();
    const parentRect = parent.get_frame_rect();
    const offCentre =
      Math.abs(dialogRect.x + dialogRect.width / 2 - (parentRect.x + parentRect.width / 2)) > 1;
    const firstPlacement = metaWindow.forgeNewDialog && offCentre;
    metaWindow.forgeNewDialog = false;
    const place =
      firstPlacement ||
      this.allNodeWindows.some((n) => {
        const w = n.nodeValue;
        return (
          n.isTile() && w && w !== parent && Utils.rectsOverlap(dialogRect, w.get_frame_rect())
        );
      });
    if (!place) return;

    let x = parentRect.x + Math.floor((parentRect.width - dialogRect.width) / 2);
    let y = parentRect.y + Math.floor((parentRect.height - dialogRect.height) / 2);

    // The parent's work area: Mutter may have put the dialog on another monitor.
    const wa = Utils.getWorkAreaSafe(parent);
    if (wa) {
      x = Math.max(wa.x, Math.min(x, wa.x + wa.width - dialogRect.width));
      y = Math.max(wa.y, Math.min(y, wa.y + wa.height - dialogRect.height));
    }

    this.move(metaWindow, { x, y, width: dialogRect.width, height: dialogRect.height });
  }

  /**
   * forge-w7e (#469): React to a window's "Always on Top" state changing.
   *
   * "Always on Top" is GNOME's Z-axis stacking pin (make_above). isFloatingExempt
   * treats an above window as floating, so a re-render is all that's needed to
   * move a newly-pinned window out of the tree (and retile it when unpinned).
   * Forge only ever pins windows it is already floating, so this stays a no-op
   * for normal tiled windows until the user toggles always-on-top.
   */
  _handleUserAboveChange(_metaWindow) {
    // forge-zo4: ignore the notify::above that Forge itself emits while demoting
    // or restoring floats around a fullscreen window — only react to user pins.
    if (this._suppressAboveHandler) return;
    this.renderTree("notify-above");
  }

  get allNodeWindows() {
    return this.tree.getNodeByType(NODE_TYPES.WINDOW);
  }

  /**
   * Rename the index-keyed workspace and monitor nodes after a workspace reorder
   * (forge-5k87). When the signal map cannot say which workspace a node belongs
   * to, rebuild the tree; the map is torn down first because it is keyed by the
   * old indices and bindWorkspaceSignals skips an index it already holds.
   */
  _syncWorkspaceOrder() {
    if (this.tree.workspaceManager.renumberWorkspacesAfterReorder()) return;
    this.tree.workspaceManager.destroy();
    this.reloadTree("workspaces-reordered");
  }

  /**
   * Reloads the tree. This is an expensive operation.
   * Useful when using dynamic workspaces in GNOME-shell.
   * Delegates tree operations to tree.reload().
   *
   * @param {string} from - Debug identifier for where reload was triggered
   */
  reloadTree(from) {
    if (!this._reloadTreeSrcId) {
      this._reloadTreeSrcId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
        try {
          // forge-bqa: capture stacked/tabbed groupings (in-memory only) before
          // reload() wipes the tree, then restore them after the windows are
          // re-tracked flat, so a reload (e.g. extension re-enable on resume)
          // doesn't drop the user's stacks/tabs.
          const layoutGroups = this.tree.snapshotLayoutGroups();
          // Delegate tree structure reload to Tree class
          this.tree.reload();
          // WindowManager handles window tracking and rendering
          this.trackCurrentWindows();
          this.tree.restoreLayoutGroups(layoutGroups);
          this.renderTree(from);
        } finally {
          // Always clear the id; otherwise a throw mid-reload would leave it set
          // and the guard above would block every future reloadTree this session.
          this._reloadTreeSrcId = 0;
        }
        return false;
      });
    }
  }

  sameParentMonitor(firstNode, secondNode) {
    if (!firstNode || !secondNode) return false;
    if (!firstNode.nodeValue || !secondNode.nodeValue) return false;
    // get_workspace() throws on a finalized wrapper, so probe liveness before
    // dereferencing (matches swapPairs, the caller that runs right after us).
    if (!Utils.isWindowAlive(firstNode.nodeValue)) return false;
    if (!Utils.isWindowAlive(secondNode.nodeValue)) return false;
    const firstWs = firstNode.nodeValue.get_workspace();
    const secondWs = secondNode.nodeValue.get_workspace();
    if (!firstWs || !secondWs) return false;
    let firstMonWs = Utils.createMonitorWorkspaceId(
      firstNode.nodeValue.get_monitor(),
      firstWs.index()
    );
    let secondMonWs = Utils.createMonitorWorkspaceId(
      secondNode.nodeValue.get_monitor(),
      secondWs.index()
    );
    return firstMonWs === secondMonWs;
  }

  showWindowBorders() {
    return this.decorationManager.showWindowBorders();
  }

  updateBorderLayout() {
    return this.decorationManager.updateBorderLayout();
  }

  calculateGaps(...a) {
    return this.decorationManager.calculateGaps(...a);
  }

  /**
   * Bug #305 fix: Normalize sibling percentages to ensure they sum to 1.0
   * This prevents resize drift when resizing windows with 3+ siblings.
   * @param {Node} parentNode - The parent node containing children to normalize
   */
  _normalizeSiblingPercents(parentNode) {
    if (!parentNode) return;

    // Skip STACKED/TABBED - they don't use percent-based layout (children overlap)
    // Initializing from rect would produce invalid percents (each child rect = full container)
    // Guard against non-Node objects that might lack these methods
    if (parentNode.isStackedOrTabbed()) return;

    const children = this.tree.getTiledChildren(parentNode.childNodes);
    if (children.length <= 1) return;

    // Get parent size for calculating proportions
    const orientation = Utils.orientationFromLayout(parentNode.layout);
    const parentSize =
      orientation === ORIENTATION_TYPES.HORIZONTAL
        ? parentNode.rect?.width
        : parentNode.rect?.height;

    // First pass: initialize uninitialized children based on current rect
    children.forEach((child) => {
      if (!child.percent || child.percent <= 0) {
        // Calculate percent from current rect if available
        if (child.rect && parentSize && parentSize > 0) {
          const childSize =
            orientation === ORIENTATION_TYPES.HORIZONTAL ? child.rect.width : child.rect.height;
          child.percent = childSize / parentSize;
        } else {
          // Fallback to equal distribution
          child.percent = 1.0 / children.length;
        }
      }
    });

    // Second pass: normalize all percentages to sum to 1.0
    let totalPercent = 0;
    children.forEach((child) => {
      totalPercent += child.percent;
    });

    if (totalPercent > 0 && Math.abs(totalPercent - 1.0) > 0.001) {
      const scale = 1.0 / totalPercent;
      children.forEach((child) => {
        child.percent *= scale;
      });
    }
  }

  /**
   * Feature #315: Maximize single window when only one tiled window on monitor
   */
  /**
   * Tiled, non-minimized window nodes directly hosted on a monitor. Shared by
   * handleMaximizeOnSingle (the maximize-on-single feature) and
   * _keepsMaximizedTile, which the external-maximize rejection and tree.apply
   * use, so the "sole tiled window" predicate cannot drift between them (drift
   * would loop: unmaximize -> render -> handleMaximizeOnSingle -> maximize -> ...).
   */
  _tiledWindowsOnMonitor(monitorNode) {
    if (!monitorNode) return [];
    return monitorNode
      .getNodeByMode(WINDOW_MODES.TILE)
      .filter((t) => t.isWindow() && Utils.isWindowAlive(t.nodeValue) && !t.nodeValue.minimized);
  }

  /**
   * Whether window-maximize-on-single maximizes a lone tiled window. A screen-edge
   * margin (window-margin-*) reserves that edge for a panel or dock, which a
   * maximize would cover, so with any margin set the lone window tiles inside the
   * margins instead. Shared by handleMaximizeOnSingle and _keepsMaximizedTile so
   * they cannot disagree into a maximize<->unmaximize render loop.
   */
  _maximizesOnSingle() {
    const settings = this.ext.settings;
    if (!settings?.get_boolean("window-maximize-on-single")) return false;
    return ["top", "bottom", "left", "right"].every(
      (edge) => settings.get_uint(`window-margin-${edge}`) === 0
    );
  }

  handleMaximizeOnSingle() {
    if (!this._maximizesOnSingle()) return;

    let activeWsNode = this.currentWsNode;
    if (!activeWsNode) return;

    let monitors = activeWsNode.getNodeByType(NODE_TYPES.MONITOR);
    monitors.forEach((monitor) => {
      let tiled = this._tiledWindowsOnMonitor(monitor);
      if (tiled.length === 1) {
        let metaWindow = tiled[0].nodeValue;
        // forge-fw8: a lone fullscreen window is "not maximized" — don't
        // force-maximize it, that fights the fullscreen surface.
        if (metaWindow.is_fullscreen && metaWindow.is_fullscreen()) return;
        if (Compat.isNotMaximized(metaWindow)) {
          Compat.maximize(metaWindow);
          metaWindow.forgeMaximizedOnSingle = true;
        }
      }
    });
  }

  /**
   * Feature #462: Unmaximize other windows when a new window is tiled alongside
   */
  handleUnmaximizeForTiling(newNodeWindow) {
    if (!this.ext.settings) return;
    if (!this.ext.settings.get_boolean("auto-unmaximize-for-tiling")) return;
    // A new window's node is FLOAT until processFloats runs, so isFloat() would
    // skip every window: ask whether it will tile instead.
    if (!newNodeWindow || this.isFloatingExempt(newNodeWindow.nodeValue)) return;

    // Find the monitor node for this window
    const monitorNode = this.tree.findParent(newNodeWindow, NODE_TYPES.MONITOR);
    if (!monitorNode) return;

    // Get all windows on this monitor
    const windows = monitorNode.getNodeByType(NODE_TYPES.WINDOW);

    windows.forEach((nodeWindow) => {
      if (nodeWindow === newNodeWindow) return;

      const metaWindow = nodeWindow.nodeValue;
      // forge-z9ky: pre-prune path (trackWindow → window-created); a finalized
      // wrapper is truthy so `.minimized` would throw. isWindowAlive null-checks.
      if (!Utils.isWindowAlive(metaWindow) || metaWindow.minimized) return;
      if (!Compat.isMaximized(metaWindow)) return;
      if (nodeWindow.isFloat()) return;

      this._unmaximizeOnceDrawn(metaWindow);
    });
  }

  /**
   * Track meta/mutter windows and append them to the tree.
   * Windows can be attached on any of the following Node Types:
   * MONITOR, CONTAINER
   *
   */
  trackWindow(_display, metaWindow) {
    const settings = this.ext.settings;
    if (!settings) return;
    // Make window types configurable
    if (this._validWindow(metaWindow)) {
      let existNodeWindow = this.tree.findNode(metaWindow);
      Logger.debug(`Meta Window ${metaWindow.get_title()} ${metaWindow.get_window_type()}`);
      if (!existNodeWindow) {
        // forge-mhje: auto-split must run ONLY for a genuinely new, valid window,
        // and before it attaches — never for popups/tooltips (fail _validWindow) or
        // reload re-tracks (existNodeWindow truthy), which would otherwise wrap the
        // focused window in a phantom single-child CON.
        if (settings.get_boolean("auto-split-enabled") && this.focusMetaWindow) {
          let currentFocusNode = this.tree.findNode(this.focusMetaWindow);
          if (currentFocusNode) {
            const parent = currentFocusNode.parentNode;
            let layout = parent.layout;
            // forge-5bdc: a direction the user just chose with Split for the focused
            // window holds until a tiled neighbour takes it (floats don't count).
            const chosen =
              parent.splitChosenFor === this.focusMetaWindow &&
              this.tree.getTiledChildren(parent.childNodes).length === 1;
            if ((layout === LAYOUT_TYPES.HSPLIT || layout === LAYOUT_TYPES.VSPLIT) && !chosen) {
              let frameRect = this.focusMetaWindow.get_frame_rect();
              let orientation = frameRect.width > frameRect.height ? "horizontal" : "vertical";
              this.command({ name: "Split", orientation: orientation, auto: true });
            }
          }
        }
        // forge-tnth (#299/#427/#388/#353): where to initially home a new window.
        // 'pointer' (default) uses the active/pointer monitor as before;
        // 'window-actual' places it on the window's own monitor from the start,
        // matching where updateMetaWorkspaceMonitor would re-home it anyway and
        // avoiding a redundant re-home for apps that restore their own geometry.
        const placement = settings.get_string("new-window-placement");
        // On Wayland get_monitor() can be -1 before the window is positioned;
        // fall back to the pointer monitor so we don't build an invalid
        // monitor-workspace id and fire a spurious reloadTree. (forge-4cv/4dm/91s/vmx)
        const windowMonitor = metaWindow.get_monitor();
        const activeMonitor =
          placement === "window-actual" && windowMonitor >= 0
            ? windowMonitor
            : global.display.get_current_monitor();
        const activeWorkspace = global.display.get_workspace_manager().get_active_workspace_index();
        let metaMonWs = Utils.createMonitorWorkspaceId(activeMonitor, activeWorkspace);

        // Check if the active monitor / workspace has windows
        let metaMonWsNode = this.tree.findNode(metaMonWs);
        if (!metaMonWsNode) {
          // Reload the tree as a last resort
          this.reloadTree("no-meta-monws");
          return;
        }

        let windowNodes = metaMonWsNode.getNodeByType(NODE_TYPES.WINDOW);
        let hasWindows = windowNodes.length > 0;

        const attachTarget = this._resolveAttachTarget(metaMonWsNode, windowNodes, hasWindows);

        let nodeWindow = this.tree.createNode(
          attachTarget.nodeValue,
          NODE_TYPES.WINDOW,
          metaWindow,
          WINDOW_MODES.FLOAT
        );
        if (!nodeWindow) return;

        metaWindow.firstRender = true;

        let windowActor = /** @type {ForgeActor} */ (metaWindow.get_compositor_private());

        this._bindWindowSignals(metaWindow, windowActor);

        if (!windowActor.border) {
          let border = new St.Bin({ style_class: "window-tiled-border" });

          if (global.window_group) global.window_group.add_child(border);

          windowActor.border = border;
          border.show();
        }

        this.postProcessWindow(nodeWindow);

        // disable() lifts Forge's pins, and a screen lock can disable and
        // enable Forge (gnome-shell disables the extensions after one it
        // disables, such as one that does not run on the lock screen, and
        // enables them again): with tiling off no render pins them again.
        this._pinWithTilingOff(nodeWindow);

        this.queueEvent(
          {
            name: "window-create-queue",
            callback: () => {
              if (!Utils.isWindowAlive(metaWindow)) return;
              // Feature #462: Unmaximize other windows when new window tiled alongside.
              // Not at creation: a Wayland window has no title yet then, so it
              // would count as a window that floats.
              this.handleUnmaximizeForTiling(nodeWindow);
              this._unmaximizeOnceDrawn(metaWindow);
              this.renderTree("window-create", true);
            },
          },
          200
        );

        // forge-7m3: Give the new window a fair share while preserving the
        // existing windows' custom proportions, instead of zeroing every sibling
        // (which forced an equal re-split and discarded user resizes).
        // forge-3hsv: but only for windows that will actually tile. Permanently
        // float-exempt windows (dialogs, transients, always-on-top) are created
        // FLOAT and never tile, so carving them a share would leave the tiled
        // siblings summing < 1 and corrupt the split. isFloatingExempt reads the
        // window type/overrides available now; isFloat() can't be used here
        // because every new node is FLOAT until processFloats runs.
        // A window that does not tile yet (a Wayland window has no title or class
        // at this point, or its workspace or monitor is not tiling) gets its
        // share from processFloats when it first tiles.
        if (
          !this.isFloatingExempt(metaWindow) &&
          this.isActiveWindowWorkspaceTiled(metaWindow) &&
          this.isActiveWindowMonitorTiled(metaWindow)
        ) {
          this.tree.takeShare(nodeWindow);
        } else {
          nodeWindow.sharePending = true;
        }
      }
    }
  }

  /**
   * Resolve the node a brand-new window should attach under, within the active
   * monitor/workspace container (metaMonWsNode). Precedence:
   *   1. the tree's current attachNode, if it still resolves;
   *   2. Feature #227 fallback: the last focused window, when it lives under this
   *      monitor/workspace;
   *   3. otherwise this monitor/workspace container itself.
   * When an attach target is found but this container already has windows, the
   * target is only honored if it lives here; else we attach to the first window
   * here so the new window lands beside its visible neighbors.
   */
  _resolveAttachTarget(metaMonWsNode, windowNodes, hasWindows) {
    let attachTarget = this.tree.attachNode;
    attachTarget = attachTarget ? this.tree.findNode(attachTarget.nodeValue) : null;

    // Feature #227: Use last focused window as fallback when no attach target
    if (!attachTarget && this.lastFocusedWindow) {
      const lastFocusNode = this.tree.findNode(this.lastFocusedWindow.nodeValue);
      if (lastFocusNode && metaMonWsNode.contains(lastFocusNode)) {
        attachTarget = lastFocusNode;
      }
    }

    if (!attachTarget) return metaMonWsNode;
    if (!hasWindows) return metaMonWsNode;
    return metaMonWsNode.contains(attachTarget) ? attachTarget : windowNodes[0];
  }

  /**
   * Bind the per-window and per-actor signals for a newly tracked window, once.
   * The handlers close over windowActor (border hiding) and `this`; they are
   * stored on metaWindow.windowSignals / windowActor.actorSignals for disable().
   * @param {ForgeMetaWindow} metaWindow
   * @param {ForgeActor} windowActor
   */
  _bindWindowSignals(metaWindow, windowActor) {
    if (!metaWindow.windowSignals) {
      let windowSignals = [
        metaWindow.connect("position-changed", (_metaWindow) => {
          let from = "position-changed";
          this.updateMetaPositionSize(_metaWindow, from);
        }),
        metaWindow.connect("size-changed", (_metaWindow) => {
          let from = "size-changed";
          this.updateMetaPositionSize(_metaWindow, from);
        }),
        // Mutter emits unmanaging before it refocuses (meta_window_unmanage), while
        // the node is still attached. The actor's destroy comes after the close
        // animation, by when the default focus has already moved.
        metaWindow.connect("unmanaging", (_metaWindow) => {
          const nodeWindow = this.tree.findNode(_metaWindow);
          this._restoreFocusAfterWindowClosed(this._captureFocusRestoreIfFocused(nodeWindow));
        }),
        metaWindow.connect("unmanaged", (_metaWindow) => {
          this.hideActorBorder(windowActor);
          // forge-ph7f: drop any pending Wayland stacking-pin timer for a
          // closed window so it can't fire against a destroyed MetaWindow.
          if (_metaWindow._forgeStackTimeoutId) {
            GLib.Source.remove(_metaWindow._forgeStackTimeoutId);
            _metaWindow._forgeStackTimeoutId = 0;
          }
          // Mutter has let the window go, and its focus pin with it: only the
          // state moves.
          const state = Utils.windowState(_metaWindow);
          state.pin = nextPin(state.pin, "unmanaged");
          Utils.resetWindowState(_metaWindow);
        }),
        metaWindow.connect("focus", (_metaWindowFocus) => {
          // The focus order _captureFocusRestore ranks by. Mutter emits focus on
          // every focus change, keyboard and hover alike, where it also updates the
          // workspace's MRU list. Monotonic time keeps the order across a re-enable.
          Utils.windowState(_metaWindowFocus).focusTime = GLib.get_monotonic_time();
          this.queueEvent({
            name: "focus-update",
            coalesce: true,
            callback: () => {
              // forge-09kp: a click that focuses a window and starts dragging it
              // lands this event mid-grab; keep the drag freeze (it also gates
              // the stacked/tabbed re-stack below). Outside a grab, unfreezing is
              // the safety net for a stranded freeze.
              if (!this.grabOp) this.unfreezeRender();
              this.updateBorderLayout();
              this.updateDecorationLayout();
              // forge-d5mm: this no-ops on a falsy arg, so the focused node
              // must be resolved and passed — otherwise click/alt-tab/hover
              // focus never re-stacks a STACKED or raises a TABBED container.
              let focusNodeWindow = this.tree.findNode(this.focusMetaWindow);
              this.updateGroupFocus(focusNodeWindow);
              this.movePointerWith(focusNodeWindow);
            },
          });
          let focusNodeWindow = this.tree.findNode(this.focusMetaWindow);
          if (focusNodeWindow) {
            // handle the attach node
            this.tree.attachNode = focusNodeWindow._parent;
            if (this.floatingWindow(focusNodeWindow)) {
              this.queueEvent({
                name: "raise-float",
                coalesce: true,
                callback: () => {
                  // Raise the focused float above the tiled grid (and other
                  // floats) instead of pinning dialogs always-on-top. Mutter
                  // raises transient children with their parent, so a focused
                  // window keeps its popup on top. Re-resolve focus live: the
                  // callback runs at idle and focus may have moved on.
                  // forge-5l9b: but never a float demoted under a fullscreen
                  // window — raise() would undo the reconcile's lower() without
                  // touching is_above(), so nothing would ever re-demote it.
                  const fw = this.focusMetaWindow;
                  const fwNode = fw ? this.tree.findNode(fw) : null;
                  if (fwNode && this.floatingWindow(fwNode) && !this._pinDemoted(fwNode))
                    Utils.safeRaise(fw);
                  this.renderTree("raise-float-queue");
                },
              });
            }
            this.tree.attachNode = focusNodeWindow;
          }
          this.renderTree("focus", true);
        }),
        metaWindow.connect("workspace-changed", (_metaWindow) => {
          // forge-6pe: coalesce bursts of workspace-changed (GNOME's
          // insertWorkspace moves many windows synchronously) into one
          // settled reconcile so nested layouts are not flattened.
          this._queueWindowHomeReconcile();
        }),
        metaWindow.connect("notify::above", (_metaWindow) => {
          // forge-w7e (#469): a user pinning a tiled window "Always on Top"
          // should float it out of the tree, and unsetting returns it to tile.
          this._handleUserAboveChange(_metaWindow);
        }),
        metaWindow.connect("notify::wm-class", (_metaWindow) => {
          // forge-3qq (#482): some apps (Anki, Opera, many Flatpaks) report a
          // null wm_class at map time, so isFloatingExempt floats them and they
          // never auto-tile. Re-render once the class lands so processFloats can
          // re-evaluate; renderTree debounces to a single idle pass.
          // forge-2uc0: those same apps had a null Shell app at map time, so the
          // node never built a tab. Refresh the node's app + tab before render.
          const node = this.tree.findNode(_metaWindow);
          node?.refreshApp();
          // With tiling off the render does not run: the class decides the pin
          if (node) this._pinWithTilingOff(node);
          this.renderTree("wm-class-changed");
        }),
        metaWindow.connect("notify::title", (_metaWindow) => {
          // A window with no title yet floats by role (_floatsByRole); with
          // tiling off no render re-decides its pin once the title lands.
          const node = this.tree.findNode(_metaWindow);
          if (node) this._pinWithTilingOff(node);
        }),
        metaWindow.connect("notify::window-type", (_metaWindow) => {
          // forge-e85 (#109): a type can change after the window is tracked
          // (Desktop Icons NG retypes its NORMAL toplevel to DESKTOP; dialogs
          // flip NORMAL <-> MODAL_DIALOG). A window Forge no longer manages
          // leaves the tree as a closed one does; otherwise re-render so
          // processFloats re-evaluates it. With tiling off the render does not
          // run: the type (a dialog floats) decides the pin.
          if (this._validWindow(_metaWindow)) {
            const node = this.tree.findNode(_metaWindow);
            if (node) this._pinWithTilingOff(node);
            this.renderTree("window-type-changed");
            return;
          }
          // Drop Forge's float-always-on-top pin too: an above DESKTOP window
          // sits over every normal window, and nothing would unpin it later.
          this._liftForgePin(_metaWindow, "untrack");
          const windowActor = _metaWindow.get_compositor_private();
          this._releaseWindow(_metaWindow);
          if (windowActor) this.windowDestroy(windowActor);
        }),
      ];
      metaWindow.windowSignals = windowSignals;
    }

    if (!windowActor.actorSignals) {
      let actorSignals = [windowActor.connect("destroy", this.windowDestroy.bind(this))];
      windowActor.actorSignals = actorSignals;
    }
  }

  postProcessWindow(nodeWindow) {
    let metaWindow = nodeWindow.nodeValue;
    if (metaWindow) {
      if (metaWindow.get_title() === this.prefsTitle) {
        // A just-mapped window can report no workspace; guard the deref so the
        // prefs-window centering below still runs.
        const workspace = metaWindow.get_workspace();
        if (workspace) {
          workspace.activate_with_focus(metaWindow, global.display.get_current_time());
        }
        this.moveCenter(metaWindow);
      }
      // forge-f081: the old else-branch called movePointerWith(metaWindow), but
      // movePointerWith expects a tree Node (it guards on ._data) so the raw
      // Meta.Window made it a no-op since 2023. Pointer-follow for a new focus-
      // stealing window is already handled by the queued focus handler with a
      // proper Node — the dead call is removed rather than "fixed" into a warp
      // that would yank the pointer to non-focus-stealing new windows.
    }
  }

  updateGroupFocus(focusNodeWindow) {
    return this.focusManager.updateGroupFocus(focusNodeWindow);
  }

  _isInSkipList(settingKey, value) {
    if (!this.ext.settings) return false;
    let skipStr = this.ext.settings.get_string(settingKey);
    if (!skipStr || skipStr.trim() === "") return false;
    return skipStr.split(",").some((item) => item.trim() === `${value}`);
  }

  /**
   * Check if a given workspace index is skipped for tiling.
   * @param {number} wsIndex - Workspace index to check
   * @returns {boolean} True if workspace is skipped (not tiled)
   */
  _isWorkspaceSkipped(wsIndex) {
    return this._isInSkipList("workspace-skip-tile", wsIndex);
  }

  /**
   * Check if a Meta Window's workspace is skipped for tiling.
   */
  isActiveWindowWorkspaceTiled(metaWindow) {
    if (!metaWindow) return true;
    let activeWorkspaceForWin = metaWindow.get_workspace();
    if (!activeWorkspaceForWin) return true;
    return !this._isWorkspaceSkipped(activeWorkspaceForWin.index());
  }

  /**
   * Check the current active workspace's tiling mode
   */
  isCurrentWorkspaceTiled() {
    let wsMgr = global.workspace_manager;
    let wsIndex = wsMgr.get_active_workspace_index();
    return !this._isWorkspaceSkipped(wsIndex);
  }

  /**
   * Feature #295: Check if a window's monitor should be tiled
   */
  isActiveWindowMonitorTiled(metaWindow) {
    if (!metaWindow) return true;
    return !this._isInSkipList("monitor-skip-tile", metaWindow.get_monitor());
  }

  trackCurrentWindows() {
    this.tree.attachNode = null;
    let windowsAll = this.windowsAllWorkspaces;
    for (let i = 0; i < windowsAll.length; i++) {
      let metaWindow = windowsAll[i];
      this.trackWindow(global.display, metaWindow);
      // This updates and handles dynamic workspaces
      this.updateMetaWorkspaceMonitor(
        "track-current-windows",
        metaWindow.get_monitor(),
        metaWindow
      );
    }
    this.updateDecorationLayout();
  }

  _validWindow(metaWindow) {
    // Bug #309, #322 fix: Filter out XWayland Video Bridge and ddterm windows
    const wmClass = metaWindow.get_wm_class();
    if (wmClass && wmClass.toLowerCase().includes("xwaylandvideobridge")) {
      return false;
    }
    if (wmClass && wmClass.toLowerCase().includes("ddterm")) {
      return false;
    }

    const windowType = metaWindow.get_window_type();
    if (INVALID_WINDOW_TYPES.has(windowType)) return false;
    return VALID_WINDOW_TYPES.has(windowType);
  }

  _destroyActorBorder(...a) {
    return this.decorationManager._destroyActorBorder(...a);
  }

  windowDestroy(actor) {
    // Release any resources on the window
    this._destroyActorBorder(actor, "border");
    this._destroyActorBorder(actor, "splitBorder");

    let nodeWindow;
    nodeWindow = this.tree.findNodeByActor(actor);

    // forge-s02h: lastFocusedWindow is dereferenced inside deferred pointer
    // warps (storePointerLastPosition); clear it when its node closes so it
    // can't survive as a stale/disposed reference.
    if (nodeWindow && this.lastFocusedWindow === nodeWindow) {
      this.lastFocusedWindow = null;
    }

    if (nodeWindow?.isWindow()) {
      // Bug #470 (forge-6qr) / #258: snapshot the focus-restoration context while
      // the tree is still intact — removeNode detaches the node (nulls parentNode),
      // after which neither its siblings nor its workspace can be resolved.
      const focusRestore = this._captureFocusRestoreIfFocused(nodeWindow);

      this.tree.removeNode(nodeWindow);
      // forge-zo4: a closing fullscreen window does not fire in-fullscreen-changed.
      // The node is already detached, so reconciling now restores floats that were
      // demoted for it (no-op when the closed window wasn't fullscreen).
      this._reconcileFullscreenFloatDemotion();
      this.renderTree("window-destroy-quick", true);
      this.removeWindowOverrides(nodeWindow.nodeValue);

      if (focusRestore) this._restoreFocusAfterWindowClosed(focusRestore);
    }

    // find the next attachNode here
    let focusNodeWindow = this.tree.findNode(this.focusMetaWindow);
    if (focusNodeWindow) {
      this.tree.attachNode = focusNodeWindow.parentNode;
    }

    this.queueEvent({
      name: "window-destroy",
      callback: () => {
        this.renderTree("window-destroy", true);
      },
    });
  }

  /** The focus restore for a closing window that still has focus (#258), else null. */
  _captureFocusRestoreIfFocused(nodeWindow) {
    const metaWindow = nodeWindow?.nodeValue;
    if (!nodeWindow?.isWindow() || !metaWindow || this.focusMetaWindow !== metaWindow) return null;
    if (!this.ext.settings?.get_boolean("tiling-mode-enabled")) return null;
    return this._captureFocusRestore(nodeWindow);
  }

  /**
   * Bug #470 (forge-6qr) / #258: snapshot focus-restoration candidates BEFORE the
   * closed node is detached. removeNode nulls parentNode, after which siblings and
   * the owning workspace are unrecoverable from the tree. Capturing the workspace
   * NODE (not the globally active workspace) keeps restoration on the workspace the
   * window actually closed on, so closing a window never pulls focus to another one.
   */
  _captureFocusRestore(closedNodeWindow) {
    const parent = closedNodeWindow.parentNode;
    const workspaceNode = this.tree.findAncestor(closedNodeWindow, NODE_TYPES.WORKSPACE);
    // Windows in focus order, most recently focused first; a window never focused
    // sorts last. Mutter's own order (the workspace's MRU list) is reachable only
    // through get_tab_list, which asserts on a window that is unmanaging, as the
    // closing window is here; so the order is Forge's, stamped by the focus handler.
    const rank = (node) =>
      -((node.nodeValue && Utils.windowState(node.nodeValue).focusTime) ?? -Infinity);
    const siblings = parent
      ? parent.childNodes
          .filter((node) => node.isWindow() && node !== closedNodeWindow && node.nodeValue)
          .sort((a, b) => rank(a) - rank(b))
      : [];
    // The closed window's transient parent, its parent, and so on.
    const transientAncestors = [];
    const closed = closedNodeWindow.nodeValue;
    let ancestor = Utils.isWindowAlive(closed) ? closed.get_transient_for() : null;
    while (ancestor && Utils.isWindowAlive(ancestor) && !transientAncestors.includes(ancestor)) {
      transientAncestors.push(ancestor);
      ancestor = ancestor.get_transient_for();
    }
    return { closedNodeWindow, transientAncestors, siblings, workspaceNode, rank };
  }

  _restoreFocusAfterWindowClosed(restore) {
    if (!restore) return;

    Logger.debug(`Restoring focus after window closed`);

    const activate = (metaWindow) => {
      // forge-dvce: runs synchronously inside windowDestroy pre-prune, so a
      // finalized sibling wrapper's .minimized/raise() would throw and abort the
      // rest of the destroy (queued render never enqueued).
      // An unmanaged window (closing with its dialog) can't take focus.
      if (!Utils.isWindowManaged(metaWindow) || metaWindow.minimized) return false;
      Utils.safeRaise(metaWindow);
      Utils.safeFocus(metaWindow, global.display.get_current_time());
      Utils.safeActivate(metaWindow, global.display.get_current_time());
      return true;
    };

    // A closed dialog gives focus back to the window it belongs to, or that
    // window's own parent, on this workspace: Mutter's default focus does the
    // same (focus_ancestor_or_mru_window).
    const workspace = global.workspace_manager.get_active_workspace();
    for (const ancestor of restore.transientAncestors) {
      if (ancestor.located_on_workspace(workspace) && activate(ancestor)) return;
    }

    // Otherwise the sibling in the closed window's container focused most recently.
    for (const sibling of restore.siblings) {
      if (activate(sibling.nodeValue)) return;
    }

    // Otherwise, a NORMAL window on the closed window's OWN workspace. The type
    // filter (preserved from the prior implementation) keeps focus off transient
    // dialogs/utility windows, which are also tracked as tree window nodes.
    const wsNode = restore.workspaceNode;
    if (!wsNode) return;
    // The one focused most recently, like Mutter's default focus.
    const candidates = wsNode
      .getNodeByType(NODE_TYPES.WINDOW)
      .filter(
        (node) =>
          node !== restore.closedNodeWindow &&
          // forge-dvce: guard get_window_type() against finalized wrappers.
          Utils.isWindowAlive(node.nodeValue) &&
          node.nodeValue.get_window_type() === Meta.WindowType.NORMAL
      )
      .sort((a, b) => restore.rank(a) - restore.rank(b));
    for (const node of candidates) {
      if (activate(node.nodeValue)) return;
    }
  }

  /**
   * Handles any workspace/monitor update for the Meta.Window.
   */
  updateMetaWorkspaceMonitor(from, _monitor, metaWindow) {
    if (this._validWindow(metaWindow)) {
      const metaWorkspace = metaWindow.get_workspace();
      if (metaWorkspace === null) return;
      let existNodeWindow = this.tree.findNode(metaWindow);
      let metaMonWs = Utils.createMonitorWorkspaceId(
        metaWindow.get_monitor(),
        metaWorkspace.index()
      );
      let metaMonWsNode = this.tree.findNode(metaMonWs);
      if (existNodeWindow) {
        if (existNodeWindow.parentNode && metaMonWsNode) {
          // Uses the existing workspace, monitor that the metaWindow
          // belongs to.
          let containsWindow = metaMonWsNode.contains(existNodeWindow);
          if (!containsWindow) {
            this._rehomeWindowPreservingContainer(existNodeWindow, metaWindow, metaMonWsNode);

            // Ensure that the workspace tiling is honored
            if (this.isActiveWindowWorkspaceTiled(metaWindow)) {
              if (this.grabOp !== Meta.GrabOp.WINDOW_BASE) this.updateGroupFocus(existNodeWindow);
            } else {
              // forge-5l9b: skip floats demoted under a fullscreen window —
              // raise() would silently undo _reconcileFullscreenFloatDemotion.
              if (this.floatingWindow(existNodeWindow) && !this._pinDemoted(existNodeWindow)) {
                Utils.safeRaise(existNodeWindow.nodeValue);
              }
            }
          }
        }
        // A skipped workspace or monitor floats the window: with tiling off
        // no render re-decides its pin.
        this._pinWithTilingOff(existNodeWindow);
      }
      this.renderTree(from);
    }
  }

  /**
   * forge-6pe: Re-home a window onto `destNode`, preserving an intact sub-tree.
   *
   * If the window's enclosing container is migrating in full to the same
   * destination, the whole container is moved (walking up to the highest such
   * ancestor) so nested sub-splits / proportions survive; otherwise just the
   * window moves (the normal single-window send-to-workspace behavior).
   *
   * @param {Node} existNodeWindow - The tracked window node to re-home.
   * @param {Meta.Window} metaWindow - Its Meta.Window (defines the destination).
   * @param {Node} destNode - The destination monitor node.
   */
  _rehomeWindowPreservingContainer(existNodeWindow, metaWindow, destNode) {
    let nodeToMove = existNodeWindow;
    let ancestor = existNodeWindow.parentNode;
    while (
      ancestor &&
      ancestor.nodeType === NODE_TYPES.CON &&
      this._containerFullyMigrates(ancestor, metaWindow)
    ) {
      nodeToMove = ancestor;
      ancestor = ancestor.parentNode;
    }

    let sourceParent = nodeToMove.parentNode;
    let sourceFullyMigrates = this._containerFullyMigrates(sourceParent, metaWindow);
    // A monitor's whole layout moving into an empty node on the same monitor is
    // the workspace itself moving (GNOME inserting a workspace, sticky windows
    // following a switch), so it keeps its layout, as an i3 workspace does
    // (forge-u1x4). A move to another monitor keeps that monitor's own layout.
    if (
      sourceFullyMigrates &&
      sourceParent.nodeType === NODE_TYPES.MONITOR &&
      Utils.monitorIndex(sourceParent.nodeValue) === Utils.monitorIndex(destNode.nodeValue) &&
      this.tree.getTiledChildren(sourceParent.childNodes).length > 0 &&
      this.tree.getTiledChildren(destNode.childNodes).length === 0
    ) {
      destNode.layout = sourceParent.layout;
      destNode.splitLayout = sourceParent.splitLayout;
    }
    // Siblings going to the same place move together and keep their proportions
    // (GNOME inserting a workspace shifts whole layouts). Arrivals that join
    // windows living on the destination get a fair share of it instead: the
    // percent they carry was a share of the source. Every window living there
    // that tiles or will tile counts: one that floats because the destination
    // does not tile keeps its share, while a float of its own (a dialog, a rule)
    // has none. A window that does not tile there yet (it floated on its old
    // workspace, or the destination does not tile) drops that percent and gets
    // its share from processFloats when it tiles. Windows still on the
    // destination node but on their way out (the next shifted workspace) don't
    // count.
    const arriving = sourceParent.childNodes.filter(
      (node) => node === nodeToMove || this._containerFullyMigrates(node, metaWindow)
    );
    const joining = destNode.childNodes.some(
      (node) =>
        this._containerFullyMigrates(node, metaWindow) &&
        node
          .getNodeByType(NODE_TYPES.WINDOW)
          .some((windowNode) => !this.isFloatingExempt(windowNode.nodeValue))
    );
    const destTiles =
      this.isActiveWindowWorkspaceTiled(metaWindow) && this.isActiveWindowMonitorTiled(metaWindow);
    arriving.forEach((node) => {
      destNode.appendChild(node);
      if (!joining) return;
      const tiles = destTiles && this.tree.getTiledChildren([node]).length > 0;
      if (node.isWindow() && !tiles) {
        node.percent = 0.0;
        node.sharePending = true;
      } else if (tiles) {
        this.tree.insertChildPercent(destNode, node);
      }
    });
    // Only rebalance the source if it keeps windows. A fully-migrating source is
    // emptying, and rescaling it would corrupt the proportions the departing
    // windows carry to the destination.
    if (!sourceFullyMigrates) {
      this.tree.redistributeSiblingPercent(sourceParent);
    }
  }

  /**
   * forge-6pe: GNOME's WindowManager.insertWorkspace moves many windows in one
   * synchronous burst (change_workspace_by_index per window), and Mutter emits
   * each window's workspace-changed synchronously mid-loop. Re-homing eagerly on
   * each event therefore sees a half-migrated tree and flattens nested layouts.
   * Coalesce the burst into a single idle pass that runs once the batch settles,
   * so whole sub-trees can be moved intact.
   */
  _queueWindowHomeReconcile() {
    if (this._windowHomeReconcileSrcId) return;
    this._windowHomeReconcileSrcId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      this._windowHomeReconcileSrcId = 0;
      this._reconcileWindowHomes();
      this.trackCurrentMonWs();
      this.renderTree("workspace-changed-reconcile");
      return false;
    });
  }

  /**
   * forge-6pe: Move every tracked window whose live (monitor, workspace) no longer
   * matches its tree position to the correct monitor node, preserving intact
   * sub-trees. Runs after a workspace-change burst has settled so the
   * "is the whole container migrating?" test reflects the final state.
   */
  _reconcileWindowHomes() {
    // Inserting a workspace shifts every later one up by one. Move windows from
    // the highest workspace first (lowest first for a downward shift), so each
    // workspace lands in a node its own windows have already left and keeps its
    // layout (forge-h7pc).
    const shift = (wNode) => {
      const ws = Utils.isWindowAlive(wNode.nodeValue) ? wNode.nodeValue.get_workspace() : null;
      const from = Utils.workspaceIndex(this.tree.findParent(wNode, NODE_TYPES.MONITOR)?.nodeValue);
      return { from, up: ws ? ws.index() > from : false };
    };
    const windowNodes = this.tree
      .getNodeByType(NODE_TYPES.WINDOW)
      .map((wNode) => ({ wNode, ...shift(wNode) }))
      .sort((a, b) => (a.up === b.up ? (a.up ? b.from - a.from : a.from - b.from) : a.up ? -1 : 1))
      .map(({ wNode }) => wNode);
    for (const wNode of windowNodes) {
      this._rehomeWindowToLiveLocation(wNode);
    }
  }

  /**
   * forge-6pe / forge-ojew: Re-home a single window node to the monitor node that
   * matches its Meta.Window's live (monitor, workspace), preserving an intact
   * sub-tree. No-op when the window is invalid, has no workspace, the destination
   * node doesn't exist, or it already lives there. Shared by the settled idle
   * reconcile and the synchronous workspace-removed rehome.
   *
   * @param {Node} wNode - The tracked window node to re-home.
   * @param {(index: number) => number} [treeWsIndex] - Maps the live workspace
   *   index to the tree's workspace key index.
   */
  _rehomeWindowToLiveLocation(wNode, treeWsIndex = (index) => index) {
    const metaWindow = wNode.nodeValue;
    // forge-c2yp: a finalized wrapper (missed-actor-destroy race) throws on the
    // first property read; _validWindow's get_wm_class() would abort the whole
    // workspace-removed handler. Skip dead nodes — the render prune collects them.
    if (!Utils.isWindowAlive(metaWindow)) return;
    if (!this._validWindow(metaWindow)) return;
    const ws = metaWindow.get_workspace();
    if (!ws) return;
    const destNode = this.tree.findNode(
      Utils.createMonitorWorkspaceId(metaWindow.get_monitor(), treeWsIndex(ws.index()))
    );
    if (!destNode || destNode.contains(wNode)) return;
    this._rehomeWindowPreservingContainer(wNode, metaWindow, destNode);
  }

  /**
   * Move sticky windows under mo{m}ws{active}. Under workspaces-only-on-primary
   * every window on a non-primary monitor is sticky: get_workspace() follows the
   * active workspace, but no workspace-changed fires on a switch. A monitor whose
   * whole layout moves into an empty node keeps its split. Other windows are left
   * to the coalesced idle reconcile (forge-6pe). User-pinned windows are sticky
   * too and move along; they normally float.
   *
   * Does nothing while the tree's workspace count differs from Mutter's, as when
   * a workspace removal or append emits active-workspace-changed first;
   * workspace-added runs it again.
   */
  _rehomeStickyWindows() {
    const wsm = global.workspace_manager;
    if (this.tree.getNodeByType(NODE_TYPES.WORKSPACE).length !== wsm.get_n_workspaces()) return;
    for (const wNode of this.tree.getNodeByType(NODE_TYPES.WINDOW)) {
      const metaWindow = wNode.nodeValue;
      if (!Utils.isWindowAlive(metaWindow) || !metaWindow.is_on_all_workspaces()) continue;
      this._rehomeWindowToLiveLocation(wNode);
    }
  }

  /**
   * forge-ojew: Before a workspace subtree is spliced out (workspace-removed),
   * synchronously re-home its still-tracked window descendants to the surviving
   * workspace their Meta.Window now reports. Mutter emits each window's
   * 'workspace-changed' (queued for idle reconcile) BEFORE the synchronous
   * 'workspace-removed', so removeChild would otherwise detach those WINDOW nodes
   * and strand them — the idle reconcile, running later, can no longer find them.
   * Rehoming here keeps them tiled; the subsequent removeWorkspace then splices a
   * window-free subtree. Windows without a valid surviving destination are left for
   * the existing idle reconcile / workareas fallback.
   *
   * Mutter renumbers the later workspaces before it emits 'workspace-removed', but
   * the tree keys are renumbered after this runs, so a live index at or past
   * wsIndex maps to the key one higher (forge-zky9).
   *
   * @param {number} wsIndex - Index of the workspace about to be removed.
   */
  _rehomeWorkspaceWindowsBeforeRemoval(wsIndex) {
    const wsNode = this.tree.findNode(`ws${wsIndex}`);
    if (!wsNode) return;
    // Snapshot: rehoming mutates the tree (moves nodes out of this subtree).
    const windowNodes = [...wsNode.getNodeByType(NODE_TYPES.WINDOW)];
    for (const wNode of windowNodes) {
      // forge-c2yp: never let one node abort the caller — removeWorkspace and the
      // index renumber MUST still run, or the ws-index scaffold desyncs for good.
      try {
        this._rehomeWindowToLiveLocation(wNode, (index) => (index >= wsIndex ? index + 1 : index));
      } catch (e) {
        Logger.warn(`_rehomeWorkspaceWindowsBeforeRemoval: skipping node: ${e}`);
      }
    }
  }

  /**
   * forge-6pe: True when every window beneath `node` now lives on the same
   * monitor + workspace as `metaWindow` — i.e. the whole sub-tree is migrating
   * together (as happens when GNOME shifts an entire workspace). Used to move an
   * intact container instead of flattening windows one by one.
   *
   * @param {Node} node - A container (CON or MONITOR) node to test.
   * @param {Meta.Window} metaWindow - The migrating window defining the destination.
   * @returns {boolean}
   */
  _containerFullyMigrates(node, metaWindow) {
    if (!node) return false;
    // The _queueWindowHomeReconcile idle that reaches here has no try/catch; a
    // window closing during a multi-workspace shift can finalize the wrapper, so
    // probe liveness before get_workspace() (forge-7bry — consistent with the
    // per-node guard in the .every() below).
    if (!Utils.isWindowAlive(metaWindow)) return false;
    const destWs = metaWindow.get_workspace();
    if (!destWs) return false;
    const destWsIndex = destWs.index();
    const destMon = metaWindow.get_monitor();
    const windowNodes = node.getNodeByType(NODE_TYPES.WINDOW);
    if (!windowNodes || windowNodes.length === 0) return false;
    return windowNodes.every((wn) => {
      const mw = wn.nodeValue;
      // forge-c2yp: a finalized sibling throws when get_workspace() is CALLED, so
      // the method-exists truthiness check isn't enough — probe real liveness.
      const ws = Utils.isWindowAlive(mw) ? mw.get_workspace() : null;
      return ws && ws.index() === destWsIndex && mw.get_monitor() === destMon;
    });
  }

  /**
   * Handle any updates to the current focused window's position.
   * Useful for updating the active window border, etc.
   */
  updateMetaPositionSize(_metaWindow, from) {
    if (!this.ext.settings) return;
    let focusMetaWindow = this.focusMetaWindow;
    let focusNodeWindow = focusMetaWindow ? this.findNodeWindow(focusMetaWindow) : null;
    if (!focusNodeWindow) {
      if (this._isOffItsTile(this.findNodeWindow(_metaWindow))) this.renderTree(from);
      return;
    }

    let tilingModeEnabled = this.ext.settings.get_boolean("tiling-mode-enabled");

    if (focusNodeWindow.grabMode && tilingModeEnabled) {
      // forge-v4wh: a maximize/fullscreen that lands inside the 120ms keyboard-resize
      // debounce arrives as a size-changed with grabMode still RESIZING. Feeding that
      // maximized frame to _handleResizing consumes ~half the monitor as a resize
      // delta and permanently skews the split percents. Reject the maximize the same
      // way the non-grab branch does, ending the synthesized grab so no further
      // size-changed is consumed as a resize; and never route a maximized/fullscreen
      // frame into _handleResizing (the lone-window case, left for maximize-on-single).
      // A full maximize kept next to tiled neighbours (_keepsMaximizedTile) ends
      // the grab the same way, without the unmaximize. Only a TILE-mode window
      // gets here, so a frozen MOVING grab (GRAB_TILE) never does.
      const rejectMaximize = this._shouldRejectExternalMaximize(focusNodeWindow, focusMetaWindow);
      const keptBesideNeighbours =
        this._keepsMaximizedTile(focusNodeWindow) &&
        this._tiledWindowsOnMonitor(this.tree.findAncestorMonitor(focusNodeWindow)).length > 1;
      if (rejectMaximize || keptBesideNeighbours) {
        this._clearTimeoutId("_manualResizeEndId");
        this._manualResizeEndWindow = null;
        this._grabCleanup(focusNodeWindow);
        // No debounced end follows, so let go of the window as it would: move()
        // skips the dragged window, and the render below must place it
        this._draggedNodeWindow = null;
        this.grabOp = null;
        if (rejectMaximize) this._unmaximizeOnceDrawn(focusMetaWindow);
        this.renderTree(from);
      } else if (
        focusNodeWindow.grabMode === GRAB_TYPES.RESIZING &&
        Compat.getMaximizeFlags(focusMetaWindow) === 0 &&
        !(focusMetaWindow.is_fullscreen && focusMetaWindow.is_fullscreen()) &&
        // A keyboard resize already set the percents when the key was pressed
        this._manualResizeEndWindow !== focusMetaWindow
      ) {
        // Lay the neighbours out while the grab runs, so they follow the resized
        // edge instead of jumping when it ends; move() skips the grabbed window
        if (this._handleResizing(focusNodeWindow)) this.renderTree("resize-live");
      } else if (focusNodeWindow.grabMode === GRAB_TYPES.MOVING) {
        this._handleMoving(focusNodeWindow);
      }
    } else {
      // Bug #461 (forge-9yo): GNOME's native edge-snap/maximize on a tiled window
      // leaves it desynced from its tree slot. Re-assert tiling on the *changed*
      // window (not necessarily the focused one) before the regular render gate.
      let changedNode = this.findNodeWindow(_metaWindow);
      if (this._shouldRejectExternalMaximize(changedNode, _metaWindow)) {
        this._unmaximizeOnceDrawn(_metaWindow);
        this.renderTree(from);
      } else if (Compat.isNotMaximized(focusMetaWindow) || this._isOffItsTile(changedNode)) {
        this.renderTree(from);
      }
    }
    this.updateBorderLayout();
    this.updateDecorationLayout();
  }

  /**
   * A tiled window whose frame is not the one move() last requested. GNOME 45-48
   * drop a Wayland request that matches the current frame, so when the app then
   * commits an older request the window is left off its tile; the next render's
   * move() sees the difference and requests the tile again.
   */
  _isOffItsTile(node) {
    if (!node || node.mode !== WINDOW_MODES.TILE) return false;
    const metaWindow = /** @type {ForgeMetaWindow} */ (node.nodeValue);
    const requested = Utils.windowState(metaWindow).requestedRect;
    if (!requested) return false;
    if (Compat.getMaximizeFlags(metaWindow) !== 0) return false;
    if (metaWindow.is_fullscreen && metaWindow.is_fullscreen()) return false;
    const frame = metaWindow.get_frame_rect();
    const hints = Compat.getMinFrameSize(metaWindow);
    return (
      frame.x !== requested.x ||
      frame.y !== requested.y ||
      frame.width !== Math.max(requested.width, hints?.min_width ?? 0) ||
      frame.height !== Math.max(requested.height, hints?.min_height ?? 0)
    );
  }

  /**
   * Bug #461: should Forge override a native maximize/edge-snap on this window?
   * True for a tiled, non-fullscreen window with any maximize axis set that
   * _keepsMaximizedTile does not keep: an edge-snap (one axis) next to other
   * tiled windows, a full maximize of a window Forge has not placed yet (it
   * opened maximized), or a full maximize whose window has lost focus to another
   * tiled window on its monitor. Uses getMaximizeFlags (any axis) so
   * single-axis edge-snaps are caught too.
   */
  _shouldRejectExternalMaximize(node, metaWindow) {
    if (!node || node.mode !== WINDOW_MODES.TILE) return false;
    if (!this.ext.settings) return false;
    if (!this.ext.settings.get_boolean("tiling-mode-enabled")) return false;
    if (metaWindow.is_fullscreen && metaWindow.is_fullscreen()) return false;
    if (Compat.getMaximizeFlags(metaWindow) === 0) return false;
    return !this._keepsMaximizedTile(node);
  }

  /**
   * A tiled window whose maximize Forge leaves alone. tree.apply must not
   * re-slice it, because move() doubles as the un-maximizer and would revert the
   * maximize on the next render.
   *
   * - forge-dyt2: the sole tiled window on its monitor, maximized on any axis
   *   (an external maximize, or window-maximize-on-single). Once that setting is
   *   off or a screen-edge margin is set (_maximizesOnSingle), a window it
   *   maximized (forgeMaximizedOnSingle, cleared by move()) is not kept, so the
   *   render unmaximizes and tiles it.
   * - A full maximize of a window with tiled neighbours that Forge has already
   *   placed (the title-bar button, a double-click, Alt+F10, the window menu, or
   *   the app itself). It keeps its slot and stays maximized until another tiled
   *   window on the same monitor gets focus; the focus render then re-slices it.
   *   A dialog of the window, or focus elsewhere, keeps it. A window that opens
   *   maximized (firstRender, cleared once move() places it) is tiled as usual.
   *
   * Shares _tiledWindowsOnMonitor with handleMaximizeOnSingle, so the lone case
   * cannot drift into an unmaximize<->maximize render loop. This predicate only
   * SKIPS an unmaximize, so it cannot itself introduce one.
   */
  _keepsMaximizedTile(node) {
    if (!node || node.mode !== WINDOW_MODES.TILE) return false;
    const metaWindow = node.nodeValue;
    if (!metaWindow) return false;
    if (metaWindow.is_fullscreen && metaWindow.is_fullscreen()) return false;
    if (Compat.getMaximizeFlags(metaWindow) === 0) return false;
    const monitor = this.tree.findAncestorMonitor(node);
    const tiled = this._tiledWindowsOnMonitor(monitor);
    if (tiled.length === 1) {
      return !metaWindow.forgeMaximizedOnSingle || this._maximizesOnSingle();
    }
    if (metaWindow.firstRender || !Compat.isMaximized(metaWindow)) return false;
    const focusMetaWindow = this.focusMetaWindow;
    return !tiled.some((t) => t !== node && t.nodeValue === focusMetaWindow);
  }

  updateDecorationLayout() {
    return this.decorationManager.updateDecorationLayout();
  }

  freezeRender() {
    this._freezeRender = true;
    this._refreezeAfterRender = false;
  }

  unfreezeRender() {
    this._freezeRender = false;
    this._refreezeAfterRender = false;
  }

  // Dispatch a GSettings "changed" signal. Extracted from the connect() closure so
  // the routing is unit-testable (the mock settings object emits no signals).
  _onSettingsChanged(settingName) {
    const settings = this.ext.settings;
    if (!settings) return;
    SETTING_EFFECTS[settingName]?.(this, settingName, settings);
  }

  /**
   * forge-4yl: shared handler for the minimize/unminimize signals. A tile that
   * minimizes gives up its share, as a window a rule floats does, and takes one
   * in processFloats when it unminimizes (forge-dm2a). Both re-render, through a
   * grab's freeze and re-freezing after. Minimize also hides borders.
   * @param {string} reason
   * @param {{hideBorders?: boolean, metaWindow?: Meta.Window | null}} [opts]
   */
  _onMinimizeChange(reason, { hideBorders = false, metaWindow = null } = {}) {
    if (hideBorders) this.hideWindowBorders();
    // forge-43zk: the window the signal is about, not whatever holds the display
    // focus — a background (un)minimize (dock, self-minimize, wmctrl) would
    // otherwise change the focused container's shares.
    let changedNodeWindow = this.tree.findNode(metaWindow || this.focusMetaWindow);
    // A float has no share to give up
    if (reason === "minimize" && changedNodeWindow?.isTile()) {
      this.tree.dropShare(changedNodeWindow);
    }
    this.renderTree(reason, true);
  }

  floatingWindow(node) {
    if (!node) return false;
    return node.nodeType === NODE_TYPES.WINDOW && node.mode === WINDOW_MODES.FLOAT;
  }

  /**
   * Moves the pointer along with the nodeWindow's meta
   *
   * This is useful for making sure that Forge calculates the attachNode
   * properly
   */
  movePointerWith(...args) {
    return this.focusManager.movePointerWith(...args);
  }

  warpPointerToNodeWindow(...args) {
    return this.focusManager.warpPointerToNodeWindow(...args);
  }

  getPointer() {
    return global.get_pointer();
  }

  minimizedWindow(node) {
    if (!node) return false;
    // forge-3cfd: truthiness ≠ liveness; a finalized wrapper throws on `.minimized`
    // in the _handleResizing pair-walk (pre-prune). isWindowAlive null-checks.
    return (
      node._type === NODE_TYPES.WINDOW && Utils.isWindowAlive(node._data) && node._data.minimized
    );
  }

  /**
   * Execute a drop operation, modifying the tree structure.
   *
   * @param {Object} focusNodeWindow - The window node being dragged
   * @param {Object} operation - The drop operation object from _buildDropOperation
   * @param {Object} nodeWinAtPointer - The target window node under the pointer
   * @param {Object} ctx - Context with parent info (isMonParent, isConParent, centerLayout)
   */
  _executeDropOperation(focusNodeWindow, operation, nodeWinAtPointer, ctx) {
    const { containerNode, referenceNode, isCenter, isHorizontal, isBefore } = operation;
    const { isMonParent, isConParent, centerLayout, parentNodeTarget, stackedOrTabbed } = ctx;

    const previousParent = focusNodeWindow.parentNode;
    this.tree.resetSiblingPercent(containerNode);
    this.tree.resetSiblingPercent(previousParent);

    // Bug #328 fix: Add try-catch around tab decoration removal
    if (focusNodeWindow.tab) {
      try {
        const decoParent = focusNodeWindow.tab.get_parent();
        if (decoParent) decoParent.remove_child(focusNodeWindow.tab);
      } catch (e) {
        Logger.warn(`Failed to remove tab decoration: ${e}`);
      }
    }

    if (operation.isSwap) {
      // The dragged window is the one that moves, so it goes first: swapPairs
      // focuses its first node (i3 keeps focus on the moved window).
      this.tree.swapPairs(focusNodeWindow, referenceNode);
      this.renderTree("drag-swap");
    } else if (operation.shouldCreateCon) {
      const numWin = parentNodeTarget.childNodes.filter(
        (c) => c.nodeType === NODE_TYPES.WINDOW
      ).length;
      const numChild = parentNodeTarget.childNodes.length;
      const sameNumChild = numWin === numChild;

      let childNode;
      // Reuse existing container if conditions are met
      if (
        !isCenter &&
        ((isConParent && numWin === 1 && sameNumChild) ||
          (isMonParent && numWin === 2 && sameNumChild))
      ) {
        childNode = parentNodeTarget;
      } else {
        childNode = new Node(NODE_TYPES.CON, new St.Bin());
        containerNode.insertBefore(childNode, referenceNode);
        childNode.appendChild(nodeWinAtPointer);
      }

      // Insert dragged window in correct position
      childNode.insertBefore(focusNodeWindow, isBefore ? nodeWinAtPointer : null);

      // Set layout based on edge direction
      if (isHorizontal) {
        childNode.layout = LAYOUT_TYPES.HSPLIT;
      } else if (!isCenter) {
        childNode.layout = LAYOUT_TYPES.VSPLIT;
      } else {
        childNode.layout = LAYOUT_TYPES[centerLayout];
      }
    } else if (operation.shouldDetachWindow) {
      const orientation = isHorizontal ? ORIENTATION_TYPES.HORIZONTAL : ORIENTATION_TYPES.VERTICAL;
      this.tree.split(focusNodeWindow, orientation);
      containerNode.insertBefore(focusNodeWindow.parentNode, referenceNode);
    } else {
      // Simple insert without creating container
      containerNode.insertBefore(focusNodeWindow, referenceNode);
      if (isHorizontal) {
        containerNode.layout = LAYOUT_TYPES.HSPLIT;
      } else if (!isCenter) {
        if (!stackedOrTabbed) containerNode.layout = LAYOUT_TYPES.VSPLIT;
      } else if (containerNode.isHSplit() || containerNode.isVSplit()) {
        containerNode.layout = LAYOUT_TYPES[centerLayout];
      }
    }

    // The percents were reset before the move, while previousParent and
    // containerNode still held every node that ends up under the new parent.
    this.tree.settleVacated(previousParent);

    // Reset these flags on focusNodeWindow, not childNode — the two can differ.
    focusNodeWindow.createCon = false;
    focusNodeWindow.detachWindow = false;
  }

  /**
   * Show the drop preview hint for a drag operation.
   *
   * @param {Object} focusNodeWindow - The window node being dragged
   * @param {Object} operation - The drop operation object with previewRect and previewClass
   */
  _showDropPreview(focusNodeWindow, operation) {
    const previewHint = focusNodeWindow.previewHint;
    const previewHintEnabled = this.ext.settings?.get_boolean("preview-hint-enabled");
    if (previewHint && previewHintEnabled) {
      if (!operation || !operation.previewRect) {
        previewHint.hide();
        return;
      }
      previewHint.set_style_class_name(operation.previewClass || "");
      previewHint.set_position(operation.previewRect.x, operation.previewRect.y);
      previewHint.set_size(operation.previewRect.width, operation.previewRect.height);
      previewHint.show();
    }
  }

  /**
   * Build a declarative drop operation object based on the zone and context.
   *
   * @param {string} zone - DROP_ZONES value
   * @param {Object} ctx - Context object containing:
   *   - nodeWinAtPointer: target window node
   *   - parentNodeTarget: parent container of target
   *   - horizontal: boolean, is parent horizontal layout
   *   - isMonParent: boolean, is parent a monitor node
   *   - stackedOrTabbed: boolean, is parent stacked or tabbed
   *   - centerLayout: string, center layout preference (SWAP/STACKED/TABBED)
   *   - previewRegions: regions for preview display
   *   - tree: tree reference for processGap
   * @returns {Object|null} Operation object or null if no valid operation
   */
  _buildDropOperation(zone, ctx) {
    const {
      nodeWinAtPointer,
      parentNodeTarget,
      horizontal,
      isMonParent,
      stackedOrTabbed,
      stacked,
      centerLayout,
      previewRegions,
      targetRect,
    } = ctx;

    // Precompute zone characteristics for use in operation
    const isCenter = zone === DROP_ZONES.CENTER;
    const isHorizontal = isHorizontalZone(zone);
    const isBefore = isBeforeZone(zone);

    // Handle CENTER zone
    if (isCenter) {
      const baseOp = { zone, isCenter, isHorizontal, isBefore };
      if (centerLayout === "SWAP") {
        return {
          ...baseOp,
          isSwap: true,
          referenceNode: nodeWinAtPointer,
          previewRect: targetRect,
          previewClass: this._getDragDropCenterPreviewStyle(),
        };
      }
      if (stackedOrTabbed) {
        return {
          ...baseOp,
          containerNode: parentNodeTarget,
          referenceNode: null,
          previewRect: targetRect,
          previewClass: stacked ? "window-tilepreview-stacked" : "window-tilepreview-tabbed",
        };
      }
      if (isMonParent) {
        return {
          ...baseOp,
          shouldCreateCon: true,
          containerNode: parentNodeTarget,
          referenceNode: nodeWinAtPointer,
          previewRect: targetRect,
          previewClass: this._getDragDropCenterPreviewStyle(),
        };
      }
      // CON parent
      return {
        ...baseOp,
        containerNode: parentNodeTarget,
        referenceNode: null,
        // A container the render has not laid out yet has no rect
        previewRect: parentNodeTarget.rect ? this.tree.processGap(parentNodeTarget) : targetRect,
        previewClass: this._getDragDropCenterPreviewStyle(),
      };
    }

    // Edge drops share common patterns
    const baseEdgeOp = {
      zone,
      isCenter,
      isHorizontal,
      isBefore,
      previewRect: previewRegions[zone.toLowerCase()],
      previewClass: "window-tilepreview-tiled",
    };

    // Stacked/tabbed containers: detach and split
    if (stackedOrTabbed) {
      let referenceNode, containerNode;
      if (!isMonParent) {
        referenceNode = isBefore ? parentNodeTarget : parentNodeTarget.nextSibling;
        containerNode = parentNodeTarget.parentNode;
      } else {
        containerNode = parentNodeTarget;
        referenceNode = isBefore ? parentNodeTarget.firstChild : null;
      }
      return { ...baseEdgeOp, shouldDetachWindow: true, containerNode, referenceNode };
    }

    // Normal container: create con when orientation doesn't match edge direction
    return {
      ...baseEdgeOp,
      shouldCreateCon: isHorizontal !== horizontal,
      containerNode: parentNodeTarget,
      referenceNode: isBefore ? nodeWinAtPointer : nodeWinAtPointer.nextSibling,
    };
  }

  /**
   * Handle previewing and applying where a drag-drop window is going to be tiled.
   * Refactored to use helper methods for clarity and DRY principles.
   */
  moveWindowToPointer(focusNodeWindow, preview = false) {
    // Early exits
    if (!focusNodeWindow || focusNodeWindow.mode !== WINDOW_MODES.GRAB_TILE) return;

    const settings = this.ext.settings;
    if (!settings) return;

    const nodeWinAtPointer = this.nodeWinAtPointer;
    if (!nodeWinAtPointer) return;

    // Bug #328 fix: Validate node structure before accessing.
    // forge-o09u: nodeWinAtPointer is cached by the last motion; a fast Wayland
    // close can finalize its wrapper before the drop, so probe liveness before
    // get_frame_rect() below (mirrors the preview path, forge-xom3).
    if (
      !nodeWinAtPointer.nodeValue ||
      !nodeWinAtPointer.parentNode ||
      !Utils.isWindowAlive(nodeWinAtPointer.nodeValue)
    ) {
      Logger.warn("moveWindowToPointer: invalid nodeWinAtPointer structure");
      return;
    }

    const parentNodeTarget = nodeWinAtPointer.parentNode;
    if (!parentNodeTarget.childNodes || !Array.isArray(parentNodeTarget.childNodes)) {
      Logger.warn("moveWindowToPointer: invalid parent structure");
      return;
    }

    // Calculate regions and detect zone
    const targetRect = nodeWinAtPointer.nodeValue.get_frame_rect();
    const hoverRegions = calculateDropRegions(targetRect, 0.3);
    const zone = detectDropZone(hoverRegions, this.getDragPointer(focusNodeWindow));
    if (zone === DROP_ZONES.NONE) return;

    // Build context for operation
    const ctx = {
      nodeWinAtPointer,
      parentNodeTarget,
      horizontal: parentNodeTarget.isHSplit() || parentNodeTarget.isTabbed(),
      isMonParent: parentNodeTarget.nodeType === NODE_TYPES.MONITOR,
      isConParent: parentNodeTarget.nodeType === NODE_TYPES.CON,
      stacked: parentNodeTarget.isStacked(),
      stackedOrTabbed: parentNodeTarget.isStacked() || parentNodeTarget.isTabbed(),
      centerLayout: (settings.get_string("dnd-center-layout") ?? "").toUpperCase(),
      previewRegions: calculateDropRegions(targetRect, 0.5),
      targetRect,
    };

    const operation = this._buildDropOperation(zone, ctx);
    if (!operation) return;

    // Execute or preview
    if (preview) {
      this._showDropPreview(focusNodeWindow, operation);
    } else {
      this._executeDropOperation(focusNodeWindow, operation, nodeWinAtPointer, ctx);
    }
  }

  canMovePointerInsideNodeWindow(nodeWindow) {
    if (nodeWindow && nodeWindow._data) {
      const metaWindow = nodeWindow.nodeValue;
      const metaRect = this._targetRect(nodeWindow);
      const pointerCoord = global.get_pointer();
      return (
        metaRect &&
        // xdg-copy creates a 1x1 pixel window to capture mouse events.
        metaRect.width > 8 &&
        metaRect.height > 8 &&
        !Utils.rectContainsPoint(metaRect, pointerCoord) &&
        !metaWindow.minimized &&
        !Main.overview.visible &&
        !this.pointerIsOverParentDecoration(nodeWindow, pointerCoord)
      );
    }
    return false;
  }

  pointerIsOverParentDecoration(nodeWindow, pointerCoord) {
    if (pointerCoord && nodeWindow && nodeWindow.parentNode) {
      let node = nodeWindow.parentNode;
      if (node.isStackedOrTabbed()) {
        return Utils.rectContainsPoint(node.rect, pointerCoord);
      }
    }
    return false;
  }

  getPointerPositionInside(nodeWindow) {
    if (nodeWindow && nodeWindow._data) {
      const metaRect = this._targetRect(nodeWindow);
      // on: last position of cursor inside window
      // on: titlebar: near to app toolbars, menubar, tabs, etc...
      let [wx, wy] = nodeWindow.pointer
        ? [nodeWindow.pointer.x, nodeWindow.pointer.y]
        : [metaRect.width / 2, 8];
      let px = wx >= metaRect.width ? metaRect.width - 8 : wx;
      let py = wy >= metaRect.height ? metaRect.height - 8 : wy;
      return {
        x: metaRect.x + px,
        y: metaRect.y + py,
      };
    }
    return null;
  }

  storePointerLastPosition(nodeWindow) {
    // forge-s02h: this.lastFocusedWindow can point at a disposed Meta.Window
    // (focused window closed / app exited across suspend) whose wrapper keeps
    // _data truthy; guard liveness so get_frame_rect() can't throw.
    if (nodeWindow && nodeWindow._data && Utils.isWindowAlive(nodeWindow.nodeValue)) {
      const metaWindow = nodeWindow.nodeValue;
      const metaRect = metaWindow.get_frame_rect();
      const pointerCoord = global.get_pointer();
      if (Utils.rectContainsPoint(metaRect, pointerCoord)) {
        let px = pointerCoord[0] - metaRect.x;
        let py = pointerCoord[1] - metaRect.y;
        if (px > 0 && py > 0) {
          nodeWindow.pointer = { x: px, y: py };
          Logger.debug(`stored pointer for [${metaWindow.get_title()}] at (${px},${py})`);
        }
      }
    }
  }

  /**
   * Bug #151: reference coordinate for drag-target resolution. On Wayland,
   * touch/stylus drags move the window while global.get_pointer() (mouse
   * only) stays parked. While the pointer has not moved since grab start,
   * derive the coordinate from the dragged window's frame, which Mutter
   * moves with the touch point. A real pointer drag is untouched.
   */
  getDragPointer(focusNodeWindow) {
    const pointerCoord = this.getPointer();
    const start = this._grabStartPointer;
    if (!start || pointerCoord[0] !== start[0] || pointerCoord[1] !== start[1]) {
      return pointerCoord;
    }
    const inside = this.getPointerPositionInside(focusNodeWindow);
    return inside ? [inside.x, inside.y, pointerCoord[2]] : pointerCoord;
  }

  findNodeWindowAtPointer(focusNodeWindow) {
    let pointerCoord = this.getDragPointer(focusNodeWindow);

    let nodeWinAtPointer = this._findNodeWindowAtPointer(focusNodeWindow.nodeValue, pointerCoord);
    return nodeWinAtPointer;
  }

  /**
   * Focus the window under the pointer and raise it.
   *
   * @returns {boolean} true if we should continue polling, false otherwise
   */
  _focusWindowUnderPointer() {
    return this.focusManager._focusWindowUnderPointer();
  }

  /**
   * Get the Meta.Window at the pointer coordinates
   *
   * @param {[number, number, ...unknown[]]} pointer x and y coordinates (extra
   *   trailing values from global.get_pointer(), e.g. the modifier mask, are ignored)
   * @returns null if no window is found, otherwise the Meta.Window
   */
  _getMetaWindowAtPointer(pointer) {
    const windows = global.get_window_actors();
    const [x, y] = pointer;

    const activeWorkspace = global.workspace_manager?.get_active_workspace();

    // Iterate through the windows in reverse order to get the top-most window
    for (let i = windows.length - 1; i >= 0; i--) {
      let window = windows[i];
      if (window.visible === false) continue; // e.g. hidden by a minimize animation
      let metaWindow = window.meta_window;
      if (!metaWindow) continue;

      // forge-h7fb: get_window_actors() is display-wide, and neither a minimized
      // window nor one on another workspace loses its frame rect or its stacking
      // slot. Such a window would match the pointer first and shadow the real
      // hover target — _focusWindowUnderPointer then focuses something invisible
      // and returns, killing focus-on-hover for that region. isWindowAlive first:
      // this runs in a 16ms timeout whose GSource is removed if we throw, and
      // these accessors throw on a finalized wrapper (forge-e5mh).
      if (!Utils.isWindowAlive(metaWindow)) continue;
      if (metaWindow.minimized) continue;
      if (activeWorkspace && !metaWindow.located_on_workspace(activeWorkspace)) continue;

      // Feature #396: Skip notification windows
      const windowType = metaWindow.get_window_type();
      if (windowType === Meta.WindowType.NOTIFICATION) continue;

      let { x: wx, y: wy, width, height } = metaWindow.get_frame_rect();

      // Check if the position is within the window bounds
      if (x >= wx && x <= wx + width && y >= wy && y <= wy + height) {
        // The pointer is over an open menu, tooltip or other popup: focusing
        // the window under it would close it (forge-ext/forge#454)
        if (metaWindow.is_override_redirect() || POPUP_WINDOW_TYPES.includes(windowType)) {
          // A click-through overlay, such as the full-screen one of Gromit-MPX, covers
          // the windows without taking the pointer: look at the window under it
          // (forge-ext/forge#595)
          if (!this._windowActorTakesPointer(window, x, y)) continue;
          return null;
        }
        return metaWindow;
      }
    }

    // No window found at the pointer
    return null;
  }

  /**
   * Whether the pointer at (x, y) goes to this window actor. Its frame rect containing
   * the point is not enough: a click-through window has no input region there, and the
   * stage pick honours input regions.
   *
   * @param {Meta.WindowActor} windowActor
   * @param {number} x
   * @param {number} y
   * @returns {boolean}
   */
  _windowActorTakesPointer(windowActor, x, y) {
    // The pick lands on the window's surface actor, a descendant of the window actor
    const stage = /** @type {Clutter.Stage} */ (global.stage);
    /** @type {Clutter.Actor | null} */
    let actor = stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
    while (actor && actor !== windowActor) actor = actor.get_parent();
    return actor === windowActor;
  }

  /**
   * Finds the NodeWindow under the Meta.Window and the
   * current pointer coordinates;
   */
  _findNodeWindowAtPointer(metaWindow, pointer) {
    if (!metaWindow) return undefined;

    let sortedWindows = this.sortedWindows;

    if (!sortedWindows) {
      Logger.warn("No sorted windows");
      return;
    }

    for (let i = 0, n = sortedWindows.length; i < n; i++) {
      const w = sortedWindows[i];
      // forge-xom3: sortedWindows is snapshotted at grab start and not pruned
      // when a window closes mid-drag; skip dead wrappers so get_frame_rect()
      // can't throw and a disposed window can't mask a live drop target beneath.
      if (!Utils.isWindowAlive(w)) continue;
      const metaRect = w.get_frame_rect();
      const atPointer = Utils.rectContainsPoint(metaRect, pointer);
      if (atPointer) return this.tree.getNodeByValue(w);
    }

    return null;
  }

  _handleGrabOpBegin(_display, _metaWindow, grabOp) {
    // Not a grab: Mutter never begins one with this op (meta_window_drag_begin
    // asserts it), but Dash to Panel emits the signal with a null window and op
    // when an app icon is clicked, and no grab-op-end follows. Taken for a grab, it
    // left the focused window held, and move() skipped it in every later render.
    if (grabOp === Meta.GrabOp.NONE) return;

    // forge-zr6f: if the pending debounced end belongs to a DIFFERENT window than
    // the one this grab is for, flush that window's grab before dropping the timer.
    // forge-h6z9 fixed keyboard-resize -> keyboard-resize (via the same guarded
    // block in resize()) and end-fires-into-new-grab, but not the cross product:
    // keyboard-resize A, then a real pointer grab on B inside the 120ms window.
    // The unconditional clear below then stranded A with grabMode=RESIZING forever,
    // and since forge-r2k9 move() skips any node with grabMode, A was silently
    // excluded from every tree.apply() until it was grabbed again.
    //
    // MUST stay conditional: resize() calls this on every key auto-repeat, and an
    // unconditional _grabCleanup would null initRect/pairInitRects mid-hold and
    // re-anchor to the already-grown frame (the forge-12f/forge-5v6 breakage that
    // bug-532-held-resize pins). Same-window repeats take the false branch.
    // MUST stay above the tabbed-ancestor snapshot below, so cleaning A cannot
    // null a container initRect that this grab is about to take.
    if (
      this._manualResizeEndId &&
      this._manualResizeEndWindow &&
      this._manualResizeEndWindow !== this.focusMetaWindow
    ) {
      const priorNode = this.findNodeWindow(this._manualResizeEndWindow);
      if (priorNode) {
        this.unfreezeRender();
        this._grabCleanup(priorNode);
      }
    }
    // forge-h6z9: cancel any pending debounced keyboard-resize end so a delayed
    // _handleGrabOpEnd can't fire into this grab (e.g. a real pointer grab that
    // begins <120ms after a keyboard resize, which would unfreeze/cleanup and
    // kill the live drag). The keyboard key-repeat path calls this from resize()
    // and immediately re-arms the timer afterward, so accumulation is preserved.
    this._clearTimeoutId("_manualResizeEndId");
    this._manualResizeEndWindow = null;

    this.grabOp = grabOp;
    this.trackCurrentMonWs();
    // Bug #151: snapshot the pointer so getDragPointer() can tell a real
    // pointer drag (pointer moves) from a touch/stylus drag (pointer parked).
    this._grabStartPointer = this.getPointer();
    let focusMetaWindow = this.focusMetaWindow;

    if (focusMetaWindow) {
      let focusNodeWindow = this.findNodeWindow(focusMetaWindow);
      if (!focusNodeWindow) return;

      const frameRect = focusMetaWindow.get_frame_rect();
      const gaps = this.calculateGaps(focusNodeWindow);
      // _handleGrabOpEnd drops only a window that left this frame: Escape puts it back.
      this._grabStartFrame = {
        x: frameRect.x,
        y: frameRect.y,
        width: frameRect.width,
        height: frameRect.height,
      };

      focusNodeWindow.grabMode = Utils.grabMode(grabOp);
      // forge-spjt: processFloats stops recentring a dialog the user has placed.
      focusNodeWindow.userPlaced = true;
      // Only the keyboard press that lays the window out sets this again (resize());
      // a pointer grab within the debounce must not inherit it.
      focusNodeWindow.grabLaidOut = false;
      if (
        focusNodeWindow.grabMode === GRAB_TYPES.MOVING &&
        focusNodeWindow.mode === WINDOW_MODES.TILE
      ) {
        this.freezeRender();
        focusNodeWindow.mode = WINDOW_MODES.GRAB_TILE;
      }

      focusNodeWindow.initGrabOp = grabOp;
      // Only set initRect if not already tracking a resize (preserves original during key repeat)
      if (!focusNodeWindow.initRect) {
        focusNodeWindow.initRect = Utils.removeGapOnRect(frameRect, gaps);
      }

      // Bug #497 (forge-pak): snapshot the enclosing tabbed/stacked container's
      // start slice so a tab resize maps onto the container consistently while
      // the tree re-renders mid-drag.
      // forge-ue92: record the exact ancestors we snapshot so _grabCleanup can
      // clear THESE nodes. _handleGrabOpEnd reparents the dragged node
      // (moveWindowToPointer) BEFORE cleanup, so re-walking parentNode at cleanup
      // time would clear the post-reparent chain and strand initRect on the
      // original container — skewing its next tab resize.
      const grabbedTabbedAncestors = [];
      let tabbedAncestor = focusNodeWindow.parentNode;
      while (tabbedAncestor && tabbedAncestor.isStackedOrTabbed()) {
        if (!tabbedAncestor.initRect) tabbedAncestor.initRect = { ...tabbedAncestor.rect };
        grabbedTabbedAncestors.push(tabbedAncestor);
        tabbedAncestor = tabbedAncestor.parentNode;
      }
      focusNodeWindow.grabbedTabbedAncestors = grabbedTabbedAncestors;

      // Bug #433 fix: Track the window being dragged for preview hint cleanup
      this._draggedNodeWindow = focusNodeWindow;
    }
  }

  _handleGrabOpEnd(_display, _metaWindow, grabOp) {
    this.unfreezeRender();
    let focusMetaWindow = this.focusMetaWindow;
    if (!focusMetaWindow) {
      // Focus lost mid-drag (window closed, monitor crossing): still release the
      // dragged window's preview hint so the overlay isn't orphaned on screen.
      if (this._draggedNodeWindow) {
        this._grabCleanup(this._draggedNodeWindow);
        this._draggedNodeWindow = null;
      }
      // forge-62ja: also clear the per-grab state the normal exit path clears
      // (below), so a stale grabOp from this finished drag can't defeat the
      // forge-leqs WINDOW_BASE guard in updateMetaWorkspaceMonitor on a later
      // cross-monitor/workspace re-home before the next grab re-sets it.
      this.nodeWinAtPointer = null;
      this.grabOp = null;
      this._grabStartFrame = null;
      return;
    }
    let focusNodeWindow = this.findNodeWindow(focusMetaWindow);

    try {
      // WINDOW_BASE is when grabbing the window decoration
      // COMPOSITOR is when something like Overview requesting a grab, especially when Super is pressed.
      if (
        focusNodeWindow &&
        (grabOp === Meta.GrabOp.WINDOW_BASE ||
          grabOp === /** @type {GrabOpCompat} */ (Meta.GrabOp).COMPOSITOR ||
          grabOp === Meta.GrabOp.MOVING_UNCONSTRAINED) &&
        this._grabMoved(focusMetaWindow) &&
        this.allowDragDropTile()
      ) {
        this.moveWindowToPointer(focusNodeWindow);
      }
    } finally {
      // Also when the drop throws: a window left in GRAB_TILE is out of the
      // layout and keeps its preview on screen until it is dragged again.
      // Bug #433 fix: Clean up preview hint from the originally dragged window
      // This handles cases where focus changed during drag (e.g., crossing monitors)
      if (this._draggedNodeWindow && this._draggedNodeWindow !== focusNodeWindow) {
        this._grabCleanup(this._draggedNodeWindow);
      }
      this._draggedNodeWindow = null;

      this._grabCleanup(focusNodeWindow);
      this.nodeWinAtPointer = null;
      // forge-leqs: grabOp is the live grab; clear it once the grab ends so later
      // reads (e.g. the WINDOW_BASE guard in updateMetaWorkspaceMonitor) don't see
      // a stale op from a finished drag. A new grab re-sets it in _handleGrabOpBegin
      // before any size-changed handler runs.
      this.grabOp = null;
      this._grabStartFrame = null;
      if (Compat.isNotMaximized(focusMetaWindow)) {
        this.renderTree("grab-op-end");
      }
    }

    this.updateGroupFocus(focusNodeWindow);
  }

  /**
   * Whether the grabbed window's frame left where it was at grab-op-begin.
   * Escape ends Mutter's grab with the same grab-op-end as a release, after
   * putting the frame back at its begin rect (meta-window-drag.c), so a drag
   * that ends there was cancelled and drops nothing, as i3 reverts a tiling
   * drag a key ends. With no begin snapshot the window counts as moved.
   */
  _grabMoved(metaWindow) {
    const start = this._grabStartFrame;
    if (!start) return true;
    const frame = metaWindow.get_frame_rect();
    return (
      frame.x !== start.x ||
      frame.y !== start.y ||
      frame.width !== start.width ||
      frame.height !== start.height
    );
  }

  _grabCleanup(focusNodeWindow) {
    if (!focusNodeWindow) return;
    focusNodeWindow.initRect = null;
    focusNodeWindow.grabMode = null;
    focusNodeWindow.initGrabOp = null;
    focusNodeWindow.pairInitRects = null;
    focusNodeWindow.grabLaidOut = false;

    // Bug #497 (forge-pak): release any tabbed/stacked container snapshots too.
    // forge-ue92: clear the ancestors snapshotted at grab-begin, NOT the current
    // parentNode chain — the node may have been reparented (tab dragged out) or
    // left the tree before this runs, which would otherwise strand initRect on the
    // original container and skew/bake its next resize.
    if (focusNodeWindow.grabbedTabbedAncestors) {
      for (const ancestor of focusNodeWindow.grabbedTabbedAncestors) {
        ancestor.initRect = null;
      }
      focusNodeWindow.grabbedTabbedAncestors = null;
    }

    // Bug #175 fix: Ensure preview hint is always cleaned up (add try-catch)
    if (focusNodeWindow.previewHint) {
      try {
        focusNodeWindow.previewHint.hide();
        if (global.window_group && global.window_group.contains(focusNodeWindow.previewHint)) {
          global.window_group.remove_child(focusNodeWindow.previewHint);
        }
        focusNodeWindow.previewHint.destroy();
      } catch (e) {
        Logger.warn(`Failed to cleanup preview hint: ${e}`);
      } finally {
        focusNodeWindow.previewHint = null;
      }
    }

    if (focusNodeWindow.mode === WINDOW_MODES.GRAB_TILE) {
      focusNodeWindow.mode = WINDOW_MODES.TILE;
    }
  }

  allowDragDropTile() {
    const kbd = this.kbd;
    if (!kbd) return false;
    return kbd.allowDragDropTile();
  }

  /**
   * forge-pak (#497): resize a tabbed/stacked container against its split
   * sibling. The grabbed tab's frame delta drives the change, applied to the
   * container's start slice (snapshotted at grab begin, with a fallback to the
   * current slice) so it persists on re-render instead of mutating an
   * overlapping tab's percent. Returns the parent whose children changed, or null.
   */
  _resizeContainerAgainstSibling(container, grabbedWindow, currentRect, orientation, direction) {
    const parent = container.parentNode;
    if (!parent) return null;
    const pair = this.tree.nextVisible(container, direction);
    if (!pair || pair.parentNode !== parent) return null;
    if (this.tree.getTiledChildren(parent.childNodes).length <= 1) return null;

    // forge-yz41: anchor BOTH the container's start slice and the pair on their
    // grab-begin rects, snapshotted on the grabbed window like the same-parent
    // branch (forge-12f). Reading live rects here re-debits the cumulative
    // changePx across X11's multiple size-changed events per move and drifts the
    // shared edge past the pointer.
    const startRect = container.initRect || this._pairInitRect(grabbedWindow, container);
    const pairRect = this._pairInitRect(grabbedWindow, pair);
    const parentRect = parent.rect;
    const startWin = grabbedWindow.initRect;
    if (!startRect || !pairRect || !parentRect || !startWin) return null;

    if (orientation !== ORIENTATION_TYPES.HORIZONTAL && orientation !== ORIENTATION_TYPES.VERTICAL)
      return null;
    const sizeKey = orientation === ORIENTATION_TYPES.HORIZONTAL ? "width" : "height";
    const changePx = currentRect[sizeKey] - startWin[sizeKey];
    const size = this._clampPairSize(
      container,
      pair,
      startRect[sizeKey],
      pairRect[sizeKey],
      startRect[sizeKey] + changePx,
      orientation
    );
    container.percent = size / parentRect[sizeKey];
    pair.percent = (startRect[sizeKey] + pairRect[sizeKey] - size) / parentRect[sizeKey];
    this._normalizeSiblingPercents(parent);
    return parent;
  }

  /**
   * forge-12f (gh-305): start-of-grab anchor for the resize pair. On X11
   * (observed on Mutter 48) one move_resize_frame emits SEVERAL size-changed
   * events, so _handleResizing runs multiple times per step with a CUMULATIVE
   * changePx. The focused window is anchored on its frozen initRect; the pair
   * must be anchored the same way, or every extra pass re-debits its live,
   * already-debited node rect and the slack drifts into the other siblings on
   * normalize (the opposite boundary moves). Snapshots live on the focus node
   * and are released with the grab in _grabCleanup.
   */
  _pairInitRect(focusNodeWindow, resizePairForWindow) {
    if (!focusNodeWindow.pairInitRects) focusNodeWindow.pairInitRects = new Map();
    let init = focusNodeWindow.pairInitRects.get(resizePairForWindow);
    if (!init) {
      init = { ...resizePairForWindow.rect };
      focusNodeWindow.pairInitRects.set(resizePairForWindow, init);
    }
    return init;
  }

  /**
   * Turn the resized window's size into percents of it and its resize pair.
   * `requestedRect` (without gaps) is the size a keyboard resize asks for; a
   * pointer resize reads the window's frame. Returns whether any percent changed.
   */
  _handleResizing(focusNodeWindow, requestedRect = null) {
    let changed = false;
    if (!focusNodeWindow || focusNodeWindow.isFloat()) return changed;
    let grabOps = Utils.decomposeGrabOp(this.grabOp);
    for (let grabOp of grabOps) {
      let initGrabOp = focusNodeWindow.initGrabOp;
      let direction = Utils.directionFromGrab(grabOp);
      let orientation = Utils.orientationFromGrab(grabOp);
      let parentNodeForFocus = focusNodeWindow.parentNode;
      // normalize the rect without gaps
      let gaps = this.calculateGaps(focusNodeWindow);
      let currentRect =
        requestedRect ?? Utils.removeGapOnRect(this.focusMetaWindow.get_frame_rect(), gaps);
      let firstRect;
      let secondRect;
      let parentRect;
      let resizePairForWindow;

      if (initGrabOp === /** @type {GrabOpCompat} */ (Meta.GrabOp).RESIZING_UNKNOWN) {
        // the direction is null so do not process yet below.
        return changed;
      }

      // Bug #497 (forge-pak): a window inside a tabbed/stacked container shares
      // the container's rect, so a sibling tab is never a meaningful resize pair
      // (its percent is ignored on render). Resize the enclosing container
      // against ITS split sibling instead; the grabbed tab's frame delta equals
      // the container's.
      let tabbedContainer = focusNodeWindow;
      while (tabbedContainer.parentNode && tabbedContainer.parentNode.isStackedOrTabbed()) {
        tabbedContainer = tabbedContainer.parentNode;
      }
      if (tabbedContainer !== focusNodeWindow) {
        const changedParent = this._resizeContainerAgainstSibling(
          tabbedContainer,
          focusNodeWindow,
          currentRect,
          orientation,
          direction
        );
        if (changedParent) {
          changed = true;
          continue;
        }
        // forge-zqcm: the neighbour across the edge is not the group's split
        // sibling; the general path below finds it past the group and resizes
        // the containers holding it.
      }

      // The nearest tiled sibling in a split in that direction, of the window or
      // of the container holding it (Tree.nextVisible can return a tab of a
      // tabbed group, or a node in no split along the edge)
      resizePairForWindow = this._resizePairFor(focusNodeWindow, direction);

      let sameParent = resizePairForWindow
        ? resizePairForWindow.parentNode === focusNodeWindow.parentNode
        : false;

      // forge-0dhz: the horizontal and vertical resize math is identical except
      // for which rect dimension is read/divided by, so key it on sizeKey instead
      // of duplicating ~70 lines per axis. An unknown orientation still falls
      // through to _repositionDuringResize untouched (no final else).
      if (
        orientation === ORIENTATION_TYPES.HORIZONTAL ||
        orientation === ORIENTATION_TYPES.VERTICAL
      ) {
        const sizeKey = orientation === ORIENTATION_TYPES.HORIZONTAL ? "width" : "height";
        if (sameParent) {
          // use the window or con pairs
          if (this.tree.getTiledChildren(parentNodeForFocus.childNodes).length <= 1) {
            return changed;
          }

          firstRect = focusNodeWindow.initRect;
          if (resizePairForWindow) {
            // Find a valid (non-floating, non-minimized) resize pair
            let candidatePair = resizePairForWindow;
            while (
              candidatePair &&
              (this.floatingWindow(candidatePair) || this.minimizedWindow(candidatePair))
            ) {
              candidatePair = this.tree.nextVisible(candidatePair, direction);
            }
            if (
              candidatePair &&
              !this.floatingWindow(candidatePair) &&
              !this.minimizedWindow(candidatePair)
            ) {
              resizePairForWindow = candidatePair;
              secondRect = this._pairInitRect(focusNodeWindow, resizePairForWindow);
            }
          }

          if (!firstRect || !secondRect) {
            return changed;
          }

          parentRect = parentNodeForFocus.rect;
          if (!parentRect) return changed; // not laid out yet
          const firstSize = this._clampPairSize(
            focusNodeWindow,
            resizePairForWindow,
            firstRect[sizeKey],
            secondRect[sizeKey],
            currentRect[sizeKey],
            orientation
          );
          const pairSize = firstRect[sizeKey] + secondRect[sizeKey];
          focusNodeWindow.percent = firstSize / parentRect[sizeKey];
          resizePairForWindow.percent = (pairSize - firstSize) / parentRect[sizeKey];
          // Bug #305 fix: Normalize to prevent drift
          this._normalizeSiblingPercents(parentNodeForFocus);
          changed = true;
        } else {
          // use the parent pairs (con to another con or window)
          if (resizePairForWindow && resizePairForWindow.parentNode) {
            if (this.tree.getTiledChildren(resizePairForWindow.parentNode.childNodes).length <= 1) {
              return changed;
            }
            let firstWindowRect = focusNodeWindow.initRect;
            // The other side of the resized edge: the child of the pair's
            // container that holds the resized window
            parentNodeForFocus = resizePairForWindow.parentNode.childNodes.find(
              (c) => c === focusNodeWindow || c.contains(focusNodeWindow)
            );
            // index = resizePairForWindow.index ± 1 can land at -1 or past the end
            // at a parent boundary; childNodes[index] is then undefined and the
            // .rect read below throws inside the live size-changed handler
            // (forge-34c6). forge-b602: the .parentNode.rect read (and the
            // _normalizeSiblingPercents(parentNodeForFocus.parentNode) call) below
            // dereference parentNode too, so guard both before dereferencing.
            if (!parentNodeForFocus || !parentNodeForFocus.parentNode) return changed;
            // forge-yz41: anchor both sides on their grab-begin rects (snapshotted
            // on the focus node like the same-parent branch, forge-12f). Live rects
            // re-debit the cumulative changePx across X11's multiple size-changed
            // events per move and drift the boundary.
            firstRect = this._pairInitRect(focusNodeWindow, parentNodeForFocus);
            secondRect = this._pairInitRect(focusNodeWindow, resizePairForWindow);
            if (!firstRect || !secondRect) {
              return changed;
            }

            parentRect = parentNodeForFocus.parentNode.rect;
            if (!parentRect) return changed; // not laid out yet
            let changePx = currentRect[sizeKey] - firstWindowRect[sizeKey];
            const firstSize = this._clampPairSize(
              parentNodeForFocus,
              resizePairForWindow,
              firstRect[sizeKey],
              secondRect[sizeKey],
              firstRect[sizeKey] + changePx,
              orientation,
              this._pathMinSize(focusNodeWindow, parentNodeForFocus, sizeKey, orientation)
            );
            const pairSize = firstRect[sizeKey] + secondRect[sizeKey];
            parentNodeForFocus.percent = firstSize / parentRect[sizeKey];
            resizePairForWindow.percent = (pairSize - firstSize) / parentRect[sizeKey];
            // Bug #305 fix: Normalize to prevent drift
            this._normalizeSiblingPercents(parentNodeForFocus.parentNode);
            this._resizeSharesAlongPath(focusNodeWindow, parentNodeForFocus, firstSize, sizeKey);
            changed = true;
          }
        }
      }
    }
    // Reposition focused window to prevent "traveling" during resize (a keyboard
    // resize places the window itself)
    if (!requestedRect) this._repositionDuringResize(focusNodeWindow);
    return changed;
  }

  /**
   * New size (px) of `first` after a resize that asks for `requested`: the pair
   * keeps its combined size and neither node goes below its minimum size
   * (forge-ext/forge#546). Without this, a resize keeps moving percents after the
   * neighbour stopped shrinking, pushing it off-screen or under the resized window.
   * When both minimums can't fit, only a change that leaves neither node further
   * below its minimum than it already is goes through.
   */
  _clampPairSize(first, second, firstSize, secondSize, requested, orientation, minFirst = 0) {
    const total = firstSize + secondSize;
    minFirst = Math.max(minFirst, this.tree._minSizeInOrientation(first, orientation));
    const minSecond = this.tree._minSizeInOrientation(second, orientation);
    if (minFirst + minSecond > total) {
      return Math.min(
        Math.max(requested, Math.min(firstSize, minFirst)),
        total - Math.min(secondSize, minSecond)
      );
    }
    return Math.min(Math.max(requested, minFirst), total - minSecond);
  }

  /**
   * The node on the other side of `nodeWindow`'s edge in `direction`: the
   * nearest tiled sibling, in a split along that direction, of the window or of
   * the nearest container holding it. Windows in a tabbed or stacked group
   * share one place, so the search goes past those; it stops at the monitor.
   * Null if there is no neighbour that way.
   */
  _resizePairFor(nodeWindow, direction) {
    const horizontal =
      direction === Meta.MotionDirection.LEFT || direction === Meta.MotionDirection.RIGHT;
    const forward =
      direction === Meta.MotionDirection.RIGHT || direction === Meta.MotionDirection.DOWN;
    const sizeKey = horizontal ? "width" : "height";
    for (let node = nodeWindow; node?.parentNode; node = node.parentNode) {
      const parent = node.parentNode;
      if (this._splitsAlong(parent, sizeKey)) {
        const siblings = this.tree.getTiledChildren(parent.childNodes);
        const i = siblings.indexOf(node);
        const j = forward ? i + 1 : i - 1;
        if (i >= 0 && j >= 0 && j < siblings.length) return siblings[j];
      }
      if (parent.isMonitor()) break;
    }
    return null;
  }

  /**
   * The children on the way from `node` down to `nodeWindow`, with the node
   * each one is a child of: [[parent, child], ...].
   */
  _pathTo(node, nodeWindow) {
    const path = [];
    while (node && node !== nodeWindow) {
      const child = node.childNodes.find((c) => c === nodeWindow || c.contains(nodeWindow));
      if (!child) break;
      path.push([node, child]);
      node = child;
    }
    return path;
  }

  _splitsAlong(node, sizeKey) {
    return sizeKey === "width"
      ? node.layout === LAYOUT_TYPES.HSPLIT
      : node.layout === LAYOUT_TYPES.VSPLIT;
  }

  /**
   * After a resize gave `first`, a container holding the resized window, the
   * size `firstSize`, keep that change on the way down to the window: in every
   * container on the way that is split in the resize direction only the child
   * holding the window changes size, and its siblings keep theirs. Otherwise the
   * change is spread over all the children by their percents, and borders the
   * user did not touch move too (forge-ext/forge#550). Sizes are taken from the
   * grab-begin rects, like the resize pair's (forge-12f).
   */
  _resizeSharesAlongPath(focusNodeWindow, first, firstSize, sizeKey) {
    let size = firstSize;
    for (const [node, child] of this._pathTo(first, focusNodeWindow)) {
      const nodeInit = this._pairInitRect(focusNodeWindow, node);
      const childInit = this._pairInitRect(focusNodeWindow, child);
      if (!nodeInit?.[sizeKey] || !childInit?.[sizeKey]) return;
      // Off the split axis the child keeps what the container takes from it (tab headers)
      let childSize = size - (nodeInit[sizeKey] - childInit[sizeKey]);
      if (this._splitsAlong(node, sizeKey)) {
        const children = this.tree.getTiledChildren(node.childNodes);
        const inits = children.map((c) => this._pairInitRect(focusNodeWindow, c));
        if (inits.some((r) => !r?.[sizeKey])) return;
        const others = inits.reduce(
          (sum, r, i) => (children[i] === child ? sum : sum + r[sizeKey]),
          0
        );
        childSize = size - others;
        children.forEach((c, i) => {
          c.percent = (c === child ? childSize : inits[i][sizeKey]) / size;
        });
      }
      size = childSize;
    }
  }

  /**
   * The smallest size `first` can shrink to when, as in _resizeSharesAlongPath,
   * only the children on the way to the resized window change size in the
   * containers split in the resize direction.
   */
  _pathMinSize(focusNodeWindow, first, sizeKey, orientation) {
    const firstInit = this._pairInitRect(focusNodeWindow, first);
    if (!firstInit?.[sizeKey]) return 0;
    let slack = Infinity;
    for (const [node, child] of this._pathTo(first, focusNodeWindow)) {
      const childInit = this._pairInitRect(focusNodeWindow, child);
      if (!this._splitsAlong(node, sizeKey) || !childInit?.[sizeKey]) continue;
      const min = this.tree._minSizeInOrientation(child, orientation);
      slack = Math.min(slack, childInit[sizeKey] - min);
    }
    return slack === Infinity ? 0 : firstInit[sizeKey] - Math.max(slack, 0);
  }

  /** Put the focused window's borders back just above it (and so below its menus). */
  _restackBorders() {
    const metaWindow = this.focusMetaWindow;
    if (!Utils.isWindowAlive(metaWindow) || !global.window_group) return;
    const windowActor = /** @type {ForgeActor} */ (metaWindow.get_compositor_private());
    if (!windowActor) return;
    let below = windowActor;
    [windowActor.border, windowActor.splitBorder].forEach((border) => {
      if (!border || !global.window_group.contains(border)) return;
      global.window_group.set_child_above_sibling(border, below);
      below = border;
    });
  }

  /**
   * Repositions the focused window during resize to prevent "traveling".
   * Uses initRect as reference to calculate correct position based on which
   * edge is being dragged.
   */
  _repositionDuringResize(focusNodeWindow) {
    if (!focusNodeWindow || !focusNodeWindow.initRect) return;

    const metaWindow = focusNodeWindow.nodeValue;
    if (!metaWindow) return;

    const frameRect = metaWindow.get_frame_rect();
    const initRect = focusNodeWindow.initRect;
    const gaps = this.calculateGaps(focusNodeWindow);

    let grabOps = Utils.decomposeGrabOp(this.grabOp);
    let targetX = frameRect.x;
    let targetY = frameRect.y;

    for (const grabOp of grabOps) {
      const position = Utils.positionFromGrabOp(grabOp);
      const orientation = Utils.orientationFromGrab(grabOp);

      if (orientation === ORIENTATION_TYPES.HORIZONTAL) {
        if (position === POSITION.AFTER) {
          // Resizing right edge - x should stay fixed at initRect.x + gaps
          targetX = initRect.x + gaps;
        } else if (position === POSITION.BEFORE) {
          // Resizing left edge - x should adjust based on width change
          // initRect.x is without gaps, so add gaps for actual position
          targetX = initRect.x + gaps - (frameRect.width - (initRect.width - gaps * 2));
        }
      } else if (orientation === ORIENTATION_TYPES.VERTICAL) {
        if (position === POSITION.AFTER) {
          // Resizing bottom edge - y should stay fixed at initRect.y + gaps
          targetY = initRect.y + gaps;
        } else if (position === POSITION.BEFORE) {
          // Resizing top edge - y should adjust based on height change
          targetY = initRect.y + gaps - (frameRect.height - (initRect.height - gaps * 2));
        }
      }
    }

    // Only reposition if position actually differs
    if (targetX !== frameRect.x || targetY !== frameRect.y) {
      metaWindow.move_frame(true, targetX, targetY);
    }
  }

  _handleMoving(focusNodeWindow) {
    if (!focusNodeWindow || focusNodeWindow.mode !== WINDOW_MODES.GRAB_TILE) return;

    const nodeWinAtPointer = this.findNodeWindowAtPointer(focusNodeWindow);
    this.nodeWinAtPointer = nodeWinAtPointer;

    const hidePreview = () => {
      if (focusNodeWindow.previewHint) {
        focusNodeWindow.previewHint.hide();
      }
    };

    if (nodeWinAtPointer) {
      if (!focusNodeWindow.previewHint) {
        let previewHint = new St.Bin();
        global.window_group.add_child(previewHint);
        focusNodeWindow.previewHint = previewHint;
      }

      if (this.allowDragDropTile()) {
        this.moveWindowToPointer(focusNodeWindow, true);
      } else {
        hidePreview();
      }
    } else {
      hidePreview();
    }
  }

  /**
   * Whether a window's WM class matches an override's wmClass value. The override may
   * list several classes comma-separated; each is compared for exact equality.
   */
  _wmClassMatches(overrideWmClass, windowWmClass) {
    if (!overrideWmClass || !windowWmClass) return false;
    return overrideWmClass.split(",").some((c) => c.trim() === windowWmClass);
  }

  // Classify matching TILE overrides by specificity (forge-jbkg):
  //  - "specific" = targets this exact window via wmTitle or wmId (explicit intent)
  //  - "class-only" = matches on wmClass alone, so it matches EVERY window of the
  //    class — including the dialogs/transients/non-resizable windows the bundled
  //    config (Chrome, Evolution, Anki, ...) never meant to force into the grid.
  // `rules` lists the tile rules that matched, for the diagnostics snapshot.
  _classifyTileOverrides(metaWindow) {
    // Bug #294 fix: Check for explicit TILE override first (user preference takes precedence)
    const windowTitle = metaWindow.get_title();
    const wmClass = metaWindow.get_wm_class();
    const wmId = metaWindow.get_id();
    const allOverrides = this.windowProps.overrides;

    let hasSpecific = false;
    let hasClassOnly = false;
    const rules = [];
    for (const override of allOverrides) {
      if (override.mode !== "tile") continue;

      let matchTitle = true;
      let matchClass = true;
      let matchId = true;

      if (override.wmTitle) {
        matchTitle = windowTitle && windowTitle.includes(override.wmTitle);
      }
      if (override.wmClass) {
        matchClass = this._wmClassMatches(override.wmClass, wmClass);
      }
      if (override.wmId) {
        matchId = override.wmId === wmId;
      }

      if (!(matchTitle && matchClass && matchId)) continue;
      // A rule with no criteria at all matches nothing, as for float rules (forge-n29i).
      if (!override.wmClass && !override.wmTitle && !override.wmId) continue;

      rules.push(override);
      if (override.wmTitle || override.wmId) {
        hasSpecific = true;
      } else {
        hasClassOnly = true;
      }
    }

    return { hasSpecific, hasClassOnly, rules };
  }

  /**
   * Whether a single float override (`kf`) matches `metaWindow`; the one place
   * float rules match on title, class and id (_matchingFloatRules uses it).
   */
  _matchesFloatRule(kf, metaWindow) {
    const windowTitle = metaWindow.get_title();
    let matchTitle = false;
    let matchClass = false;
    let matchId = false;

    if (kf.wmTitle) {
      if (kf.wmTitle === " ") {
        matchTitle = kf.wmTitle === windowTitle;
      } else {
        // forge-11k: titles are matched by substring (.includes), never exact,
        // so lowercasing both sides is safe and gives locale/casing fidelity for
        // titles like "Picture-in-Picture". The !-negation and comma-split are
        // preserved.
        const haystack = windowTitle ? windowTitle.toLowerCase() : windowTitle;
        let titles = kf.wmTitle.split(",");
        matchTitle =
          titles.filter((t) => {
            if (windowTitle) {
              if (t.startsWith("!")) {
                return !haystack.includes(t.slice(1).toLowerCase());
              } else {
                return haystack.includes(t.toLowerCase());
              }
            }
            return false;
          }).length > 0;
      }
    }
    if (kf.wmClass) {
      matchClass = this._wmClassMatches(kf.wmClass, metaWindow.get_wm_class());
    }
    if (kf.wmId) {
      matchId = kf.wmId === metaWindow.get_id();
    }

    // Bug #172 fix: If override has wmId (per-window), REQUIRE it to match
    // If no wmId (class-based), match all windows of that class
    if (kf.wmId) {
      return matchId && matchClass;
    }
    // forge-n29i: a class-less float rule must be allowed to match on title
    // alone — when wmClass is absent, don't require matchClass. A rule with no
    // criteria at all (no wmClass, no wmTitle, no wmId) must match nothing.
    if (!kf.wmClass) {
      return Boolean(kf.wmTitle) && matchTitle;
    }
    return (!kf.wmTitle || matchTitle) && matchClass;
  }

  /** The float overrides that match `metaWindow`. */
  _matchingFloatRules(metaWindow) {
    return this.windowProps.overrides.filter(
      (kf) => kf.mode === "float" && this._matchesFloatRule(kf, metaWindow)
    );
  }

  /**
   * forge-jbkg: whether a window floats because of its type or role (dialogs,
   * modals, transients, overlays), as opposed to merely being non-resizable.
   */
  _floatsByRole(metaWindow) {
    const windowTitle = metaWindow.get_title();
    const windowType = metaWindow.get_window_type();
    return (
      windowType === Meta.WindowType.DIALOG ||
      windowType === Meta.WindowType.MODAL_DIALOG ||
      metaWindow.get_transient_for() !== null ||
      // Null on X11, an empty string on Wayland (Chromium's Picture in picture)
      !metaWindow.get_wm_class() ||
      windowTitle === null ||
      windowTitle === "" ||
      windowTitle.length === 0 ||
      // Bug #469 (forge-w7e): a window the user pins "Always on Top" is a
      // Z-axis overlay; float it out of the tile grid (Forge only pins windows
      // it already floats, so tiled windows are unaffected until the user acts).
      // forge-ph7f: skip the transient pin Forge sets during focus navigation,
      // otherwise rapid focus float-ejects tiled windows and they overlap.
      // forge-5k24: skip the float-always-on-top pin too, or it keeps the float
      // floating after the reason Forge floated it goes away.
      (metaWindow.is_above() && Utils.windowState(metaWindow).pin === PIN.NONE) ||
      // forge-yyum: a window the USER pinned "Always on Visible Workspace" is shown
      // on every workspace by Mutter, but the tree can only home it under one
      // workspace's container — leaving it tiled churns layouts as it is re-homed
      // onto each active workspace. Treat it as an overlay and float it, mirroring
      // the Always-on-Top rule above; un-pinning re-tiles it.
      // forge-16ms: test the user PIN (is_always_on_all_workspaces), NOT the
      // effective sticky state (is_on_all_workspaces). Under the GNOME default
      // workspaces-only-on-primary=true, Mutter makes every window on a NON-primary
      // monitor implicitly sticky with no user intent — using the effective state
      // float-ejected all such windows, so nothing ever tiled on secondary monitors.
      Compat.isAlwaysOnAllWorkspaces(metaWindow)
    );
  }

  isFloatingExempt(metaWindow) {
    return this._floatDecision(metaWindow).exempt;
  }

  /**
   * Whether `metaWindow` floats, which step of the decision settled it, and the
   * rules that matched it. isFloatingExempt is the boolean; the diagnostics
   * snapshot reports all three, so it shows the same decision Forge acts on.
   * @returns {{exempt: boolean, reason: string, matchedRules: object[]}}
   */
  _floatDecision(metaWindow) {
    if (!metaWindow) return { exempt: true, reason: "no-window", matchedRules: [] };

    const { hasSpecific, hasClassOnly, rules: tileRules } = this._classifyTileOverrides(metaWindow);
    const floatRules = this._matchingFloatRules(metaWindow);
    const matchedRules = [...tileRules, ...floatRules];
    const decide = (exempt, reason) => ({ exempt, reason, matchedRules });

    // App-specific float rules (Steam #271, Blender #260, Firefox PIP #383) live in
    // config/windows.json — the canonical override mechanism — rather than hardcoded here,
    // so they stay user-editable and don't contradict the config (forge-khb).

    // forge-jbkg: a bare class-only tile rule (e.g. the bundled "evolution"/
    // "Google-chrome" rules) must NOT drag role-floated windows into the tile grid;
    // an explicit per-title/per-id tile rule still can. A non-resizable NORMAL
    // window (e.g. Neovide, Bug #294) is not type-floated, so a class-only tile
    // rule still tiles it.
    const floatByRole = this._floatsByRole(metaWindow);

    // forge-jbkg: explicit per-title/per-id tile intent always wins; a bare
    // class-only tile rule tiles ordinary windows of the class but leaves the
    // class's dialogs/transients/overlays to float by role.
    if (hasSpecific) return decide(false, "specific-tile-rule");

    // forge-11k: a per-title/per-id float override beats a BARE class-only tile
    // rule. Checked AFTER hasSpecific (so an explicit per-title/per-id TILE still
    // force-tiles) but BEFORE the bare class-only tile check below — this is what
    // lets a "Picture-in-Picture" float rule win over the bundled class-only tile
    // rules for Chrome/Brave/Chromium.
    if (floatRules.some((kf) => kf.wmTitle || kf.wmId)) return decide(true, "specific-float-rule");

    if (hasClassOnly && !floatByRole) return decide(false, "class-tile-rule");

    if (floatByRole) return decide(true, "role");
    // A maximized window is not fixed-size, so it stays tiled.
    if (Compat.isFixedSize(metaWindow)) return decide(true, "fixed-size");
    if (floatRules.length > 0) return decide(true, "float-rule");
    return decide(false, "default-tile");
  }

  /**
   * What Forge sees, for the diagnostics snapshot: the tree, each window's facts
   * and float decision, and the windows the tree doesn't hold. Facts only, read
   * with the helpers Forge acts on; buildDiagnostics (shared/diagnostics.js)
   * redacts them.
   */
  collectDiagnostics() {
    const display = global.display;
    const { configSync, configMgr } = this.ext;
    const rect = (r) => (r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null);
    const name = (values, value) => Object.keys(values).find((k) => values[k] === value) ?? value;

    const describeWindow = (metaWindow) => {
      if (!Utils.isWindowAlive(metaWindow)) return { dead: true };
      const workspace = metaWindow.get_workspace();
      const transientFor = metaWindow.get_transient_for();
      return {
        id: metaWindow.get_id(),
        wmClass: metaWindow.get_wm_class(),
        title: metaWindow.get_title(),
        windowType: name(Meta.WindowType, metaWindow.get_window_type()),
        clientType: name(Meta.WindowClientType, metaWindow.get_client_type()),
        transientFor: transientFor ? transientFor.get_id() : null,
        managed: Utils.isWindowManaged(metaWindow),
        validWindow: this._validWindow(metaWindow),
        resizable: metaWindow.resizeable,
        fixedSize: Compat.isFixedSize(metaWindow),
        maximized: Compat.getMaximizeFlags(metaWindow),
        fullscreen: metaWindow.is_fullscreen(),
        minimized: metaWindow.minimized,
        above: metaWindow.is_above(),
        forgePin: Utils.windowState(metaWindow).pin,
        alwaysOnAllWorkspaces: Compat.isAlwaysOnAllWorkspaces(metaWindow),
        frameRect: rect(metaWindow.get_frame_rect()),
        monitor: metaWindow.get_monitor(),
        workspace: workspace ? workspace.index() : null,
        workspaceTiled: this.isActiveWindowWorkspaceTiled(metaWindow),
        monitorTiled: this.isActiveWindowMonitorTiled(metaWindow),
        decision: this._floatDecision(metaWindow),
      };
    };

    const tracked = new Set();
    const describeNode = (node) => {
      const out = {
        type: node.nodeType,
        layout: node.layout,
        mode: node.mode,
        percent: node.percent,
        rect: rect(node.rect),
        children: node.childNodes.map(describeNode),
      };
      if (node.isWindow()) {
        tracked.add(node.nodeValue);
        out.window = describeWindow(node.nodeValue);
      } else if (typeof node.nodeValue === "string") {
        // Workspace and monitor ids ("ws0", "mo0ws0"); a container's is its actor.
        out.id = node.nodeValue;
      }
      return out;
    };
    const tree = describeNode(this.tree);

    const monitors = [];
    for (let i = 0; i < display.get_n_monitors(); i++) {
      monitors.push({
        index: i,
        rect: rect(display.get_monitor_geometry(i)),
        scale: display.get_monitor_scale(i),
      });
    }

    return {
      meta: {
        forgeVersion: this.ext.metadata?.["version-name"] ?? null,
        shellMajor: SHELL_MAJOR,
        session: Compat.isWaylandCompositor() ? "wayland" : "x11",
        time: new Date().toISOString(),
      },
      settings: configSync
        ? { ...configSync.settingsProps(), ...configSync.keybindingsProps() }
        : {},
      monitors,
      primaryMonitor: display.get_primary_monitor(),
      workspaces: global.workspace_manager.get_n_workspaces(),
      focusedWindow: this.focusMetaWindow ? this.focusMetaWindow.get_id() : null,
      tree,
      // A window on all workspaces is in every workspace's list.
      untrackedWindows: [...new Set(this.windowsAllWorkspaces)]
        .filter((w) => !tracked.has(w))
        .map(describeWindow),
      bundledRules: configMgr ? configMgr.bundledWindowRules : [],
    };
  }

  _getDragDropCenterPreviewStyle() {
    const settings = this.ext.settings;
    if (!settings) return "window-tilepreview-";
    const centerLayout = settings.get_string("dnd-center-layout");
    return `window-tilepreview-${centerLayout}`;
  }

  get currentMonWsNode() {
    const monWs = this.currentMonWs;
    if (monWs) {
      return this.tree.findNode(monWs);
    }
    return null;
  }

  get currentWsNode() {
    const ws = this.currentWs;
    if (ws) {
      return this.tree.findNode(ws);
    }
    return null;
  }

  get currentMonWs() {
    const monWs = `${this.currentMon}${this.currentWs}`;
    return monWs;
  }

  get currentWs() {
    const display = global.display;
    const wsMgr = display.get_workspace_manager();
    return `ws${wsMgr.get_active_workspace_index()}`;
  }

  get currentMon() {
    const display = global.display;
    return `mo${display.get_current_monitor()}`;
  }

  /**
   * Reload window overrides from the configuration file
   * This is called when the preferences page modifies the overrides
   */
  /**
   * Reload window overrides from the configuration file.
   * @param {boolean} pruneStaleWmId - When true (enable), drop per-window (wmId)
   *   overrides whose window is not open: the ids of an earlier shell process. A
   *   re-enable in the same process (a screen lock, an update) keeps the rules of
   *   the windows that are still open. Runtime reloads (prefs edits, ConfigReload)
   *   pass false, so every per-window override stays (forge-8rm6).
   */
  reloadWindowOverrides(pruneStaleWmId = true) {
    // Get fresh data from the ConfigManager
    const configMgr = this.ext.configMgr;
    if (!configMgr) return;
    const freshProps = configMgr.windowProps;
    if (freshProps) {
      this.windowProps = freshProps;
      if (pruneStaleWmId) {
        const beforeLength = this.windowProps.overrides.length;
        const openIds = new Set(
          global.get_window_actors().map((actor) => actor.meta_window?.get_id())
        );
        this.windowProps.overrides = this.windowProps.overrides.filter(
          (override) => !override.wmId || openIds.has(override.wmId)
        );
        // forge-6c0e: persist the prune. configMgr.windowProps re-reads the file on
        // every access, so a cache-only prune is undone by the first
        // _updateWindowOverrides (window close / float toggle), which reads the
        // still-unpruned file back into the cache and resurrects every stale wmId row.
        if (this.windowProps.overrides.length !== beforeLength) {
          configMgr.windowProps = this.windowProps;
        }
      }
      Logger.info(`Reloaded ${this.windowProps.overrides.length} window overrides from file`);
      // A runtime reload: the open windows follow the rules as they now are
      if (!pruneStaleWmId) {
        this._pinAllWithTilingOff();
        this.renderTree("window-overrides-reload");
      }
    }
  }

  floatAllWindows() {
    this.tree.getNodeByType(NODE_TYPES.WINDOW).forEach((w) => {
      if (w.isFloat()) {
        w.prevFloat = true;
      }
      w.mode = WINDOW_MODES.FLOAT;
    });
  }

  unfloatAllWindows() {
    this.tree.getNodeByType(NODE_TYPES.WINDOW).forEach((w) => {
      if (!w.prevFloat) {
        // The setter lifts Forge's float pin. The render that follows prunes
        // a finalized window, whose is_above() would throw.
        if (Utils.isWindowAlive(w.nodeValue)) w.float = false;
      } else {
        // Reset the float marker
        w.prevFloat = false;
      }
    });
  }
}
