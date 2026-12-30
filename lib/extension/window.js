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

// Gnome Shell imports
import * as Main from "resource:///org/gnome/shell/ui/main.js";

// Shared state
import { Logger } from "../shared/logger.js";

// App imports
import { createEnum } from "./enum.js";
import * as Utils from "./utils.js";
import { PIN } from "./pin.js";
import { isHorizontalZone, isBeforeZone } from "./utils.js";
import * as Arrange from "./arrange.js";
import { DROP_ZONES } from "./arrange.js";
import { Tree, POSITION, LAYOUT_TYPES, ORIENTATION_TYPES, NODE_TYPES } from "./tree.js";
/** @typedef {import("./tree.js").Node} Node */
import { PREFS_TITLE } from "../shared/settings.js";
import { Timers } from "../shared/timers.js";
import { CommandHandler } from "./command.js";
import { DecorationManager } from "./decoration.js";
import { FocusManager } from "./focus.js";
import { Grab, GRAB_STATES } from "./grab.js";
import * as Compat from "./compat.js";
import { floatDecision, isClassTileRule } from "./rules.js";
import { SHELL_MAJOR } from "./shell-version.js";

/** @typedef {import('../../extension.js').default} ForgeExtension */
/**
 * A window's compositor actor (Clutter.Actor) carrying Forge's per-window bookkeeping
 * expando: the actor-level signal-handler ids, which get_compositor_private() returns
 * untyped. Cast the compositor actor to this at the point of retrieval so the attached
 * field is visible.
 * @typedef {import('gi://Clutter').default.Actor & {
 *   actorSignals?: number[],
 * }} ForgeActor
 */
/**
 * A Meta.Window carrying Forge's signal-handler ids. The rest of what Forge
 * keeps about a window is its record, Utils.windowState.
 * @typedef {Meta.Window & {
 *   windowSignals?: number[],
 * }} ForgeMetaWindow
 */

export const WINDOW_MODES = createEnum(["FLOAT", "TILE", "DEFAULT"]);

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

/**
 * How many passes one render idle runs when each pass's own moves ask for
 * another (forge-dlie). The second pass moves nothing the first did not, so a
 * render settles in two.
 */
const RENDER_PASSES_MAX = 4;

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
    if (enabled) {
      wm.unfloatAllWindows();
    } else {
      wm.grab.untiled(wm.grab.window);
      wm.floatAllWindows();
    }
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

/** The Timers key of the work that follows a window's creation. */
const windowCreateKey = (metaWindow) => `window-create:${metaWindow.get_id()}`;

export class WindowManager extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  /** @type {ForgeExtension} */
  ext;
  /** @type {Tree | null} */
  _tree;
  /** @type {Meta.Window | null} window the focus-on-hover poll last saw under the pointer */
  _lastHoveredWindow;
  /** @type {boolean} between Mutter's monitors-changing and its monitors-changed */
  _monitorsChanging = false;

  /** @type {number[] | null} pointer [x, y] at that poll */
  _lastHoverPointer;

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
    /**
     * Every timeout and idle of the window manager and of the tree, focus and
     * workspace managers that share its state. A key is one piece of deferred work,
     * one per window for windowCreateKey. _removeSignals() removes them all.
     */
    this.timers = new Timers();
    /** The grab in progress: Mutter runs one pointer grab at a time, resize() one keyboard resize */
    this.grab = new Grab(this);
    /** A render was asked for while the render idle was scheduled or running */
    this._renderAgain = false;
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
    return defaults.some((rule) => isClassTileRule(rule, wmClass));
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
    const floats =
      this.isFloatingExempt(metaWindow) ||
      !this.isActiveWindowWorkspaceTiled(metaWindow) ||
      !this.isActiveWindowMonitorTiled(metaWindow);
    if (floats) this.grab.untiled(metaWindow);
    this.tree.setMode(nodeWindow, floats ? WINDOW_MODES.FLOAT : WINDOW_MODES.TILE);
    return this.isFloatingExempt(metaWindow) !== wasExempt;
  }

  /**
   * Run `callback`, which reads live state, after `delayMs`. One already
   * scheduled covers the repeat (forge-2hbi): a held focus key repeats faster
   * than the delay, so restarting the wait would hold it back until release.
   */
  _scheduleOnce(key, delayMs, callback) {
    if (this.timers.has(key)) return;
    this.timers.timeout(key, delayMs, () => {
      // Released first, so a signal the callback causes schedules another
      this.timers.clear(key);
      callback();
    });
  }

  /**
   * This is the central place to bind all the non-window signals.
   */
  _bindSignals() {
    if (this._signalsBound) return;

    const display = global.display;

    // The process-wide sources below track their handlers under this manager
    // with connectObject; _removeSignals drops them with disconnectObject(this).
    display.connectObject(
      "window-created",
      (_display, metaWindow) => {
        // _placeDialog places a new transient once; one tracked again on a
        // tree reload keeps its place.
        Utils.windowState(metaWindow).newDialog = true;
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
      // A tracked window refreshes the borders from its own focus signal. The
      // desktop-icons window is not tracked, and it takes the focus on a click
      "notify::focus-window",
      () => {
        const metaWindow = this.focusMetaWindow;
        if (metaWindow && Utils.isDesktopWindow(metaWindow)) this.updateBorderLayout();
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

    if (Compat.IS_MUTTER_49_PLUS) {
      global.backend.get_monitor_manager().connectObject(
        "monitors-changing",
        () => this._onMonitorsChanging(),
        "monitors-changed",
        () => this._onMonitorsChanged(),
        this
      );
    }

    const globalWsm = global.workspace_manager;

    globalWsm.connectObject(
      "showing-desktop-changed",
      () => {
        this.hideWindowBorders();
        this.updateDecorationLayout();
      },
      "workspace-added",
      (_, wsIndex) => {
        this.tree.addWorkspace(globalWsm.get_workspace_by_index(wsIndex));
        this._rehomeStickyWindows();
        this.trackCurrentMonWs();
        this.workspaceAdded = true;
        this.renderTree("workspace-added");
      },
      "workspace-removed",
      (_, wsIndex) => {
        for (const wsNode of this.tree.workspaceManager.removedWorkspaceNodes()) {
          // forge-ojew: re-home surviving windows off the doomed workspace BEFORE
          // removeChild splices the subtree out, otherwise they are stranded.
          this._rehomeWorkspaceWindowsBeforeRemoval(wsNode);
          this.tree.removeWorkspace(wsNode);
        }
        this.tree.workspaceManager.renumberSkipTileAfterRemoval(wsIndex);
        this.trackCurrentMonWs();
        this.workspaceRemoved = true;
        this.updateDecorationLayout();
        this.renderTree("workspace-removed");
      },
      // forge-2s5b: reorder_workspace() changes workspace indices without
      // emitting workspace-added/removed or per-window workspace-changed.
      "workspaces-reordered",
      () => {
        this.tree.workspaceManager.sortWorkspaceNodes();
        this.trackCurrentMonWs();
        this.renderTree("workspaces-reordered");
      },
      "active-workspace-changed",
      () => {
        // Bug #374 fix: Set flag to prevent focus jumping during workspace transitions
        this._workspaceChanging = true;
        // A reorder that moves the active index emits this before
        // workspaces-reordered, with the indices already changed.
        this.tree.workspaceManager.sortWorkspaceNodes();
        this.hideWindowBorders();
        this._rehomeStickyWindows();
        this.trackCurrentMonWs();
        this.updateDecorationLayout();
        this.renderTree("active-workspace-changed");
        // Clear the flag once the workspace animation completes (300ms); a rapid
        // second switch restarts the wait
        this.timers.timeout("workspace-changing", 300, () => {
          this._workspaceChanging = false;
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
        this.timers.timeout("focus-after-overview", 220, () => {
          const focusNodeWindow = this.tree.findNode(this.focusMetaWindow);
          this.updateGroupFocus(focusNodeWindow);
          this.movePointerWith(focusNodeWindow);
        });
      },
      this
    );

    this._signalsBound = true;
  }

  /**
   * Mutter has the new monitors, and next moves the windows to them one by one. Until it is
   * done (_onMonitorsChanged) a window not yet moved still has the index of its old monitor,
   * so where windows are says nothing.
   */
  _onMonitorsChanging() {
    this.tree.renumberMonitors();
    this._monitorsChanging = true;
  }

  /**
   * Every window is on its new monitor: move them all at once, so layouts move whole. The
   * render comes with the new work areas (_onWorkareasChanged).
   */
  _onMonitorsChanged() {
    try {
      if (global.display.get_n_monitors() === 0) return;
      this._syncMonitors();
      this._pinAllWithTilingOff();
    } finally {
      this._monitorsChanging = false;
    }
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
    this._syncMonitors();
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
   * Bring the tree's monitor nodes in line with Mutter's monitors: one plugged in
   * gets a node, each window goes to the node of the monitor it is on, and the node
   * of one that is gone goes with its layout.
   */
  _syncMonitors() {
    this.tree.addMissingMonitors();
    this._reconcileWindowHomes();
    this.tree.removeGoneMonitors();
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
    return !!metaWindow && Utils.peekWindowState(metaWindow).pin === PIN.DEMOTED;
  }

  restoreAlwaysFloat() {
    // Pin through the float setter, which marks the pins as Forge's (so
    // _windowFacts does not read them as user "Always on Top" pins) and holds
    // a fullscreen window's pin lowered until it leaves fullscreen (Bug #289).
    // With tiling off every window floats; only the ones that float for a
    // reason of their own are pinned. A float on a monitor with a fullscreen
    // window drops below it.
    const tiling = this.ext.settings?.get_boolean("tiling-mode-enabled") ?? true;
    this._forEachFloatNode((metaWindow, node) => {
      if (!tiling && !this._floatsForOwnReason(metaWindow)) return;
      this.tree.setMode(node, WINDOW_MODES.FLOAT);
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
    else if (!this._pinDemoted(nodeWindow)) this.tree.setMode(nodeWindow, WINDOW_MODES.FLOAT);
  }

  /**
   * forge-zo4 (#460): when a window goes fullscreen, Forge-pinned always-on-top
   * floats it covers (_coveredByFullscreen) must drop below it instead of rendering
   * over the fullscreen surface. Recomputed from scratch on every (arg-less, infrequent)
   * in-fullscreen-changed, so no persistent per-monitor count is kept — a
   * float's DEMOTED pin (pin.js) carries the "restore me once no fullscreen
   * window covers me" intent. Mirrors cleanupAlwaysFloat's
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

    const covered = this._coveredByFullscreen();
    this._withSuppressedAboveHandler(() => {
      this.allNodeWindows.forEach((w) => {
        if (w.mode !== WINDOW_MODES.FLOAT) return;
        const metaWindow = w.nodeValue;
        // forge-olv3: skip finalized wrappers (is_above/is_fullscreen would throw
        // out of the synchronous windowDestroy path), mirroring _forEachFloatNode.
        if (!Utils.isWindowAlive(metaWindow)) return;
        const blocked = covered(w);
        const fullscreen = metaWindow.is_fullscreen();
        // Demote: a Forge-pinned float that is fullscreen, or under a fullscreen
        // window and not a dialog. Never a user pin.
        const pin = Utils.peekWindowState(metaWindow).pin;
        if (
          pin === PIN.FORGE &&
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

        // Restore: a previously-demoted float that is neither any more
        if (!blocked && !fullscreen && pin === PIN.DEMOTED) {
          Utils.setPin(metaWindow, "fullscreen-gone");
        }
      });
    });
  }

  /**
   * The one rule for a float to stay under a fullscreen window: whether one is on
   * its monitor and its workspace, on screen there (a minimized one covers nothing,
   * forge-mbsq). Dialogs and transients cover no float.
   * @returns {(node: Node) => boolean} for the fullscreen windows there are now
   */
  _coveredByFullscreen() {
    const fullscreen = this.allNodeWindows.filter((n) => {
      const metaWindow = n.nodeValue;
      // forge-olv3: windowDestroy asks synchronously pre-prune, so a finalized
      // wrapper's is_fullscreen() would throw and abort the destroy.
      if (!Utils.isWindowAlive(metaWindow) || !metaWindow.is_fullscreen()) return false;
      return !metaWindow.minimized && !this._isDialogLike(metaWindow);
    });
    return (node) => {
      const workspace = node.nodeValue.get_workspace();
      return fullscreen.some(
        (f) =>
          f !== node &&
          this._monitorIndexOfNode(f) === this._monitorIndexOfNode(node) &&
          // A float on no workspace (Mutter is unmanaging it) is not lifted
          (!workspace || f.nodeValue.located_on_workspace(workspace))
      );
    };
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
    if (monNode) return monNode.monitorIndex;
    return node.nodeValue ? node.nodeValue.get_monitor() : -1;
  }

  /**
   * List the windows a drag can drop on: the tiles, top first, beside the window
   * grabbed (or to be: the focused one) on its workspace.
   */
  trackCurrentMonWs() {
    let metaWindow = this.grab.window ?? this.focusMetaWindow;
    if (!metaWindow) return;
    const currentWorkspace = global.display.get_workspace_manager().get_active_workspace();

    // A focused window can transiently report no workspace (creation, Wayland
    // race): bail like the !currentWsNode guard below; tracking re-runs on the
    // next focus.
    const activeWorkspace = metaWindow.get_workspace();
    if (!activeWorkspace) return;
    const onCurrentWs = activeWorkspace === currentWorkspace;
    let currentWsNode = this.tree.workspaceNode(currentWorkspace);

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
            w !== this.tree.dragged &&
            w.nodeValue !== metaWindow &&
            // On any monitor: the pointer, which picks one, can be on the next one
            // before most of the dragged window is, or after
            onCurrentWs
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

    // A maximized (or edge-snapped) window is restored first: grown from its
    // full-screen frame, it covered its neighbours and the top bar until the next
    // render put it back in its slot. The next press resizes from the slot.
    if (Compat.getMaximizeFlags(metaWindow) !== 0) {
      this._unmaximizeOnceDrawn(metaWindow);
      this.renderTree("keyboard-resize-restore");
      return;
    }

    this.grab.keyResize(metaWindow, grabOp, amount);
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
    if (!focusNodeWindow || !focusNodeWindow.isTile() || focusNodeWindow === this.tree.dragged)
      return;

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
   * parent, debiting the pair, then normalize — as _resizeEdge does, so manual
   * resize and expand/shrink stay consistent. The split pair is the next tiled sibling, or the previous one
   * when `node` is the last child. Both stop at the
   * size a resize leaves every window (Tree._resizeFloor). Returns true when a percent was changed.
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

    const shares = this._shareMap(parent);
    const before = shares.get(node) ?? 0;
    const [nodeShare, pairShare] = Arrange.expandShares(
      before,
      shares.get(pair) ?? 0,
      deltaPx,
      parentSize,
      this.tree._resizeFloor(node, orientation),
      this.tree._resizeFloor(pair, orientation)
    );
    // Nothing left to take (or give): the pair is at its minimum
    if (nodeShare === before) return false;
    shares.set(node, nodeShare);
    shares.set(pair, pairShare);
    this.tree.setShares(parent, shares);
    return true;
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
    if (!focusNodeWindow || !focusNodeWindow.isTile() || focusNodeWindow === this.tree.dragged)
      return;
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
   * 3+ window split untouched. Neither gets smaller than a resize leaves every
   * window (Tree._resizeFloor). Returns true when the shares were set.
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

    const shares = this._shareMap(parent);
    const before = shares.get(node) ?? 0;
    const pairBefore = shares.get(pair) ?? 0;
    const [nodeShare, pairShare] = Arrange.expandShares(
      before,
      pairBefore,
      ((before + pairBefore) * GOLDEN - before) * parentSize,
      parentSize,
      this.tree._resizeFloor(node, orientation),
      this.tree._resizeFloor(pair, orientation)
    );
    shares.set(node, nodeShare);
    shares.set(pair, pairShare);
    this.tree.setShares(parent, shares);
    return true;
  }

  disable() {
    this._removeSignals();
    // Lift every always-on-top pin Forge gave a window, a float demoted for a
    // fullscreen window and a dragged float included, so none outlives Forge; a
    // pin the user set stays. A dead window is skipped, not thrown on, so the
    // rest of the teardown runs.
    this.allNodeWindows.forEach((node) => {
      if (Utils.isWindowAlive(node.nodeValue)) this._liftForgePin(node.nodeValue, "disable");
    });
    this.decorationManager.dropBorders();
    // Let go of a grab in progress, its drop preview included, before dropping the tree.
    this.grab.disable();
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
    const workspaceNode = this.tree.workspaceNode(
      global.workspace_manager.get_workspace_by_index(workspaceIndex)
    );
    return workspaceNode?.getNodeByType(NODE_TYPES.WINDOW) ?? null;
  }

  _handleLayoutModeToggle(settingName, layoutType) {
    let settings = this.ext.settings;
    if (!settings) return;
    const changed = [];
    if (!settings.get_boolean(settingName)) {
      let nodes = this.tree.getNodeByLayout(layoutType);
      nodes.forEach((node) => {
        node.prevLayout = node.layout;
        node.restoreSplitLayout(this.determineSplitLayout());
        changed.push(node);
      });
    } else {
      let splitNodes = this.tree.getNodeByLayout(LAYOUT_TYPES.HSPLIT);
      splitNodes.push(...this.tree.getNodeByLayout(LAYOUT_TYPES.VSPLIT));
      splitNodes.forEach((node) => {
        if (node.prevLayout && node.prevLayout === layoutType) {
          node.setGroupLayout(layoutType);
          changed.push(node);
        }
      });
    }
    // A group over a split becomes a split over a split, and a split in a
    // group of only it a group in a group: one container (forge-90vk)
    changed.forEach((node) => this.tree.flattenChains(node));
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
      this.grab.untiled(w.nodeValue);
      this.tree.setMode(w, WINDOW_MODES.FLOAT);
    });
  }

  unfloatWorkspace(workspaceIndex) {
    const workspaceWindows = this.getWindowsOnWorkspace(workspaceIndex);
    if (!workspaceWindows) return;
    workspaceWindows.forEach((w) => this.tree.setMode(w, WINDOW_MODES.TILE));
  }

  /**
   * Feature #287: Toggle monocle mode - tab all windows on current workspace
   * When enabled, all tiled windows move to a single tabbed container
   * When disabled, returns to normal tiled layout
   */
  toggleWorkspaceMonocle() {
    const workspaceNode = this.currentWsNode;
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
      monitorNode
        .getNodeByType(NODE_TYPES.WINDOW)
        .filter((w) => !w.isFloat() && w !== this.tree.dragged);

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
      this.tree.resetShares(containerNodes[0]);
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
      const leafWindows = collectMonocleLeaves();
      if (leafWindows.length === 0) return;

      let targetContainer = containerNodes[0];
      if (!targetContainer) {
        // No container yet: push the first window down into a fresh container.
        targetContainer = this.tree.split(leafWindows[0], ORIENTATION_TYPES.HORIZONTAL, true);
      }

      // detach removes the containers the moves empty, so the monitor keeps
      // exactly one container: the exit path detects monocle by that. That can be
      // the target, when all it held was a split with this window: put it back.
      for (const window of leafWindows) {
        if (window.parentNode !== targetContainer) {
          this.tree.detach(window);
          if (!targetContainer.parentNode) this.tree.attach(targetContainer, monitorNode);
          this.tree.attach(window, targetContainer);
        }
      }

      // The container may carry a partial-width percent (e.g. inherited from the
      // split above); reset its siblings so the monocle container fills the
      // monitor work area instead of rendering at the pre-monocle width.
      this.tree.resetShares(targetContainer.parentNode);
      targetContainer.layout = LAYOUT_TYPES.TABBED;
      targetContainer.lastTabFocus = this.focusMetaWindow;
    }

    this.renderTree("workspace-monocle-toggle");
  }

  /** The focus border of a window actor, or null. */
  borderOf(windowActor) {
    return this.decorationManager.bordersOf(windowActor).focus;
  }

  hideActorBorder(...a) {
    return this.decorationManager.hideActorBorder(...a);
  }

  hideWindowBorders(activeTabOf = null) {
    return this.decorationManager.hideWindowBorders(activeTabOf);
  }

  // Window movement API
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
    // sets, so it never fired; use Forge's own grab state (this.grab) instead.
    // Interactive grabs reposition via move_frame() directly, not through move(),
    // so this doesn't fight the gesture.
    // forge-t7qh: the synchronous keyboard-resize path (Grab.keyResize) holds the
    // grab itself and then relies on THIS move() to commit the frame and fire
    // size-changed. That is an in-band commit, not an out-of-band teleport, so it
    // opts out via commitDuringGrab; without it, keyboard resize is a total no-op.
    // A keyboard-resized tiled window that the render lays out with its
    // neighbours (Grab.laidOut) is the same in-band commit.
    if (!commitDuringGrab && !this.grab.laidOut && this.grab.holds(this.findNodeWindow(metaWindow)))
      return;

    // A resize must change size only, never reposition (Bug #6), so it passes
    // skipOffscreenClamp to let the dragged edge grow off-screen instead of
    // shifting the whole window up/left.
    const { x, y, width, height, frameWidth, frameHeight } = Arrange.placement(rect, {
      min: Compat.getMinFrameSize(metaWindow),
      workArea: this._resolveTargetWorkArea(metaWindow, rect, workArea),
      // Bug #224: a Wayland surface is drawn at the display's buffer scale
      scale: Compat.isWaylandCompositor() ? Utils.dpi() : 1,
      clamp: !skipOffscreenClamp,
    });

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
    const requested = Utils.peekWindowState(metaWindow).requestedRect;
    if (
      Compat.getMaximizeFlags(metaWindow) === 0 &&
      frame.x === x &&
      frame.y === y &&
      frame.width === frameWidth &&
      frame.height === frameHeight &&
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
    if (Utils.peekWindowState(metaWindow).awaitingFirstFrame) return;

    Compat.unmaximize(metaWindow);
    Utils.windowState(metaWindow).maximizedOnSingle = false;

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
    if (!Utils.peekWindowState(metaWindow).awaitingFirstFrame) Compat.unmaximize(metaWindow);
  }

  /**
   * Where a window is going: a tiled window's laid-out rect, since on Wayland its
   * frame only moves once the app has drawn the new size (its position arrives
   * with its size); otherwise its current frame.
   */
  _targetRect(nodeWindow) {
    // A dragged tile is where the pointer takes it, not in its slot
    if (nodeWindow.isTile() && nodeWindow !== this.tree.dragged && nodeWindow.renderRect)
      return nodeWindow.renderRect;
    return nodeWindow.nodeValue.get_frame_rect();
  }

  /**
   * Track a new window (`track`) with move() holding back until its actor paints
   * its first frame (forge-ext/forge#588, GNOME 51). The guard is set before
   * tracking, which can already move the window (moveCenter); the handler then
   * joins the actor's tracked signals so disable() releases it. A window Forge
   * doesn't track gets neither. The render goes straight to renderTree, already
   * deferred to idle and coalesced.
   */
  _awaitFirstFrame(metaWindow, track) {
    const windowActor = /** @type {ForgeActor} */ (metaWindow?.get_compositor_private());
    if (!windowActor) {
      track();
      return;
    }
    Utils.windowState(metaWindow).awaitingFirstFrame = true;
    const signalId = windowActor.connect("first-frame", () => {
      Utils.windowState(metaWindow).awaitingFirstFrame = false;
      this.renderTree("window-first-frame", true);
    });
    try {
      track();
    } finally {
      if (windowActor.actorSignals) {
        windowActor.actorSignals.push(signalId);
      } else {
        windowActor.disconnect(signalId);
        Utils.windowState(metaWindow).awaitingFirstFrame = false;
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

  /**
   * Where the window of `node` goes on monitor `targetMonitor`: at the same
   * place and share of its work area as it has of its own. The node's rect is
   * left as it is.
   */
  rectForMonitor(node, targetMonitor) {
    if (!node || (node && node.nodeType !== NODE_TYPES.WINDOW)) return null;
    if (targetMonitor < 0) return null;
    let currentWorkArea = Utils.getWorkAreaSafe(node.nodeValue);
    let nextWorkArea = node.nodeValue.get_work_area_for_monitor(targetMonitor);

    if (currentWorkArea && nextWorkArea) {
      let rect;
      // By field: a spread copies nothing from a boxed Mtk.Rectangle
      if (node.rect) {
        const { x, y, width, height } = node.rect;
        rect = { x, y, width, height };
      }
      // A float, and a tile the layout has not placed yet (forge-nrsy: one
      // moved before its first render, or minimized), is where its frame is
      if (!rect) rect = node.nodeValue.get_frame_rect();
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

  _removeSignals() {
    // First and before the guard, so a _bindSignals that threw partway or a later
    // step that throws here can't leave a handler on these process-lifetime sources.
    // disconnectObject is a no-op for nothing tracked; ?. covers a global already gone.
    this.ext.settings?.disconnectObject(this);
    global.display?.disconnectObject(this);
    global.workspace_manager?.disconnectObject(this);
    global.backend?.get_monitor_manager().disconnectObject(this);
    Main.overview?.disconnectObject(this);
    // _bindSignals binds the workspaces before the settings and the overview
    this._tree?.workspaceManager?.destroy();

    // The windows' signals are connected only once _bindSignals has finished
    if (this._signalsBound) this._releaseAllWindows();

    // Bound or not: the constructor schedules the focus-on-hover poll before
    // _bindSignals runs, and a _bindSignals that threw partway may have queued
    // work from a handler that already fired (forge-m9dx)
    this.timers.clearAll();
    this._renderForced = false;
    this._renderAgain = false;
    this._wsWindowAddQueue = null; // forge-wqlx: drain the pending re-home queue
    this._lastHoveredWindow = null;
    this._lastHoverPointer = null;

    this._signalsBound = false;
  }

  /** Release every tracked window (_releaseWindow), on disable. */
  _releaseAllWindows() {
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
  }

  /**
   * Disconnect a window's per-window and per-actor signals. Used for every window
   * on disable and for a window that stops being a window Forge manages (forge-e85).
   * @param {ForgeMetaWindow} metaWindow
   */
  _releaseWindow(metaWindow) {
    this.grab.gone(metaWindow);
    if (Utils.isWindowAlive(metaWindow)) this.timers.clear(windowCreateKey(metaWindow));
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
    }
  }

  renderTree(from, force = false) {
    if (!this.ext.settings) return;
    // forge-ds8f: a force render renders through a drag's freeze once: the idle
    // that renders next, possibly one already pending, renders and the freeze
    // holds again after it. With tiling off no render runs to force.
    if (force && this.grab.freezesRender && this.ext.settings.get_boolean("tiling-mode-enabled")) {
      this._renderForced = true;
    }
    if (this._renderSuppressed()) {
      // No render runs (frozen, or tiling off), so lower or restore the pins
      // under a fullscreen window here.
      this._reconcileFullscreenFloatDemotion();
      this.updateDecorationLayout();
      this.updateBorderLayout();
    } else {
      if (this.timers.has("render")) {
        // forge-dlie: the idle is scheduled or its pass is running. Asked for
        // during the pass (by a handler of a signal Mutter emits from the
        // pass's own moves, which may have changed the tree), it runs once more.
        this._renderAgain = true;
      } else {
        let passes = 0;
        this.timers.idle("render", GLib.PRIORITY_DEFAULT, () => {
          this._renderAgain = false;
          try {
            // forge-opsl, forge-obka.5: re-check at FIRE time, not just call time.
            // A render scheduled earlier must not reflow the tree if a later path
            // froze rendering (a tile drag began) or the user turned tiling off.
            if (this._renderSuppressed()) {
              // What left the tree or its group before the freeze takes its tab
              // and its borders off the screen
              this.updateDecorationLayout();
              this.updateBorderLayout();
              return GLib.SOURCE_REMOVE;
            }
            // forge-4b6: must run before anything walks the tree — one dead
            // wrapper would throw out of this callback and abort the render.
            this.tree.pruneDeadWindows();
            this.processFloats();
            // forge-zo4: processFloats re-pins always-on-top floats via `set float`,
            // so the fullscreen demotion must run AFTER it to win, on every render.
            this._reconcileFullscreenFloatDemotion();
            this.tree.render(from);
            // After the layout, so a dialog is placed over the tiles where
            // this render put them (forge-cvqa)
            this._placeDialogs();
            this.handleMaximizeOnSingle();
            this.updateDecorationLayout();
            this.updateBorderLayout();
          } finally {
            this._renderForced = false;
          }
          if (!this._renderAgain) return GLib.SOURCE_REMOVE;
          if (++passes < RENDER_PASSES_MAX) return GLib.SOURCE_CONTINUE;
          Logger.warn(`render from ${from}: still asked for after ${passes} passes`);
          return GLib.SOURCE_REMOVE;
        });
      }
    }
  }

  /**
   * Whether the render is frozen: a tile drag holds it (Grab.freezesRender)
   * unless a force render is due.
   */
  get renderFrozen() {
    return this.grab.freezesRender && !this._renderForced;
  }

  // Rendering is skipped while frozen (mid-drag) or while tiling is off.
  _renderSuppressed() {
    return this.renderFrozen || !this.ext.settings?.get_boolean("tiling-mode-enabled");
  }

  processFloats() {
    this.allNodeWindows.forEach((nodeWindow) => {
      let metaWindow = nodeWindow.nodeValue;
      // forge-te9o: never touch a node mid-drag: floating it would take it out of
      // the drag. Mirrors getTiledChildren's exclusion of the dragged node.
      if (nodeWindow === this.tree.dragged) return;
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
        if (exempt && nodeWindow.isTile()) Utils.windowState(metaWindow).raiseDue = true;
        // A title or class can go missing for a moment, by the app's doing: such a
        // tile gets its share back. One that floats for another reason does not.
        const unnamed = !metaWindow.get_wm_class() || !metaWindow.get_title();
        if (nodeWindow.isTile() || !unnamed) this.tree.keepShare(nodeWindow, unnamed);
        this.tree.setMode(nodeWindow, WINDOW_MODES.FLOAT);
      } else {
        this.tree.setMode(nodeWindow, WINDOW_MODES.TILE);
        if (Utils.peekWindowState(metaWindow).raiseDue)
          Utils.windowState(metaWindow).raiseDue = false;
      }
    });
    // After the loop, once every window has its mode: a window that floats
    // where windows tile gives its share up, whatever floats it, and one that
    // tiles again or for the first time takes one (forge-dm2a, Tree.settle).
    // One whose workspace or monitor stops tiling keeps it, as turning tiling
    // off does.
    new Set(this.allNodeWindows.map((n) => n.parentNode)).forEach((c) => this.tree.settle(c));
    const focusMetaWindow = this.focusMetaWindow;
    const focusNodeWindow = focusMetaWindow ? this.findNodeWindow(focusMetaWindow) : null;
    // A tiled window a rule now floats (the class toggle's other windows, a
    // title rule after a retitle) keeps its frame, where the tiles that take
    // its space would cover it. Raise it above them, under a focused float.
    // Under a fullscreen window that waits until it no longer covers it
    // (forge-1jql), or, for a float demoted there, until it is pinned again.
    const covered = this._coveredByFullscreen();
    const raisable = this.allNodeWindows.filter(
      (n) => Utils.peekWindowState(n.nodeValue).raiseDue && !this._pinDemoted(n) && !covered(n)
    );
    if (raisable.length > 0) {
      raisable.forEach((n) => {
        Utils.windowState(n.nodeValue).raiseDue = false;
        Utils.safeRaise(n.nodeValue);
      });
      if (focusNodeWindow?.isFloat() && !this._pinDemoted(focusNodeWindow)) {
        Utils.safeRaise(focusMetaWindow);
      }
    }
    // A focused window that tiles again (float toggle, tiling mode, a late
    // wm-class) shows in its groups without a focus change to record it. So does
    // the tile a focused dialog belongs to, or its group would go on showing
    // another tab, raised over the dialog.
    const tile = this._tileOfFloat(focusNodeWindow);
    if (tile && tile !== this.tree.dragged) this.tree.rememberShownWindow(tile);
  }

  /** `nodeWindow` if it tiles, else the tile it is a dialog of, through other dialogs, or null. */
  _tileOfFloat(nodeWindow) {
    let node = nodeWindow;
    while (node?.isWindow() && !node.isTile()) {
      if (!Utils.isWindowAlive(node.nodeValue)) return null;
      node = this.findNodeWindow(node.nodeValue.get_transient_for());
    }
    return node?.isWindow() ? node : null;
  }

  /**
   * The render's dialog pass, after the layout: place each float the user has
   * not moved or resized (_placeDialog). A float's transient parent goes
   * first, so a dialog of a dialog is centred over where its parent ends up
   * (forge-cvqa): the rect this pass gave the parent, as its frame moves only
   * once its app commits on Wayland (forge-h34s). Skips what processFloats
   * skips: the window a grab holds and one Mutter has unmanaged.
   */
  _placeDialogs() {
    const seen = new Set();
    /** @type {Map<Meta.Window, {x: number, y: number, width: number, height: number}>} */
    const placed = new Map();
    const place = (node) => {
      if (!node || seen.has(node)) return;
      seen.add(node);
      const metaWindow = node.nodeValue;
      if (
        node.isFloat() &&
        !node.userPlaced &&
        !this.grab.holds(node) &&
        Utils.isWindowManaged(metaWindow)
      ) {
        const parent = metaWindow.get_transient_for?.();
        if (parent) place(this.findNodeWindow(parent));
        this._placeDialog(metaWindow, placed);
      }
      // A window is new only to its first pass, whatever the pass decided: one
      // that tiled, or had no parent, then is not centred as new when it floats
      // or gains a parent later (forge-phg2). Not before Mutter has placed it.
      const state = Utils.peekWindowState(metaWindow);
      if (state.newDialog && !state.awaitingFirstFrame)
        Utils.windowState(metaWindow).newDialog = false;
    };
    this.allNodeWindows.forEach(place);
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
   * @param {Map<Meta.Window, {x: number, y: number, width: number, height: number}>} placed
   *   the rect this pass gave each dialog it moved; this one's is added
   */
  _placeDialog(metaWindow, placed) {
    const parent = metaWindow.get_transient_for && metaWindow.get_transient_for();
    if (!parent || Utils.peekWindowState(metaWindow).awaitingFirstFrame) return;

    const dialogRect = metaWindow.get_frame_rect();
    const parentRect =
      placed.get(parent) ?? this._tileRect(this.findNodeWindow(parent)) ?? parent.get_frame_rect();
    const offCentre =
      Math.abs(dialogRect.x + dialogRect.width / 2 - (parentRect.x + parentRect.width / 2)) > 1;
    const firstPlacement = Utils.peekWindowState(metaWindow).newDialog && offCentre;
    const place =
      firstPlacement ||
      this.allNodeWindows.some((n) => {
        const w = n.nodeValue;
        return (
          n.isTile() &&
          n !== this.tree.dragged &&
          w &&
          w !== parent &&
          Utils.rectsOverlap(dialogRect, this._tileRect(n))
        );
      });
    if (!place) return;

    let { x, y } = Arrange.centre(parentRect, dialogRect);

    // The parent's work area: Mutter may have put the dialog on another monitor.
    const wa = Utils.getWorkAreaSafe(parent);
    if (wa) {
      x = Math.max(wa.x, Math.min(x, wa.x + wa.width - dialogRect.width));
      y = Math.max(wa.y, Math.min(y, wa.y + wa.height - dialogRect.height));
    }

    const rect = { x, y, width: dialogRect.width, height: dialogRect.height };
    placed.set(metaWindow, rect);
    this.move(metaWindow, rect);
  }

  /**
   * Where a tile is, or is going: the rect the render asked for while its
   * frame is not there yet (on Wayland the frame changes when the app commits,
   * after the render: _isOffItsTile), else its frame (forge-h34s).
   * @param {import("./tree.js").Node | null} node
   * @returns {{x: number, y: number, width: number, height: number} | null}
   *   null for a node that is not a tile
   */
  _tileRect(node) {
    if (!node?.isTile()) return null;
    const metaWindow = node.nodeValue;
    if (this._isOffItsTile(node)) return Utils.peekWindowState(metaWindow).requestedRect;
    return metaWindow.get_frame_rect();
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
  _handleUserAboveChange(metaWindow) {
    // forge-zo4: ignore the notify::above that Forge itself emits while demoting
    // or restoring floats around a fullscreen window — only react to user pins.
    if (this._suppressAboveHandler) return;
    if (metaWindow.is_above()) Utils.takeUserPin(metaWindow);
    this.renderTree("notify-above");
  }

  get allNodeWindows() {
    return this.tree.getNodeByType(NODE_TYPES.WINDOW);
  }

  /**
   * Reloads the tree. This is an expensive operation.
   * Useful when using dynamic workspaces in GNOME-shell.
   * Delegates tree operations to tree.reload().
   *
   * @param {string} from - Debug identifier for where reload was triggered
   */
  reloadTree(from) {
    if (!this.timers.has("reload")) {
      this.timers.idle("reload", GLib.PRIORITY_LOW, () => {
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
        // A grab in progress held the old tree's nodes
        this.grab.reload();
        this.renderTree(from);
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
    return (
      firstNode.nodeValue.get_monitor() === secondNode.nodeValue.get_monitor() &&
      firstWs === secondWs
    );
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
   * The share of each tile of the split `parentNode` that a resize starts from:
   * its own, or the share its rect has when it has none (an even split), so
   * the shares a resize writes sum to 1 with its siblings' and 3+ siblings do
   * not drift (Bug #305; the three-window resize overflow).
   * @param {Node} parentNode
   * @returns {Map<Node, number>}
   */
  _shareMap(parentNode) {
    const children = this.tree.getTiledChildren(parentNode.childNodes);
    const orientation = Utils.orientationFromLayout(parentNode.layout);
    const sizeKey = orientation === ORIENTATION_TYPES.HORIZONTAL ? "width" : "height";
    const parentSize = parentNode.rect?.[sizeKey];
    return new Map(
      children.map((child) => {
        if (child.percent > 0) return [child, child.percent];
        if (child.rect && parentSize > 0) return [child, child.rect[sizeKey] / parentSize];
        return [child, 1.0 / children.length];
      })
    );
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
      .filter(
        (t) =>
          t.isWindow() &&
          t !== this.tree.dragged &&
          Utils.isWindowAlive(t.nodeValue) &&
          !t.nodeValue.minimized
      );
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
          Utils.windowState(metaWindow).maximizedOnSingle = true;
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
              // forge-jl8w: a Split that throws must not stop the new window
              // being tracked below; log it by name and go on.
              try {
                this.command({ name: "Split", orientation: orientation, auto: true });
              } catch (e) {
                logError(e, "Forge: command Split");
              }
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
        // monitor node and fire a spurious reloadTree. (forge-4cv/4dm/91s/vmx)
        const windowMonitor = metaWindow.get_monitor();
        const activeMonitor =
          placement === "window-actual" && windowMonitor >= 0
            ? windowMonitor
            : global.display.get_current_monitor();
        const activeWorkspace = global.display.get_workspace_manager().get_active_workspace();

        // Check if the active monitor / workspace has windows
        let metaMonWsNode = this.tree.monitorNode(activeWorkspace, activeMonitor);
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

        this.decorationManager.addBorder(windowActor);

        this.postProcessWindow(nodeWindow);

        // disable() lifts Forge's pins, and a screen lock can disable and
        // enable Forge (gnome-shell disables the extensions after one it
        // disables, such as one that does not run on the lock screen, and
        // enables them again): with tiling off no render pins them again.
        this._pinWithTilingOff(nodeWindow);

        this.timers.timeout(windowCreateKey(metaWindow), 200, () => {
          if (!Utils.isWindowAlive(metaWindow)) return;
          // Feature #462: Unmaximize other windows when new window tiled alongside.
          // Not at creation: a Wayland window has no title yet then, so it
          // would count as a window that floats.
          this.handleUnmaximizeForTiling(nodeWindow);
          this._unmaximizeOnceDrawn(metaWindow);
          this.renderTree("window-create", true);
        });

        // The new window is FLOAT until processFloats decides its mode. Once it
        // tiles it takes a fair share and the windows beside it keep their
        // proportions (forge-7m3, Tree.settle); a window that never tiles (a
        // dialog, forge-3hsv) takes none.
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
          // A closed window's deferred work must not run against it
          this.timers.clear(windowCreateKey(_metaWindow));
          // A drag of this window ends from Mutter's own unmanaged handler, which
          // runs after this one: let go of it here, so the end drops nothing.
          this.grab.gone(_metaWindow);
          Utils.resetWindowState(_metaWindow);
        }),
        metaWindow.connect("focus", (_metaWindowFocus) => {
          // The focus order _captureFocusRestore ranks by. Mutter emits focus on
          // every focus change, keyboard and hover alike, where it also updates the
          // workspace's MRU list. Monotonic time keeps the order across a re-enable.
          Utils.windowState(_metaWindowFocus).focusTime = GLib.get_monotonic_time();
          // Move's finish would take focus back to the window it moved
          this.timers.clear("move");
          this._scheduleOnce("focus-update", 220, () => {
            // forge-09kp: a click that focuses a window and starts dragging it
            // lands this event mid-grab; the drag's freeze holds (it also gates
            // the stacked/tabbed re-stack below).
            this.updateBorderLayout();
            this.updateDecorationLayout();
            // forge-d5mm: this no-ops on a falsy arg, so the focused node
            // must be resolved and passed — otherwise click/alt-tab/hover
            // focus never re-stacks a STACKED or raises a TABBED container.
            let focusNodeWindow = this.tree.findNode(this.focusMetaWindow);
            this.updateGroupFocus(focusNodeWindow);
            this.movePointerWith(focusNodeWindow);
          });
          let focusNodeWindow = this.tree.findNode(this.focusMetaWindow);
          if (focusNodeWindow) {
            // handle the attach node
            this.tree.attachNode = focusNodeWindow._parent;
            if (this.floatingWindow(focusNodeWindow)) {
              this._scheduleOnce("raise-float", 220, () => {
                // Raise the focused float above the tiled grid (and other
                // floats) instead of pinning dialogs always-on-top. Mutter
                // raises transient children with their parent, so a focused
                // window keeps its popup on top. Re-resolve focus live: the
                // callback runs later and focus may have moved on.
                // forge-5l9b: but never a float demoted under a fullscreen
                // window — raise() would undo the reconcile's lower() without
                // touching is_above(), so nothing would ever re-demote it.
                const fw = this.focusMetaWindow;
                const fwNode = fw ? this.tree.findNode(fw) : null;
                if (fwNode && this.floatingWindow(fwNode) && !this._pinDemoted(fwNode))
                  Utils.safeRaise(fw);
                this.renderTree("raise-float-queue");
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
        metaWindow.connect("notify::minimized", (_metaWindow) => {
          // forge-svmh: Mutter notifies every minimize and unminimize; the
          // shell's minimize and unminimize signals come only with the effect,
          // which it skips for a window not shown and during a workspace switch
          const minimized = _metaWindow.minimized;
          this._onMinimizeChange(minimized ? "minimize" : "unminimize", {
            hideBorders: minimized,
            metaWindow: _metaWindow,
          });
        }),
        metaWindow.connect("notify::above", () => {
          // forge-w7e (#469): a user pinning a tiled window "Always on Top"
          // should float it out of the tree, and unsetting returns it to tile.
          this._handleUserAboveChange(metaWindow);
        }),
        metaWindow.connect("notify::wm-class", (_metaWindow) => {
          // A class that lands late can make the window the desktop-icons
          // window (Utils.isDesktopWindow), which Forge does not manage
          if (!this._validWindow(_metaWindow)) {
            this._untrackWindow(_metaWindow);
            return;
          }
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
          // So can a title that lands late (Desktop Icons NG's "Desktop Icons N")
          if (!this._validWindow(_metaWindow)) {
            this._untrackWindow(_metaWindow);
            return;
          }
          // A window with no title yet floats by role (rules.js floatsByRole); with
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
          this._untrackWindow(_metaWindow);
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
    return Utils.inSkipList(this.ext.settings, settingKey, value);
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

  /**
   * A tracked window Forge no longer manages leaves the tree as a closed one
   * does, and its signals are released.
   * @param {ForgeMetaWindow} metaWindow
   */
  _untrackWindow(metaWindow) {
    // Drop Forge's float-always-on-top pin too: an above DESKTOP window
    // sits over every normal window, and nothing would unpin it later.
    this._liftForgePin(metaWindow, "untrack");
    const windowActor = metaWindow.get_compositor_private();
    this._releaseWindow(metaWindow);
    if (windowActor) this.windowDestroy(windowActor);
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

    // The desktop window (DESKTOP on X11, the NORMAL "gjs" desktop-icons
    // window on Wayland) is never tiled
    if (Utils.isDesktopWindow(metaWindow)) return false;

    const windowType = metaWindow.get_window_type();
    if (INVALID_WINDOW_TYPES.has(windowType)) return false;
    return VALID_WINDOW_TYPES.has(windowType);
  }

  windowDestroy(actor) {
    const nodeWindow = this.tree.findNodeByActor(actor);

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

      this.grab.gone(nodeWindow.nodeValue);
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

    // Once more when a burst of closes is over
    this.timers.timeout("window-destroy", 220, () => {
      this.renderTree("window-destroy", true);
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
   * A window closed in mid-drag closed where the drag had taken it.
   */
  _captureFocusRestore(closedNodeWindow) {
    const parent =
      (closedNodeWindow === this.grab.node && this._draggedTo()) || closedNodeWindow.parentNode;
    const workspaceNode = this.tree.findAncestor(parent, NODE_TYPES.WORKSPACE);
    // Windows in focus order, most recently focused first; a window never focused
    // sorts last. Mutter's own order (the workspace's MRU list) is reachable only
    // through get_tab_list, which asserts on a window that is unmanaging, as the
    // closing window is here; so the order is Forge's, stamped by the focus handler.
    const rank = (node) =>
      -((node.nodeValue && Utils.peekWindowState(node.nodeValue).focusTime) ?? -Infinity);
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
    if (this._monitorsChanging) return;
    if (this._validWindow(metaWindow)) {
      const { workspace, monitor } = this._homeOf(metaWindow);
      if (workspace === null) return;
      let existNodeWindow = this.tree.findNode(metaWindow);
      let metaMonWsNode = this.tree.monitorNode(workspace, monitor);
      // Mutter moves windows to a monitor that comes back before workareas-changed
      // tells of it, and a render in between would move them off it again
      if (!metaMonWsNode && monitor >= 0) {
        this.tree.addMissingMonitors();
        metaMonWsNode = this.tree.monitorNode(workspace, monitor);
      }
      if (existNodeWindow) {
        if (existNodeWindow.parentNode && metaMonWsNode) {
          // Uses the existing workspace, monitor that the metaWindow
          // belongs to.
          let containsWindow = metaMonWsNode.contains(existNodeWindow);
          if (!containsWindow) {
            this._rehomeWindowPreservingContainer(existNodeWindow, metaWindow, metaMonWsNode);

            // Ensure that the workspace tiling is honored
            if (this.isActiveWindowWorkspaceTiled(metaWindow)) {
              if (this.grab.op !== Meta.GrabOp.WINDOW_BASE) this.updateGroupFocus(existNodeWindow);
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
    const monitor = this.tree.findAncestorMonitor(existNodeWindow);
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
    // Siblings going to the same place move together and keep their proportions
    // (GNOME inserting a workspace shifts whole layouts). Arrivals that join
    // windows living on the destination get a fair share of it instead: the
    // percent they carry was a share of the source. Every window living there
    // that tiles or will tile counts: one that floats because the destination
    // does not tile keeps its share, while a float of its own (a dialog, a rule)
    // has none. A window or container that does not tile there yet (it floated
    // on its old workspace, or the destination does not tile) drops that
    // percent and gets its share from processFloats when it tiles (forge-4bgx).
    // Windows still on the
    // destination node but on their way out (the next shifted workspace) don't
    // count.
    const tiles = (node) =>
      node
        .getNodeByType(NODE_TYPES.WINDOW)
        .some((windowNode) => !this.isFloatingExempt(windowNode.nodeValue));
    const joining = destNode.childNodes.some(
      (node) => this._containerFullyMigrates(node, metaWindow) && tiles(node)
    );

    const takeLayout = () => {
      destNode.layout = monitor.layout;
      destNode.splitLayout = monitor.splitLayout;
      destNode.splitChosenFor = monitor.splitChosenFor;
      destNode.lastTabFocus = monitor.lastTabFocus;
    };

    // A monitor's whole layout moving into an empty node on the same monitor is
    // the workspace itself moving (GNOME inserting a workspace, sticky windows
    // following a switch), so it keeps its layout, as an i3 workspace does
    // (forge-u1x4). So does one that Mutter takes to another monitor when the monitors
    // change, unless it joins windows there, if only minimized ones. Any other move to
    // another monitor keeps that monitor's own layout.
    if (
      sourceFullyMigrates &&
      sourceParent.nodeType === NODE_TYPES.MONITOR &&
      (this._monitorsChanging ? !joining : sourceParent.monitorIndex === destNode.monitorIndex) &&
      this.tree._shareHolders(sourceParent.childNodes).length > 0 &&
      this.tree._shareHolders(destNode.childNodes).length === 0
    ) {
      takeLayout();
      // From the monitor it was lent to, it mostly goes back home
      destNode.lentLayout =
        this._monitorsChanging && !monitor.lentLayout ? sourceParent.layout : null;
    }
    // The lender is back and takes only some of the windows: its layout goes with them,
    // unless the user has given the monitor another since
    const returns =
      this._monitorsChanging &&
      !sourceFullyMigrates &&
      !joining &&
      !!monitor?.lentLayout &&
      monitor.lentLayout === monitor.layout;
    if (returns) takeLayout();
    const arriving = sourceParent.childNodes.filter(
      (node) =>
        sourceFullyMigrates || node === nodeToMove || this._containerFullyMigrates(node, metaWindow)
    );
    this.tree.rehome(arriving, destNode, joining);
    // The layout of a monitor left without tiles may be one lent to it while another was gone
    if (returns || (this._monitorsChanging && monitor && !monitor.childNodes.some(tiles))) {
      monitor.layout = this.determineSplitLayoutForRect(monitor.rect);
      monitor.lentLayout = null;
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
    if (this.timers.has("window-home-reconcile")) return;
    this.timers.idle("window-home-reconcile", GLib.PRIORITY_DEFAULT, () => {
      // Released first, so a workspace-changed this pass causes queues another
      this.timers.clear("window-home-reconcile");
      this._reconcileWindowHomes();
      this.trackCurrentMonWs();
      this.renderTree("workspace-changed-reconcile");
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
      const metaWindow = wNode.nodeValue;
      const ws = Utils.isWindowAlive(metaWindow) ? this._homeOf(metaWindow).workspace : null;
      // The root's children are in workspace index order
      const from = this.tree.findParent(wNode, NODE_TYPES.WORKSPACE)?.index ?? -1;
      return { from, up: ws ? ws.index() > from : false };
    };
    const windowNodes = this.tree
      .getNodeByType(NODE_TYPES.WINDOW)
      .map((wNode) => ({ wNode, ...shift(wNode) }))
      .sort((a, b) => (a.up === b.up ? (a.up ? b.from - a.from : a.from - b.from) : a.up ? -1 : 1))
      .map(({ wNode }) => wNode);
    for (const wNode of windowNodes) this.rehomeToLiveLocation(wNode);
  }

  /**
   * forge-6pe / forge-ojew: Re-home a single window node to the monitor node that
   * matches its Meta.Window's live (monitor, workspace), a dragged tile's at the
   * drag's begin (_homeOf), preserving an intact sub-tree. No-op when the window is
   * invalid, has no workspace, the destination node doesn't exist, or it already
   * lives there. Shared by the settled idle reconcile, the synchronous
   * workspace-removed rehome and a drag that lets go.
   *
   * @param {Node} wNode - The tracked window node to re-home.
   */
  rehomeToLiveLocation(wNode) {
    const metaWindow = wNode.nodeValue;
    // forge-c2yp: a finalized wrapper (missed-actor-destroy race) throws on the
    // first property read; _validWindow's get_wm_class() would abort the whole
    // workspace-removed handler. Skip dead nodes — the render prune collects them.
    if (!Utils.isWindowAlive(metaWindow)) return;
    if (!this._validWindow(metaWindow)) return;
    const { workspace, monitor } = this._homeOf(metaWindow);
    if (!workspace) return;
    const destNode = this.tree.monitorNode(workspace, monitor);
    if (!destNode || destNode.contains(wNode)) return;
    this._rehomeWindowPreservingContainer(wNode, metaWindow, destNode);
  }

  /**
   * Move sticky windows under the active workspace's monitor nodes. Under
   * workspaces-only-on-primary every window on a non-primary monitor is sticky:
   * get_workspace() follows the active workspace, but no workspace-changed fires
   * on a switch. A monitor whose whole layout moves into an empty node keeps its
   * split. Other windows are left to the coalesced idle reconcile (forge-6pe). User-pinned windows are sticky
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
      if (!Utils.isWindowAlive(metaWindow)) continue;
      // A dragged tile goes along when its home is such a monitor (_homeOf)
      if (!metaWindow.is_on_all_workspaces() && wNode !== this.tree.dragged) continue;
      this.rehomeToLiveLocation(wNode);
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
   * @param {Node} wsNode - The node of the workspace about to be removed.
   */
  _rehomeWorkspaceWindowsBeforeRemoval(wsNode) {
    // Snapshot: rehoming mutates the tree (moves nodes out of this subtree).
    const windowNodes = [...wsNode.getNodeByType(NODE_TYPES.WINDOW)];
    for (const wNode of windowNodes) {
      // forge-c2yp: never let one node abort the caller — removeWorkspace MUST
      // still run, or the tree keeps a node for a workspace that is gone.
      try {
        this.rehomeToLiveLocation(wNode);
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
    const dest = this._homeOf(metaWindow);
    if (!dest.workspace) return false;
    const windowNodes = node.getNodeByType(NODE_TYPES.WINDOW);
    if (!windowNodes || windowNodes.length === 0) return false;
    return windowNodes.every((wn) => {
      const mw = wn.nodeValue;
      // forge-c2yp: a finalized sibling throws when get_workspace() is CALLED, so
      // the method-exists truthiness check isn't enough — probe real liveness.
      if (!Utils.isWindowAlive(mw)) return false;
      const home = this._homeOf(mw);
      return home.workspace === dest.workspace && home.monitor === dest.monitor;
    });
  }

  /**
   * Where the tree takes a window to live: where Mutter has it, or, for a tile
   * being dragged, where it would be without the drag (Grab.home). Every decision
   * about where a window goes asks this, so a drag that Escape ends leaves the tree
   * as the same events without it would.
   * @param {Meta.Window} metaWindow
   * @returns {{workspace: Meta.Workspace | null, monitor: number}}
   */
  _homeOf(metaWindow) {
    const home = this.grab.window === metaWindow ? this.grab.home : null;
    if (!home) return { workspace: metaWindow.get_workspace(), monitor: metaWindow.get_monitor() };
    // The active workspace is the home of a tile that was on all of them, and of one
    // whose own is removed. The window itself comes along only after the switch is told
    // (meta_workspace_activate_with_focus).
    const kept = this.tree.workspaceManager.liveWorkspaces().find((ws) => ws === home.workspace);
    const workspace = kept ?? global.workspace_manager.get_active_workspace();
    // Its monitor is the one its node is in, unless that was unplugged in mid-drag
    const monitor = this._monitorIndexOfNode(this.grab.node);
    const plugged = monitor < global.display.get_n_monitors();
    return { workspace, monitor: plugged ? monitor : metaWindow.get_monitor() };
  }

  /**
   * The monitor node a drag has taken its window to, when that is not the one the
   * window's place in the tree is in; else null.
   * @returns {Node | null}
   */
  _draggedTo() {
    const { home, node } = this.grab;
    const metaWindow = home && node?.nodeValue;
    const workspace = Utils.isWindowAlive(metaWindow) ? metaWindow.get_workspace() : null;
    if (!workspace) return null;
    const monitor = this.tree.monitorNode(workspace, metaWindow.get_monitor());
    return monitor && !monitor.contains(node) ? monitor : null;
  }

  /**
   * A window moved or changed size: the grab's motion when the grab holds it,
   * focused or not (forge-dqo3); otherwise a render, and the borders follow.
   */
  updateMetaPositionSize(_metaWindow, from) {
    if (!this.ext.settings) return;
    const changedNode = this.findNodeWindow(_metaWindow);
    // While a tile is dragged any window's move can put another tile under a
    // pointer that keeps still, so it looks for its drop target again
    const moved = this.grab.holds(changedNode) || this.grab.freezesRender;
    if (moved && this.ext.settings.get_boolean("tiling-mode-enabled")) {
      this.grab.motion(from);
      this.updateBorderLayout();
      this.updateDecorationLayout();
      return;
    }

    let focusMetaWindow = this.focusMetaWindow;
    let focusNodeWindow = focusMetaWindow ? this.findNodeWindow(focusMetaWindow) : null;
    if (!focusNodeWindow) {
      if (this._isOffItsTile(changedNode)) this.renderTree(from);
      return;
    }

    // Bug #461 (forge-9yo): GNOME's native edge-snap/maximize on a tiled window
    // leaves it desynced from its tree slot. Re-assert tiling on the *changed*
    // window (not necessarily the focused one) before the regular render gate.
    if (this._shouldRejectExternalMaximize(changedNode, _metaWindow)) {
      this._unmaximizeOnceDrawn(_metaWindow);
      this.renderTree(from);
    } else if (Compat.isNotMaximized(focusMetaWindow) || this._isOffItsTile(changedNode)) {
      this.renderTree(from);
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
    if (!node || node.mode !== WINDOW_MODES.TILE || node === this.tree.dragged) return false;
    const metaWindow = /** @type {ForgeMetaWindow} */ (node.nodeValue);
    const requested = Utils.peekWindowState(metaWindow).requestedRect;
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
    if (!node || node.mode !== WINDOW_MODES.TILE || node === this.tree.dragged) return false;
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
   *   maximized (the record's maximizedOnSingle, cleared by move()) is not kept, so the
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
    if (!node || node.mode !== WINDOW_MODES.TILE || node === this.tree.dragged) return false;
    const metaWindow = node.nodeValue;
    if (!metaWindow) return false;
    if (metaWindow.is_fullscreen && metaWindow.is_fullscreen()) return false;
    if (Compat.getMaximizeFlags(metaWindow) === 0) return false;
    const monitor = this.tree.findAncestorMonitor(node);
    const tiled = this._tiledWindowsOnMonitor(monitor);
    if (tiled.length === 1) {
      return !Utils.peekWindowState(metaWindow).maximizedOnSingle || this._maximizesOnSingle();
    }
    if (metaWindow.firstRender || !Compat.isMaximized(metaWindow)) return false;
    const focusMetaWindow = this.focusMetaWindow;
    return !tiled.some((t) => t !== node && t.nodeValue === focusMetaWindow);
  }

  updateDecorationLayout() {
    return this.decorationManager.updateDecorationLayout();
  }

  // Dispatch a GSettings "changed" signal. Extracted from the connect() closure so
  // the routing is unit-testable (the mock settings object emits no signals).
  _onSettingsChanged(settingName) {
    const settings = this.ext.settings;
    if (!settings) return;
    SETTING_EFFECTS[settingName]?.(this, settingName, settings);
  }

  /**
   * forge-4yl: the handler for a window's notify::minimized. A tile that
   * minimizes gives up its share, as a window a rule floats does, and takes one
   * when it unminimizes (forge-dm2a). Both re-render, through a grab's freeze.
   * Minimize also hides borders.
   * @param {string} reason
   * @param {{hideBorders?: boolean, metaWindow?: Meta.Window | null}} [opts]
   */
  _onMinimizeChange(reason, { hideBorders = false, metaWindow = null } = {}) {
    if (hideBorders) this.hideWindowBorders();
    if (metaWindow?.minimized) this.grab.untiled(metaWindow);
    // forge-43zk: the window the signal is about, not whatever holds the display
    // focus — a background (un)minimize (dock, self-minimize, wmctrl) would
    // otherwise change the focused container's shares.
    let changedNodeWindow = this.tree.findNode(metaWindow || this.focusMetaWindow);
    // A tile that minimizes gives its share up; one that unminimizes takes one
    if (changedNodeWindow) this.tree.settle(changedNodeWindow.parentNode);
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

  /**
   * Execute a drop operation, modifying the tree structure.
   *
   * The window leaves first, so what it leaves is settled (a container it empties
   * is gone, a group of one tab is a split again) before it lands and the drop
   * picks the layout there (forge-dq36). The place it lands is read after that,
   * from the tile it was dropped on: the detach may have flattened the tile's
   * container into its parent.
   *
   * @param {Object} focusNodeWindow - The window node being dragged
   * @param {Object} operation - The drop operation object from _buildDropOperation
   * @param {Object} tile - The target window node under the pointer
   * @param {Object} ctx - The drop context (its centerLayout)
   */
  _executeDropOperation(focusNodeWindow, operation, tile, ctx) {
    if (operation.isSwap) {
      // The dragged window is the one that moves, so it goes first: swapPairs
      // focuses its first node (i3 keeps focus on the moved window).
      this.tree.swapPairs(focusNodeWindow, tile);
      this.renderTree("drag-swap");
      return;
    }
    const into = operation.joins ? tile.parentNode : null;
    if (this.tree.detach(focusNodeWindow, into) === null) return;

    const position = operation.isBefore ? POSITION.BEFORE : POSITION.AFTER;
    if (operation.joins) {
      this.tree.attach(focusNodeWindow, tile.parentNode, null, position);
    } else if (operation.isCenter) {
      this._dropInNewGroup(focusNodeWindow, tile, LAYOUT_TYPES[ctx.centerLayout.toUpperCase()]);
    } else {
      this._dropBeside(focusNodeWindow, tile, operation.isHorizontal, position);
    }
    // A split a center drop made a group, in a group of only it, is the
    // outer group (forge-90vk)
    this.tree.flattenChains(focusNodeWindow.parentNode);
    // The next window opens beside the dropped one, which has focus
    this.tree.attachNode = focusNodeWindow;
  }

  /** A center drop on a tile of a split: its container becomes a group, a monitor keeps its split */
  _dropInNewGroup(node, tile, layout) {
    let group = tile.parentNode;
    if (group.isMonitor()) {
      group = this.tree.split(tile, ORIENTATION_TYPES.VERTICAL, true);
      group.setGroupLayout(layout, false);
    } else if (!group.isStackedOrTabbed()) {
      group.layout = layout;
    }
    this.tree.attach(node, group);
  }

  /**
   * An edge drop: on that edge of the tile, or of the whole group the tile is in,
   * in a split of the edge's direction. That is the one it is in, or, when it is
   * alone there, that one turned, or a new one around it.
   */
  _dropBeside(node, tile, isHorizontal, position) {
    const layout = isHorizontal ? LAYOUT_TYPES.HSPLIT : LAYOUT_TYPES.VSPLIT;
    const group = tile.parentNode;
    const anchor = group.isCon() && group.isStackedOrTabbed() ? group : tile;
    let container = anchor.parentNode;
    if (container.childNodes.length === 1 && !container.isStackedOrTabbed()) {
      container.layout = layout;
    } else if (container.layout !== layout) {
      const orientation = isHorizontal ? ORIENTATION_TYPES.HORIZONTAL : ORIENTATION_TYPES.VERTICAL;
      container = this.tree.split(anchor, orientation, true);
    }
    this.tree.attach(node, container, anchor, position);
  }

  /**
   * Show the drop preview hint for a drag operation.
   *
   * @param {Object} focusNodeWindow - The window node being dragged
   * @param {Object} operation - The drop operation object with previewRect and previewClass
   */
  _showDropPreview(focusNodeWindow, operation) {
    const previewHint = this.grab.preview;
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
   * Where a drop in this zone of the target lands, for the preview and the drop.
   *
   * @param {string} zone - DROP_ZONES value
   * @param {Object} ctx - Context object containing:
   *   - parentNodeTarget: parent container of target
   *   - centerLayout: string, what a center drop does (_centerDrop)
   *   - previewRegions: regions for preview display
   *   - targetRect: the target's frame
   * @returns {Object} isSwap: trade places; joins: into the target's group;
   *   else a center drop makes a group and an edge drop lands on that edge
   */
  _buildDropOperation(zone, ctx) {
    const { parentNodeTarget: parent, centerLayout, previewRegions, targetRect } = ctx;
    const isCenter = zone === DROP_ZONES.CENTER;
    const base = {
      isCenter,
      isHorizontal: isHorizontalZone(zone),
      isBefore: isBeforeZone(zone),
      isSwap: isCenter && centerLayout === "swap",
    };
    // Outside a group is around it, and there is no place around a monitor
    const joins = !base.isSwap && parent.isStackedOrTabbed() && (isCenter || parent.isMonitor());
    if (joins) {
      const kind = parent.isStacked() ? "stacked" : "tabbed";
      const previewClass = `window-tilepreview-${kind}`;
      return { ...base, joins, previewRect: targetRect, previewClass };
    }
    if (isCenter) {
      // A center drop makes the target's container a group; one the render has not
      // laid out yet has no rect
      const whole = !base.isSwap && parent.isCon() && parent.rect;
      const previewRect = whole ? this.tree.processGap(parent) : targetRect;
      return { ...base, previewRect, previewClass: `window-tilepreview-${centerLayout}` };
    }
    const previewRect = previewRegions[zone.toLowerCase()];
    return { ...base, previewRect, previewClass: "window-tilepreview-tiled" };
  }

  /**
   * Handle previewing and applying where a drag-drop window is going to be tiled.
   * Refactored to use helper methods for clarity and DRY principles.
   * @returns {boolean} whether it dropped the window
   */
  moveWindowToPointer(focusNodeWindow, preview = false) {
    // Early exits
    const grab = this.grab;
    if (!focusNodeWindow || grab.state !== GRAB_STATES.MOVE_TILE || !grab.holds(focusNodeWindow))
      return false;

    const settings = this.ext.settings;
    if (!settings) return false;

    const nodeWinAtPointer = grab.target;
    if (!nodeWinAtPointer) return false;

    // Bug #328 fix: Validate node structure before accessing.
    // forge-o09u: the target is the last motion's; a fast Wayland
    // close can finalize its wrapper before the drop, so probe liveness before
    // get_frame_rect() below (mirrors the preview path, forge-xom3).
    if (
      !nodeWinAtPointer.nodeValue ||
      !nodeWinAtPointer.parentNode ||
      !Utils.isWindowAlive(nodeWinAtPointer.nodeValue)
    ) {
      Logger.warn("moveWindowToPointer: invalid nodeWinAtPointer structure");
      return false;
    }

    // A drop lands beside or around a tile. The target was a tile when the drag
    // found it (sortedWindows), but it can float before the drop (a dialog, a
    // float toggle mid-drag): the drop takes the dragged window out first, and
    // with no place to land it the window would be lost from the tree.
    if (!nodeWinAtPointer.isTile()) {
      if (preview) this._showDropPreview(focusNodeWindow, null);
      return false;
    }

    const parentNodeTarget = nodeWinAtPointer.parentNode;
    if (!parentNodeTarget.childNodes || !Array.isArray(parentNodeTarget.childNodes)) {
      Logger.warn("moveWindowToPointer: invalid parent structure");
      return false;
    }

    // Calculate regions and detect zone
    const targetRect = nodeWinAtPointer.nodeValue.get_frame_rect();
    const hoverRegions = Arrange.dropRegions(targetRect, 0.3);
    const zone = Arrange.dropZone(hoverRegions, this.getDragPointer(focusNodeWindow));
    // forge-162k: where the drop lands on the target, or that it lands nowhere
    if (!preview) {
      const targetClass = nodeWinAtPointer.nodeValue.get_wm_class();
      Logger.debug(`drop: zone ${zone} of ${targetClass} in a ${parentNodeTarget.layout} parent`);
    }
    if (zone === DROP_ZONES.NONE) return false;

    // On the middle of its own group: the shown tab, dragged a little, is over the tab
    // that was hidden behind it (forge-9dem). An edge takes it out.
    if (
      zone === DROP_ZONES.CENTER &&
      parentNodeTarget === focusNodeWindow.parentNode &&
      parentNodeTarget.isStackedOrTabbed()
    ) {
      if (preview) this._showDropPreview(focusNodeWindow, null);
      return false;
    }

    // Build context for operation
    const ctx = {
      parentNodeTarget,
      centerLayout: this._centerDrop(),
      previewRegions: Arrange.dropRegions(targetRect, 0.5),
      targetRect,
    };

    const operation = this._buildDropOperation(zone, ctx);

    // Execute or preview
    if (preview) {
      this._showDropPreview(focusNodeWindow, operation);
    } else {
      this._executeDropOperation(focusNodeWindow, operation, nodeWinAtPointer, ctx);
    }
    return !preview;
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
    const start = this.grab.startPointer;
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
      // The frame's far edge is the next tile's, so the pointer is in a zone
      if (!Arrange.frameHolds(w.get_frame_rect(), pointer)) continue;
      // A closed window can be alive and in the list still, without a node (forge-xtpk)
      const node = this.tree.getNodeByValue(w);
      if (node) return node;
    }

    return null;
  }

  _handleGrabOpBegin(_display, metaWindow, grabOp) {
    this.grab.begin(metaWindow, grabOp);
  }

  _handleGrabOpEnd(_display, _metaWindow, grabOp) {
    this.grab.end(grabOp);
  }

  allowDragDropTile() {
    const kbd = this.kbd;
    if (!kbd) return false;
    return kbd.allowDragDropTile();
  }

  /**
   * Turn the resized window's size into percents of it and its resize pair.
   * `requestedRect` (without gaps) is the size a keyboard resize asks for; a
   * pointer resize reads the window's frame. Returns whether any percent changed.
   */
  _handleResizing(nodeWindow, requestedRect = null) {
    let changed = false;
    if (!nodeWindow || nodeWindow.isFloat()) return changed;
    // normalize the rect without gaps
    const currentRect =
      requestedRect ??
      Utils.removeGapOnRect(nodeWindow.nodeValue.get_frame_rect(), this.calculateGaps(nodeWindow));
    // A corner resizes each axis in its own split
    for (const grabOp of Utils.decomposeGrabOp(this.grab.op)) {
      if (this._resizeEdge(nodeWindow, currentRect, grabOp)) changed = true;
    }
    // Reposition the resized window to prevent "traveling" during resize (a keyboard
    // resize places the window itself)
    if (!requestedRect) this._repositionDuringResize(nodeWindow);
    return changed;
  }

  /**
   * Move the edge of `nodeWindow` that `grabOp` drags: its resize pair gives up
   * what the window's side of the edge takes. That side is the window, or the
   * container holding it in the split along the edge: a tab's group (Bug #497),
   * a container across the split. It starts from its slot at the first event and
   * takes what the window grew since the begin, so an app that does not fill
   * its slot, and the several size-changed events X11 sends a step (forge-yz41),
   * move nothing by themselves. Returns whether any percent changed.
   */
  _resizeEdge(nodeWindow, currentRect, grabOp) {
    const direction = Utils.directionFromGrab(grabOp);
    if (direction === undefined) return false; // a keyboard resize with no edge picked yet
    const pair = this._resizePairFor(nodeWindow, direction);
    if (!pair || !this.grab.initRect) return false;
    const path = this._pathTo(pair.parentNode, nodeWindow);
    const [[parent, holder]] = path;
    if (!parent.rect) return false; // not laid out yet

    const orientation = Utils.orientationFromGrab(grabOp);
    const sizeKey = orientation === ORIENTATION_TYPES.HORIZONTAL ? "width" : "height";
    // A window that opened, closed or (un)minimized since the first event: go on
    // from the layout as it is now
    if (!this._startSlotsFill(path, sizeKey)) {
      this.grab.restartResize(currentRect);
      if (!this._startSlotsFill(path, sizeKey)) return false; // not laid out yet
    }
    const startWin = this.grab.initRect;
    const slot = (node) => this.grab.pairInitRect(node)[sizeKey];
    const holderSize = slot(holder);
    const pairSize = slot(pair);
    const size = this._clampPairSize(
      holder,
      pair,
      holderSize,
      pairSize,
      holderSize + currentRect[sizeKey] - startWin[sizeKey],
      orientation,
      this._pathMinSize(nodeWindow, holder, sizeKey, orientation)
    );
    // Bug #305 fix: every tile's share, so 3+ siblings do not drift. Each from its
    // slot: a minimum size can give a tile another slot than its share asks for
    const tiles = this.tree.getTiledChildren(parent.childNodes);
    const total = slot(parent);
    this.grab.resizes(parent, new Map(tiles.map((tile) => [tile, slot(tile)])));
    const shares = new Map(tiles.map((tile) => [tile, slot(tile) / total]));
    shares.set(holder, size / total);
    shares.set(pair, (holderSize + pairSize - size) / total);
    this.tree.setShares(parent, shares);
    this._resizeSharesAlongPath(nodeWindow, holder, size, sizeKey);
    return true;
  }

  /**
   * New size (px) of `first` after a resize that asks for `requested`: the pair
   * keeps its combined size and neither node goes below its minimum size
   * (forge-ext/forge#546). Without this, a resize keeps moving percents after the
   * neighbour stopped shrinking, pushing it off-screen or under the resized window.
   * A window keeps Arrange.MIN_TILE inside its gaps (Tree._resizeFloor).
   * When both minimums can't fit, only a change that leaves neither node further
   * below its minimum than it already is goes through.
   */
  _clampPairSize(first, second, firstSize, secondSize, requested, orientation, minFirst = 0) {
    return Arrange.clampPairSize(
      firstSize,
      secondSize,
      requested,
      Math.max(minFirst, this.tree._resizeFloor(first, orientation)),
      this.tree._resizeFloor(second, orientation)
    );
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

  /**
   * Whether the slots a resize starts from (Grab.pairInitRect) still fill each
   * split on `path`, with the tiles it has now. If not, shares written from them
   * would not sum to 1, and settling would take from every tile at every event
   * (forge-ygfi). Nor may the split the edge is in have another size, which no
   * resize in it gives it: a pixel of the pointer would no longer be a pixel there.
   */
  _startSlotsFill(path, sizeKey) {
    const size = (node) => this.grab.pairInitRect(node)[sizeKey];
    const [[parent]] = path;
    if (size(parent) !== parent.rect[sizeKey]) return false;
    return path.every(([node]) => {
      if (!this._splitsAlong(node, sizeKey)) return true;
      const tiles = this.tree.getTiledChildren(node.childNodes);
      return Math.abs(tiles.reduce((sum, tile) => sum + size(tile), 0) - size(node)) < 1;
    });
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
   * slots the resize started from, like the resize pair's (forge-12f).
   */
  _resizeSharesAlongPath(focusNodeWindow, first, firstSize, sizeKey) {
    let size = firstSize;
    for (const [node, child] of this._pathTo(first, focusNodeWindow)) {
      const nodeInit = this.grab.pairInitRect(node);
      const childInit = this.grab.pairInitRect(child);
      if (!nodeInit?.[sizeKey] || !childInit?.[sizeKey]) return;
      // Off the split axis the child keeps what the container takes from it (tab headers)
      let childSize = size - (nodeInit[sizeKey] - childInit[sizeKey]);
      if (this._splitsAlong(node, sizeKey)) {
        const children = this.tree.getTiledChildren(node.childNodes);
        const inits = children.map((c) => this.grab.pairInitRect(c));
        if (inits.some((r) => !r?.[sizeKey])) return;
        const kept = Arrange.sharesKeepingSiblings(
          inits.map((r) => r[sizeKey]),
          children.indexOf(child),
          size
        );
        childSize = kept.childSize;
        this.grab.resizes(node, new Map(children.map((c, i) => [c, inits[i][sizeKey]])));
        this.tree.setShares(node, new Map(children.map((c, i) => [c, kept.shares[i]])));
      }
      size = childSize;
    }
  }

  /**
   * The smallest size `first` can shrink to when, as in _resizeSharesAlongPath,
   * only the children on the way to the resized window change size in the
   * containers split in the resize direction. A window whose app refused the slot
   * of an earlier key press (_refusedSlot) shrinks no further.
   */
  _pathMinSize(focusNodeWindow, first, sizeKey, orientation) {
    const firstInit = this.grab.pairInitRect(first);
    if (!firstInit?.[sizeKey]) return 0;
    if (this._refusedSlot(focusNodeWindow, sizeKey)) return firstInit[sizeKey];
    const levels = [];
    for (const [node, child] of this._pathTo(first, focusNodeWindow)) {
      const childInit = this.grab.pairInitRect(child);
      if (!this._splitsAlong(node, sizeKey) || !childInit?.[sizeKey]) continue;
      levels.push({
        size: childInit[sizeKey],
        min: this.tree._resizeFloor(child, orientation),
      });
    }
    return Arrange.pathMinSize(firstInit[sizeKey], levels);
  }

  /**
   * Whether a keyboard resize begins with the window larger than its slot, though
   * the app has had time to draw (Grab.drawn): where Mutter does not tell minimum
   * sizes, that is what shows the slot is below the app's (forge-bm4y). A pointer
   * resize needs no such check: it takes what the frame changes by, and the frame
   * stops at the minimum.
   */
  _refusedSlot(nodeWindow, sizeKey) {
    const { state, startFrame, drawn } = this.grab;
    const { renderRect } = nodeWindow;
    if (state !== GRAB_STATES.KEY_RESIZE || !startFrame || !renderRect) return false;
    if (!drawn || Compat.readsMinSize()) return false;
    // By the place inside the slot: not every tile has gaps (Tree.processGap). move()
    // rounds what it asks for to the display's scale (Arrange.alignToScale)
    return startFrame[sizeKey] > renderRect[sizeKey] + Utils.dpi();
  }

  /** Put the focused window's borders back just above it (and so below its menus). */
  _restackBorders() {
    const metaWindow = this.focusMetaWindow;
    if (!Utils.isWindowAlive(metaWindow) || !global.window_group) return;
    const windowActor = metaWindow.get_compositor_private();
    if (windowActor) this.decorationManager.restackBorders(windowActor);
  }

  /**
   * Repositions the resized window during resize to prevent "traveling".
   * Uses initRect as reference to calculate correct position based on which
   * edge is being dragged.
   */
  _repositionDuringResize(focusNodeWindow) {
    const initRect = this.grab.initRect;
    if (!focusNodeWindow || !initRect) return;

    const metaWindow = focusNodeWindow.nodeValue;
    if (!metaWindow) return;

    const frameRect = metaWindow.get_frame_rect();
    const gaps = this.calculateGaps(focusNodeWindow);

    let grabOps = Utils.decomposeGrabOp(this.grab.op);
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

  /**
   * What the float rules read of `metaWindow` (rules.js WindowFacts): the one
   * place they are read, so a new reason to float is a new fact here and a
   * step in rules.js, never a test of the window in the window manager.
   */
  _windowFacts(metaWindow) {
    const windowType = metaWindow.get_window_type();
    return {
      wmClass: metaWindow.get_wm_class(),
      title: metaWindow.get_title(),
      id: metaWindow.get_id(),
      dialog: windowType === Meta.WindowType.DIALOG || windowType === Meta.WindowType.MODAL_DIALOG,
      transient: metaWindow.get_transient_for() !== null,
      // Bug #469 (forge-w7e): a window the user pins "Always on Top" floats.
      // forge-5k24: not Forge's float-always-on-top pin, or it keeps the float
      // floating after the reason Forge floated it goes away.
      above: metaWindow.is_above() && Utils.peekWindowState(metaWindow).pin === PIN.NONE,
      // forge-yyum meant a window the user pins "Always on Visible Workspace"
      // to float, but is_always_on_all_workspaces() is Mutter's always_sticky
      // (DOCK, DESKTOP, override-redirect), not that pin (forge-q5dk).
      // forge-16ms: nor is it the effective sticky state Mutter gives every
      // window on a non-primary monitor under workspaces-only-on-primary=true.
      sticky: Compat.isAlwaysOnAllWorkspaces(metaWindow),
      fixedSize: Compat.isFixedSize(metaWindow),
    };
  }

  isFloatingExempt(metaWindow) {
    return this._floatDecision(metaWindow).exempt;
  }

  /**
   * Whether `metaWindow` floats, which step of the decision settled it, and the
   * rules that matched it (rules.js floatDecision). isFloatingExempt is the
   * boolean; the diagnostics snapshot reports all three, so it shows the same
   * decision Forge acts on. App-specific float rules (Steam #271, Blender #260,
   * Firefox PIP #383) live in config/windows.json, not here (forge-khb).
   * @returns {{exempt: boolean, reason: string, matchedRules: object[]}}
   */
  _floatDecision(metaWindow) {
    if (!metaWindow) return { exempt: true, reason: "no-window", matchedRules: [] };
    return floatDecision(this._windowFacts(metaWindow), this.windowProps.overrides);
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
        forgePin: Utils.peekWindowState(metaWindow).pin,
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
      } else if (node.isWorkspace()) {
        // Display names, by index as Mutter numbers them now; nothing looks them up
        // eslint-disable-next-line no-restricted-syntax
        out.id = `ws${node.index}`;
      } else if (node.isMonitor()) {
        // eslint-disable-next-line no-restricted-syntax
        out.id = `mo${node.monitorIndex}ws${node.parentNode.index}`;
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

  /** What a center drop does: "swap", "stacked", or "tabbed", the default, for any other value. */
  _centerDrop() {
    const value = this.ext.settings?.get_string("dnd-center-layout")?.toLowerCase();
    return value === "swap" || value === "stacked" ? value : "tabbed";
  }

  /** The WORKSPACE node of the active workspace, or null. */
  get currentWsNode() {
    return this.tree.workspaceNode(global.display.get_workspace_manager().get_active_workspace());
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
      this.tree.setMode(w, WINDOW_MODES.FLOAT, { pin: false });
    });
  }

  unfloatAllWindows() {
    this.tree.getNodeByType(NODE_TYPES.WINDOW).forEach((w) => {
      if (!w.prevFloat) {
        // The setter lifts Forge's float pin. The render that follows prunes
        // a finalized window, whose is_above() would throw.
        if (Utils.isWindowAlive(w.nodeValue)) this.tree.setMode(w, WINDOW_MODES.TILE);
      } else {
        // Reset the float marker
        w.prevFloat = false;
      }
    });
  }
}
