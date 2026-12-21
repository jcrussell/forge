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
import GObject from "gi://GObject";
import Meta from "gi://Meta";
import Shell from "gi://Shell";
import St from "gi://St";

// Shared state
import { Logger } from "../shared/logger.js";
import { production } from "../shared/settings.js";

// App imports
import { createEnum } from "./enum.js";
import * as Compat from "./compat.js";
import { PIN } from "./pin.js";
import * as Utils from "./utils.js";
import * as Window from "./window.js";
import { MonitorManager } from "./monitor.js";
import { WorkspaceManager } from "./workspace.js";

/**
 * A container decoration actor (St.BoxLayout) tagged with Forge's tree bookkeeping:
 * `type` marks it as a forge decoration and `parentNode` links back to its Node.
 * @typedef {St.BoxLayout & { type?: string, parentNode?: Node, orientation?: Clutter.Orientation }} ForgeContainerActor
 */

export const NODE_TYPES = createEnum([
  "ROOT",
  "MONITOR", //Output in i3
  "CON", //Container in i3
  "WINDOW",
  "WORKSPACE",
]);

export const LAYOUT_TYPES = createEnum(["STACKED", "TABBED", "ROOT", "HSPLIT", "VSPLIT", "PRESET"]);

export const ORIENTATION_TYPES = createEnum(["NONE", "HORIZONTAL", "VERTICAL"]);

export const POSITION = createEnum(["BEFORE", "AFTER", "UNKNOWN"]);

// Tuning factor for the stacked/tabbed decoration placement (forge-u8ni): it
// divides the border+gap contribution into the width and x adjustments, and
// doubles as the flat y-offset that lifts the header strip over the bordered
// content. Empirically tuned to keep the strip aligned with the content below.
const DECORATION_ADJUST_FACTOR = 4;

// How far the shares of a split's tiles may sum from 1: a resize writes the
// pair it moves from pixel sizes, so its sum is off by a rounding error, and
// rescaling every sibling for that would move edges the user did not touch.
// The layout scales the shares to the space anyway.
const SHARE_EPSILON = 1e-3;

/**
 * The Node data representation of the following elements in the user's display:
 *
 * Monitor,
 * Window,
 * Container (generic),
 * Workspace
 *
 */
export class Node extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  /** @type {St.Bin} backing actor for MONITOR/WORKSPACE nodes (assigned post-construction) */
  actorBin;
  /** @type {import('gi://Gio').default.Settings} shared extension settings, threaded onto CON/ROOT nodes */
  settings;
  /** @type {Meta.Window | null} the window a stacked/tabbed group shows: the last one focused in it */
  lastTabFocus;
  /** @type {Meta.Window | null} window whose next neighbour's direction the user set here with Split */
  splitChosenFor;
  /** @type {number} a MONITOR node's monitor index (assigned post-construction) */
  monitorIndex;

  constructor(type, data) {
    super();
    // Internal properties - kept as simple instance properties rather than GObject properties
    // because _data can be heterogeneous (Meta.Window, Meta.Workspace or St.Bin) and the current
    // pattern is consistent with the rest of this codebase.
    this._type = type; // see NODE_TYPES
    // _data: Meta.Window (WINDOW), Meta.Workspace (WORKSPACE) or the
    // node's St.Bin (MONITOR, CON, ROOT)
    this._data = data;
    this._parent = null;
    this._nodes = []; // Child elements of this node
    this.mode = Window.WINDOW_MODES.DEFAULT;
    this.percent = 0.0;
    /** The share to take again when a floated tile tiles (Tree.keepShare), or 0 */
    this.keptShare = 0;
    this._rect = null;
    this.tab = null;
    this.decoration = null;
    this.app = null;
    this.pointer = null;

    if (this.isWindow()) {
      // When destroy() is called on Meta.Window, it might not be
      // available so we store it immediately
      this._initMetaWindow();
      this._actor = this._data.get_compositor_private();
      this._createWindowTab();
    }

    if (this.isCon()) {
      this._createDecoration();
    }
  }

  get windowActor() {
    return this._actor;
  }

  get actor() {
    switch (this.nodeType) {
      case NODE_TYPES.WINDOW:
        // A Meta.Window was assigned during creation
        // But obtain the Clutter.Actor
        return this._actor;
      case NODE_TYPES.CON:
      case NODE_TYPES.ROOT:
        // A St.Bin was assigned during creation
        return this.nodeValue;
      case NODE_TYPES.MONITOR:
      case NODE_TYPES.WORKSPACE:
        // A separate St.Bin was assigned on another attribute during creation
        return this.actorBin;
    }
    return null;
  }

  set rect(rect) {
    this._rect = rect;
    if (!rect) return;
    switch (this.nodeType) {
      case NODE_TYPES.WINDOW:
        break;
      case NODE_TYPES.CON:
      case NODE_TYPES.MONITOR:
      case NODE_TYPES.ROOT:
      case NODE_TYPES.WORKSPACE:
        if (this.actor) {
          this.actor.set_size(rect.width, rect.height);
          this.actor.set_position(rect.x, rect.y);
        }
        break;
    }
  }

  get rect() {
    return this._rect;
  }

  get childNodes() {
    return this._nodes;
  }

  set childNodes(nodes) {
    this._nodes = nodes;
  }

  get firstChild() {
    if (this._nodes && this._nodes.length >= 1) {
      return this._nodes[0];
    }
    return null;
  }

  get level() {
    let _level = 0;
    let refNode = this.parentNode;
    while (refNode) {
      _level += 1;
      refNode = refNode.parentNode;
    }

    return _level;
  }

  /**
   * Find the index of this relative to the siblings
   */
  get index() {
    if (this.parentNode) {
      let childNodes = this.parentNode.childNodes;
      for (let i = 0; i < childNodes.length; i++) {
        if (childNodes[i] === this) {
          return i;
        }
      }
    }
    return null;
  }

  get lastChild() {
    if (this._nodes && this._nodes.length >= 1) {
      return this._nodes[this._nodes.length - 1];
    }
    return null;
  }

  get nextSibling() {
    if (this.parentNode) {
      const index = this.index;
      // index is null only when parentNode is null (already ruled out above).
      if (index !== null && this.parentNode.lastChild !== this) {
        return this.parentNode.childNodes[index + 1];
      }
    }
    return null;
  }

  get nodeType() {
    return this._type;
  }

  get nodeValue() {
    return this._data;
  }

  set nodeValue(value) {
    this._data = value;
  }

  get parentNode() {
    return this._parent;
  }

  set parentNode(node) {
    this._parent = node;
  }

  get previousSibling() {
    if (this.parentNode) {
      const index = this.index;
      // index is null only when parentNode is null (already ruled out above).
      if (index !== null && this.parentNode.firstChild !== this) {
        return this.parentNode.childNodes[index - 1];
      }
    }
    return null;
  }

  appendChild(node) {
    if (!node) return null;
    this._takeDetached(node);
    this.childNodes.push(node);
    node.parentNode = this;
    return node;
  }

  /**
   * Checks if node is a descendant of this,
   * or a descendant of its childNodes, etc
   */
  contains(node) {
    if (!node) return false;
    let searchNode = this.getNodeByValue(node.nodeValue);
    return searchNode ? true : false;
  }

  getNodeByLayout(layout) {
    let results = this._search(layout, "LAYOUT");
    return results;
  }

  getNodeByMode(mode) {
    let results = this._search(mode, "MODE");
    return results;
  }

  getNodeByValue(value) {
    let results = this._search(value, "VALUE");
    return results && results.length >= 1 ? results[0] : null;
  }

  getNodeByType(type) {
    let results = this._search(type, "TYPE");
    return results;
  }

  /**
   * @param childNode - is a child of this
   */
  insertBefore(newNode, childNode) {
    if (!newNode) return null;
    if (newNode === childNode) return null;
    if (!childNode) {
      this.appendChild(newNode);
      return newNode;
    }
    if (childNode.parentNode !== this) return null;
    this._takeDetached(newNode);
    let index = childNode.index;

    if (childNode.index === 0) {
      this.childNodes.unshift(newNode);
    } else if (childNode.index > 0) {
      this.childNodes.splice(index, 0, newNode);
    }
    newNode.parentNode = this;

    return newNode;
  }

  /**
   * A node joins a container only once it has left its old one, through
   * Tree.detach (which settles what it leaves) or removeChild in tree.js. One
   * still in a container is a bug: it is logged, then taken out as before, so
   * the tree stays whole but what it left is not settled.
   * @param {Node} node
   */
  _takeDetached(node) {
    if (!node.parentNode) return;
    logError(
      new Error(`a ${node.nodeType} node joins a container while still in one`),
      "Forge: reparent"
    );
    node.parentNode.removeChild(node);
  }

  isLayout(name) {
    let layout = this.layout;
    if (!layout) return false;

    return name === layout;
  }

  isHSplit() {
    return this.isLayout(LAYOUT_TYPES.HSPLIT);
  }

  isVSplit() {
    return this.isLayout(LAYOUT_TYPES.VSPLIT);
  }

  isStacked() {
    return this.isLayout(LAYOUT_TYPES.STACKED);
  }

  isTabbed() {
    return this.isLayout(LAYOUT_TYPES.TABBED);
  }

  isStackedOrTabbed() {
    return this.isStacked() || this.isTabbed();
  }

  isType(name) {
    const type = this.nodeType;
    if (!type) return false;

    return name === type;
  }

  isWindow() {
    return this.isType(NODE_TYPES.WINDOW);
  }

  isCon() {
    return this.isType(NODE_TYPES.CON);
  }

  isMonitor() {
    return this.isType(NODE_TYPES.MONITOR);
  }

  isWorkspace() {
    return this.isType(NODE_TYPES.WORKSPACE);
  }

  isRoot() {
    return this.isType(NODE_TYPES.ROOT);
  }

  isMode(name) {
    const mode = this.mode;
    if (!name) return false;

    return name === mode;
  }

  isFloat() {
    return this.isMode(Window.WINDOW_MODES.FLOAT);
  }

  isTile() {
    return this.isMode(Window.WINDOW_MODES.TILE);
  }

  removeChild(node) {
    if (node.isStackedOrTabbed() && node.decoration) {
      node.decoration.hide();
      // forge-6asv: a stacked/tabbed CON's decoration holds its DIRECT children's
      // tab actors. removeChild is the reparent-detach primitive (appendChild /
      // insertBefore both reach here), so a reparented intact CON's direct children
      // survive and migrate inside it — but destroy_all_children() below finalizes
      // their tab actors, leaving each child's .tab/._tabRep dangling so the next
      // render throws on the deallocated St.BoxLayout. Reset each DIRECT child's tab
      // BEFORE the destroy (mirrors the forge-gdsz flatten guard). Direct children
      // only: nested CONs own untouched decorations and destroy_all_children() is
      // non-recursive, so their actors stay live.
      for (const child of node.childNodes) {
        if (child.tab) child._resetTabForReparent();
      }
      node.decoration.destroy_all_children();
      node.decoration.destroy();
      node.decoration = null;
    }

    // A window that leaves a stacked/tabbed container takes its tab along. Left in
    // the decoration, the tab is destroyed with a container that is pruned before
    // the next render, and the window shows no tab in the group it joined.
    const oldDecoration = node.parentNode?.decoration;
    if (node.isWindow() && node.tab && oldDecoration?.contains(node.tab)) {
      oldDecoration.remove_child(node.tab);
    }

    // Bug #57 (forge-37r): a removed CON may own a header tab in its parent's
    // decoration — tear it down so it does not dangle. WINDOW-node tab teardown
    // is NOT done here: removeChild is also the reparent-detach primitive
    // (appendChild/insertBefore), where a moved window must keep its tab. The
    // window-tab leak on genuine removal (forge-wrot) is handled in removeNode.
    if (node.isCon() && node.tab) {
      node._destroyTab();
    }

    // Resolve the child by identity (the index getter), not the value-based
    // contains(): a stale node whose nodeValue matches a live sibling (split()
    // used to leave one) makes contains() true while index is null, and
    // splice(null, 1) coerces to splice(0, 1) and evicts the WRONG child
    // (forge-mo27). The index getter is the single source of truth for "is this
    // a direct child of its own parent", and is null for a detached/stale node.
    let refNode;
    const childIndex = node.index;
    if (childIndex !== null) {
      refNode = node.parentNode.childNodes.splice(childIndex, 1);
      node.parentNode = null;
    }
    if (!refNode) {
      throw `NodeNotFound ${node}`;
    }
    return refNode;
  }

  /**
   * Backend for getNodeBy[attribute]. It is similar to DOM.getElementBy functions
   */
  _search(term, criteria) {
    let results = [];
    let searchFn = (candidate) => {
      if (criteria) {
        switch (criteria) {
          case "VALUE":
            if (candidate.nodeValue === term) {
              results.push(candidate);
            }
            break;
          case "TYPE":
            if (candidate.nodeType === term) {
              results.push(candidate);
            }
            break;
          case "MODE":
            if (candidate.mode === term) {
              results.push(candidate);
            }
            break;
          case "LAYOUT":
            if (candidate.layout && candidate.layout === term) {
              results.push(candidate);
            }
        }
      } else {
        if (candidate === term) {
          results.push(candidate);
        }
      }
    };

    this._walk(searchFn, this._traverseBreadthFirst);
    return results;
  }

  // start walking from root and all child nodes
  _traverseBreadthFirst(callback) {
    let queue = new Queue();
    queue.enqueue(this);

    let currentNode = queue.dequeue();

    while (currentNode) {
      for (let i = 0, length = currentNode.childNodes.length; i < length; i++) {
        queue.enqueue(currentNode.childNodes[i]);
      }

      callback(currentNode);
      currentNode = queue.dequeue();
    }
  }

  // start walking from bottom to root
  _traverseDepthFirst(callback) {
    let recurse = (currentNode) => {
      for (let i = 0, length = currentNode.childNodes.length; i < length; i++) {
        recurse(currentNode.childNodes[i]);
      }

      callback(currentNode);
    };
    recurse(this);
  }

  _walk(callback, traversal) {
    traversal.call(this, callback);
  }

  _initMetaWindow() {
    if (this.isWindow()) {
      let windowTracker = Shell.WindowTracker.get_default();
      let metaWin = this.nodeValue;
      let app = windowTracker.get_window_app(metaWin);
      this.app = app;
    }
  }

  /**
   * forge-2uc0: Shell.WindowTracker.get_window_app() can return null at map time
   * for apps that report wm_class late (Anki, Opera, many Flatpaks). this.app is
   * snapshotted once in _initMetaWindow at construction, so such a window never
   * gets a tab. Re-run the snapshot then (re)build the tab when the class lands —
   * _createWindowTab early-returns when this.tab already exists, so this only
   * fills the gap left by an earlier null app. A tab built from an earlier
   * (e.g. window-backed fallback) app gets the resolved app's icon (forge-n4ie).
   */
  refreshApp() {
    this._initMetaWindow();
    this._refreshTabIcon(this.app);
    this._createWindowTab();
  }

  /** Give the tab `app`'s icon when it was built from a different app. */
  _refreshTabIcon(app) {
    if (!this.tab || !app || app === this._tabApp) return;
    const iconBin = /** @type {St.Button} */ (this.tab.get_child_at_index(0));
    iconBin.child = app.create_icon_texture(24);
    this._tabApp = app;
  }

  /**
   * Shared header-tab scaffold (icon + title in a styled box). The title button
   * stays at child index 1 so Node.render() can refresh it uniformly for window
   * and CON (forge-37r) tabs. Callers append any extra controls (e.g. a close
   * button) and wire their own click handlers.
   */
  _buildTabBase(app, labelText) {
    let tabContents = new St.BoxLayout({
      style_class: "window-tabbed-tab",
      x_expand: true,
    });
    let iconBin = new St.Button({ style_class: "window-tabbed-tab-icon" });
    // forge-qy65: Shell.App.create_icon_texture(size) takes a LOGICAL icon-size
    // that St scales by scale_factor internally. Passing 24*dpi() double-scales it
    // (96 physical at 2x) and distorts the tab bar. Pass the logical 24 and let St
    // scale — unlike the raw layout constants (stackedBarHeight etc.) which do need dpi().
    iconBin.child = app.create_icon_texture(24);
    this._tabApp = app;
    let titleButton = new St.Button({ x_expand: true, label: `${labelText}` });
    tabContents.add_child(iconBin);
    tabContents.add_child(titleButton);
    return { tabContents, iconBin, titleButton };
  }

  _createWindowTab() {
    // forge-v4u0: WindowTracker.get_window_app() can return null; skip the tab
    // (and its app.create_icon_texture() call) like _ensureConTab guards on !rep.app.
    if (this.tab || !this.isWindow() || !this.app) return;

    let metaWin = this.nodeValue;
    let { tabContents, iconBin, titleButton } = this._buildTabBase(this.app, this._getTitle());
    let closeButton = new St.Button({
      style_class: "window-tabbed-tab-close",
      // Sized, or St's 48px default makes a stacked header taller than its slot
      child: new St.Icon({ icon_name: "window-close-symbolic", icon_size: 16 }),
    });
    tabContents.add_child(closeButton);

    let clickFn = () => {
      this.parentNode.childNodes.forEach((c) => {
        if (c.tab) {
          c.tab.remove_style_class_name("window-tabbed-tab-active");
          c.render();
        }
      });
      tabContents.add_style_class_name("window-tabbed-tab-active");
      Utils.safeActivate(metaWin, global.display.get_current_time());
    };

    let closeFn = () => {
      Utils.safeDelete(metaWin, global.get_current_time());
    };

    let middleClickCloseFn = (_, event) => {
      if (event.get_button() === Clutter.BUTTON_MIDDLE) {
        Utils.safeDelete(metaWin, global.get_current_time());
      }
    };

    // These handlers are bound to the tab actors' lifetime: iconBin/titleButton/
    // closeButton are children of tabContents, destroyed via _destroyTab() /
    // decoration teardown, so Clutter auto-disconnects them (forge-fhen.12).
    /* eslint-disable local/no-untracked-connect */
    iconBin.connect("clicked", clickFn);
    iconBin.connect("button-release-event", middleClickCloseFn);
    titleButton.connect("clicked", clickFn);
    titleButton.connect("button-release-event", middleClickCloseFn);
    closeButton.connect("clicked", closeFn);
    closeButton.connect("button-release-event", middleClickCloseFn);
    /* eslint-enable local/no-untracked-connect */

    if (metaWin === global.display.get_focus_window()) {
      tabContents.add_style_class_name("window-tabbed-tab-active");
    }
    this.tab = tabContents;
    // Clear our ref if the tab actor is destroyed by ANY path — notably the parent
    // decoration's destroy()/destroy_all_children() finalizing its children. Otherwise
    // this.tab dangles and removeNode/_destroyTab/render() touch a disposed St.BoxLayout,
    // logging "Object St.BoxLayout has been already disposed" and risking a crash
    // (forge-v2yz). The 'destroy' signal is the reliable source of truth (the old
    // `_destroyed` flag was never set). Guarded so a stale OLD tab's destroy can't null a
    // freshly-rebuilt one.
    // eslint-disable-next-line local/no-untracked-connect -- destroy handler on the actor itself; fires once at teardown, freed with tabContents.
    tabContents.connect("destroy", () => {
      if (this.tab === tabContents) this.tab = null;
    });
  }

  /**
   * Bug #57 (forge-37r): build (or rebuild) a header tab for a CON child of a
   * tabbed parent so the nested split renders as a single i3-style tab item.
   * The representative (first descendant) window supplies the icon/title and is
   * the activation target; clicking raises the whole sub-tree so its split shows
   * above the other tabs. Rebuilt when the representative changes (windows
   * opened/closed/moved); torn down when the CON has no windows.
   */
  _ensureConTab() {
    if (!this.isCon()) return;
    let rep = this.getNodeByType(NODE_TYPES.WINDOW)[0];
    if (!rep || !rep.app) {
      this._destroyTab();
      this._tabRep = null;
      return;
    }
    if (this.tab && this._tabRep === rep) {
      // The representative's app can resolve after the tab was built (forge-n4ie).
      this._refreshTabIcon(rep.app);
      return;
    }
    this._destroyTab();
    this._tabRep = rep;

    let { tabContents, iconBin, titleButton } = this._buildTabBase(rep.app, this._getTitle());

    let clickFn = () => {
      this.parentNode?.childNodes.forEach((c) => {
        if (c.tab) {
          c.tab.remove_style_class_name("window-tabbed-tab-active");
          c.render();
        }
      });
      tabContents.add_style_class_name("window-tabbed-tab-active");
      // Resolve the representative live (the captured one may have since closed).
      let windows = this.getNodeByType(NODE_TYPES.WINDOW);
      windows.forEach((w) => Utils.safeRaise(w.nodeValue));
      Utils.safeActivate(windows[0]?.nodeValue, global.display.get_current_time());
    };

    // Bound to the tab actors' lifetime (see _createWindowTab) — auto-disconnected
    // when tabContents is destroyed (forge-fhen.12).
    // eslint-disable-next-line local/no-untracked-connect -- iconBin is a child of tabContents; its handlers die with it.
    iconBin.connect("clicked", clickFn);
    // eslint-disable-next-line local/no-untracked-connect -- titleButton is a child of tabContents; its handlers die with it.
    titleButton.connect("clicked", clickFn);

    this.tab = tabContents;
    // See _createWindowTab: clear the CON tab ref (and representative, so the next
    // render rebuilds) if the actor is destroyed externally, so it can't dangle (forge-v2yz).
    // eslint-disable-next-line local/no-untracked-connect -- destroy handler on the actor itself; fires once at teardown, freed with tabContents.
    tabContents.connect("destroy", () => {
      if (this.tab === tabContents) {
        this.tab = null;
        this._tabRep = null;
      }
    });
  }

  _destroyTab() {
    if (!this.tab) return;
    // The tab actor may already have been destroyed via the parent decoration's
    // destroy_all_children() (removeChild) or a prior _destroyTab. Forge never
    // set the old `_destroyed` flag this guarded on, so it was vacuous — touching
    // a finalized Clutter actor (get_parent/destroy) throws (forge-5r0j). Wrap in
    // try/catch and null the ref either way so the op is idempotent and the next
    // render rebuilds a fresh tab.
    try {
      let parent = this.tab.get_parent ? this.tab.get_parent() : null;
      if (parent) parent.remove_child(this.tab);
      if (this.tab.destroy) this.tab.destroy();
    } catch (e) {
      Logger.warn(`_destroyTab: tab actor already finalized: ${e}`);
    }
    this.tab = null;
  }

  /**
   * Drop a (possibly soon-to-be-deallocated) tab reference and rebuild it so the
   * next render is safe. Used when a stacked/tabbed CON's decoration is torn down
   * — its child tab actors get destroyed wholesale, leaving each surviving child's
   * `.tab`/`._tabRep` dangling. Nulling first is required: _createWindowTab and
   * _ensureConTab both early-return while `.tab`/`._tabRep` still point at the dead
   * actor. WINDOW children rebuild eagerly here; CON children regenerate via
   * _ensureConTab on the next render once `._tabRep` is cleared (forge-gdsz/6asv).
   */
  _resetTabForReparent() {
    this.tab = null;
    this._tabRep = null;
    if (this.isWindow()) this._createWindowTab();
  }

  _createDecoration() {
    if (this.decoration) return;
    // Default to a horizontal row of tabs (tabbed layout); processStacked flips
    // this to a vertical column per render. St.BoxLayout defaults to HORIZONTAL,
    // but set it explicitly rather than relying on the default.
    let decoration = /** @type {ForgeContainerActor} */ (
      new St.BoxLayout(Compat.stBoxOrientation(false))
    );
    decoration.type = "forge-deco";
    decoration.parentNode = this;
    let globalWinGrp = global.window_group;
    decoration.style_class = "window-tabbed-bg";

    if (!globalWinGrp.contains(decoration)) {
      globalWinGrp.add_child(decoration);
    }

    decoration.hide();
    this.decoration = decoration;
  }

  /**
   * Tear down this node's decoration St.BoxLayout and null the reference so the
   * next render rebuilds a fresh one via _createDecoration. Used by the
   * processStacked/processTabbed self-heal catch blocks: nulling alone stranded
   * the old header in window_group (forge-ogmd). Wrapped so a second throw on an
   * already-finalized actor can't escape the render loop.
   */
  _destroyDecoration() {
    if (!this.decoration) return;
    try {
      // The decoration owns its direct children's tab actors (add_child in
      // _applyDecorationRect); destroy() finalizes them. Reset each child's tab ref
      // FIRST so a stale child.tab doesn't dangle into the next render() and get
      // dereferenced after dispose (Gjs-CRITICAL on a later close, forge-v2yz).
      // Mirrors removeChild's reset-before-destroy (forge-6asv).
      for (const child of this.childNodes) {
        if (child.tab) child._resetTabForReparent();
      }
      const parent = this.decoration.get_parent ? this.decoration.get_parent() : null;
      if (parent) parent.remove_child(this.decoration);
      if (this.decoration.destroy) this.decoration.destroy();
    } catch (e) {
      Logger.warn(`_destroyDecoration: decoration actor already finalized: ${e}`);
    }
    this.decoration = null;
  }

  _getTitle() {
    if (this.isWindow() && this.nodeValue) {
      return this.nodeValue.title ? this.nodeValue.title : this.app?.get_name();
    }
    // Bug #57 (forge-37r): a CON header tab borrows the title of its representative
    // (first descendant) window so a nested split reads as one collapsible item.
    if (this.isCon()) {
      let rep = this.getNodeByType(NODE_TYPES.WINDOW)[0];
      if (rep && rep.nodeValue) {
        return rep.nodeValue.title ? rep.nodeValue.title : rep.app?.get_name();
      }
    }
    return null;
  }

  render() {
    // Always update the title for the tab
    if (this.tab !== null && this.tab !== undefined) {
      let titleLabel = /** @type {St.Button} */ (this.tab.get_child_at_index(1));
      let title = this._getTitle();
      // title can be null for a CON whose representative window is mid-removal.
      if (titleLabel && title != null) titleLabel.label = title;
    }
  }

  set float(value) {
    if (this.isWindow()) {
      let metaWindow = this.nodeValue;
      let floatAlwaysOnTop = this.settings.get_boolean("float-always-on-top-enabled");
      if (value) {
        this.mode = Window.WINDOW_MODES.FLOAT;
        // Only pin floats when the user opted into always-on-top. Dialogs are
        // kept above the tiled grid by raise-on-focus (WindowManager focus
        // handler), not a global make_above pin — a permanent pin used to strand
        // a popup above every other float so clicking a sibling never raised it.
        if (!metaWindow.is_above() && floatAlwaysOnTop) {
          // Forge's pin (pin.js), on the window so it survives a tree reload
          // (forge-5k24). Bug #289: a fullscreen window is not pinned. It
          // holds the pin as lowered for fullscreen, which the fullscreen
          // reconcile restores once it leaves fullscreen.
          Utils.setPin(metaWindow, metaWindow.is_fullscreen() ? "float-fullscreen" : "float");
        }
      } else {
        this.mode = Window.WINDOW_MODES.TILE;
        // Only remove always-on-top if Forge was the one who set it, a pin
        // lowered for a fullscreen window included, or a later user pin would
        // be taken for Forge's.
        Utils.setPin(metaWindow, "tile");
      }
    }
  }

  get layout() {
    return this._layout;
  }

  /**
   * A split container that becomes a tabbed or stacked group remembers its split
   * direction (`splitLayout`), wherever that happens, so that leaving the group
   * can restore it (forge-ext/forge#563).
   */
  set layout(value) {
    const split = this._layout === LAYOUT_TYPES.HSPLIT || this._layout === LAYOUT_TYPES.VSPLIT;
    if (split && (value === LAYOUT_TYPES.TABBED || value === LAYOUT_TYPES.STACKED)) {
      this.splitLayout = this._layout;
    }
    this._layout = value;
  }

  /**
   * Make this container a tabbed or stacked group; `remember = false` for a
   * container just created for the group, whose split direction means nothing.
   */
  setGroupLayout(layout, remember = true) {
    this.layout = layout;
    if (!remember) this.splitLayout = null;
  }

  /** Leave a tabbed or stacked group: back to the split direction it had, else `fallback`. */
  restoreSplitLayout(fallback) {
    this.layout = this.splitLayout ?? fallback;
  }

  /**
   * At most one child is a tab. A tab is a child that holds a window that does
   * not float: a floating window sits in the container but is not one of its
   * tabs, nor is a container that holds only floats (forge-u7iq).
   */
  singleOrNoTab() {
    return this.childNodes.filter((c) => c.holdsTile()).length <= 1;
  }

  /** This is a window that does not float, or a container holding one. */
  holdsTile() {
    if (this.isWindow()) return !this.isFloat();
    return this.getNodeByType(NODE_TYPES.WINDOW).some((w) => !w.isFloat());
  }
}

/**
 * An implementation of Queue using arrays
 */
export class Queue extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  constructor() {
    super();
    this._elements = [];
  }

  get length() {
    return this._elements.length;
  }

  enqueue(item) {
    this._elements.push(item);
  }

  dequeue() {
    return this._elements.shift();
  }

  has(predicate) {
    return this._elements.some(predicate);
  }
}

export class Tree extends Node {
  static {
    GObject.registerClass(this);
  }

  /** @param {Window.WindowManager} extWm */
  constructor(extWm) {
    let rootBin = new St.Bin();
    super(NODE_TYPES.ROOT, rootBin);
    this._extWm = extWm;
    /**
     * The tile a drag holds out of the layout until the grab lets go: no
     * render places it or counts it among its siblings. Written only by the
     * window manager's grab (grab.js).
     * @type {Node | null}
     */
    // eslint-disable-next-line no-restricted-syntax -- the tree starts without one; grab.js sets it
    this.dragged = null;
    // The Tree is only constructed from enable() (via WindowManager), when
    // ext.settings is a live Gio.Settings; it is nulled only in disable() after
    // the tree has been dropped. Guard the assignment so `settings` keeps the
    // non-null contract every node read (this.settings.get_*) relies on.
    const settings = this.extWm.ext.settings;
    if (settings) this.settings = settings;
    this.layout = LAYOUT_TYPES.ROOT;
    if (!global.window_group.contains(rootBin)) global.window_group.add_child(rootBin);

    // Create monitor manager for monitor-related operations
    this._monitorManager = new MonitorManager(this, extWm);

    // Create workspace manager for workspace-related operations
    this._workspaceManager = new WorkspaceManager(this, extWm);

    this._initWorkspaces();
  }

  /** @type {MonitorManager} */
  get monitorManager() {
    return this._monitorManager;
  }

  /** @type {WorkspaceManager} */
  get workspaceManager() {
    return this._workspaceManager;
  }

  /** @type {Window.WindowManager} */
  get extWm() {
    return this._extWm;
  }

  /**
   * Handles new and existing workspaces in the tree
   */
  _initWorkspaces() {
    let wsManager = global.display.get_workspace_manager();
    let workspaces = wsManager.get_n_workspaces();
    for (let i = 0; i < workspaces; i++) {
      this.addWorkspace(wsManager.get_workspace_by_index(i));
    }
  }

  /**
   * Add monitor nodes for a workspace.
   * Delegates to MonitorManager.
   * @param {Node} wsNode
   */
  addMonitor(wsNode) {
    this._monitorManager.addMonitor(wsNode);
  }

  /**
   * Add a workspace to the tree structure.
   * Delegates to WorkspaceManager.
   * @param {Meta.Workspace | null} workspace
   * @returns {boolean} True if workspace was added
   */
  addWorkspace(workspace) {
    return this._workspaceManager.addWorkspace(workspace);
  }

  /**
   * Remove a workspace node from the tree structure.
   * Delegates to WorkspaceManager.
   * @param {Node} wsNode
   */
  removeWorkspace(wsNode) {
    this._workspaceManager.removeWorkspace(wsNode);
  }

  /**
   * Put a new workspace's node at `index` among the root's children: the
   * nodes from `index` on belong to the workspaces after it.
   * @param {Node} wsNode
   * @param {number} index its workspace's index
   */
  insertWorkspaceNode(wsNode, index) {
    this.insertBefore(wsNode, this.childNodes[index] ?? null);
  }

  /**
   * Order the root's children as `workspaces` lists their workspaces. Each
   * node holds its Meta.Workspace, so every subtree, layout and share goes
   * with its workspace.
   * @param {Meta.Workspace[]} workspaces Mutter's workspaces in index order
   */
  sortWorkspaces(workspaces) {
    this.childNodes.sort(
      (a, b) => workspaces.indexOf(a.nodeValue) - workspaces.indexOf(b.nodeValue)
    );
  }

  /**
   * Take a removed workspace's node out of the tree. A stacked or tabbed
   * container in it owns a decoration parented straight into window_group,
   * which would stay drawn once the subtree is unreachable (forge-21xq), so
   * each container's decoration goes too.
   * @param {Node} wsNode
   */
  dropWorkspaceNode(wsNode) {
    for (const conNode of wsNode.getNodeByType(NODE_TYPES.CON)) {
      conNode._destroyDecoration();
    }
    this.removeChild(wsNode);
  }

  /**
   * Move `nodes` with their subtrees to the end of `container`, leaving the
   * place they left as it is, then settle `container`'s shares. Re-homing
   * windows onto another workspace's node
   * (WindowManager._rehomeWindowPreservingContainer) moves whole subtrees and
   * the siblings that go along; it settles the place they leave itself, which
   * is a monitor or keeps windows that stay. Nodes that join windows living in
   * `container` arrive `fresh`: the share they carry was a share of the
   * source, so they take a fair one of `container` instead (settle), now or,
   * where windows do not tile, when they tile (forge-4bgx). A window or a
   * container alike.
   * @param {Node[]} nodes
   * @param {Node} container
   * @param {boolean} [fresh]
   */
  rehome(nodes, container, fresh = false) {
    for (const node of nodes) {
      node.parentNode?.removeChild(node);
      container.appendChild(node);
      if (fresh) node.percent = node.keptShare = 0.0;
    }
    this.settle(container);
  }

  /**
   * The WORKSPACE node of `workspace`, or null. The node holds the
   * Meta.Workspace itself, so it is found by identity, never by index.
   * @param {Meta.Workspace | null} workspace
   * @returns {Node | null}
   */
  workspaceNode(workspace) {
    if (!workspace) return null;
    return this.childNodes.find((node) => node.nodeValue === workspace) ?? null;
  }

  /**
   * The MONITOR node of monitor `monitorIndex` on `workspace`, or null.
   * @param {Meta.Workspace | null} workspace
   * @param {number} monitorIndex
   * @returns {Node | null}
   */
  monitorNode(workspace, monitorIndex) {
    const wsNode = this.workspaceNode(workspace);
    if (!wsNode) return null;
    return wsNode.childNodes.find((node) => node.monitorIndex === monitorIndex) ?? null;
  }

  get nodeWorkpaces() {
    let nodeWorkspaces = this.getNodeByType(NODE_TYPES.WORKSPACE);
    return nodeWorkspaces;
  }

  get nodeWindows() {
    let nodeWindows = this.getNodeByType(NODE_TYPES.WINDOW);
    return nodeWindows;
  }

  /**
   * Reloads the tree structure. This is an expensive operation.
   * Useful when using dynamic workspaces in GNOME-shell.
   *
   * Note: Caller is responsible for tracking current windows and rendering
   * after this method completes.
   */
  reload() {
    Utils._disableDecorations();
    // forge-h6jc: tear down the existing generation of workspace/monitor
    // scaffold bins before dropping the nodes, otherwise reload() orphans them
    // in global.window_group and leaks an St.Bin per workspace+monitor.
    this._removeScaffoldBins();
    this.childNodes.length = 0;
    this.attachNode = undefined;
    // Re-initialize the workspaces and monitors
    this._initWorkspaces();
  }

  /**
   * forge-h6jc: remove the current workspace/monitor scaffold bins from
   * global.window_group. The root bin is intentionally left in place so it can
   * be reused; destroy() handles the root bin on teardown. Mirrors the
   * contains()-guarded remove_child used in WorkspaceManager.removeWorkspace.
   */
  _removeScaffoldBins() {
    const nodeBins = [
      ...this.getNodeByType(NODE_TYPES.WORKSPACE),
      ...this.getNodeByType(NODE_TYPES.MONITOR),
    ];
    for (const node of nodeBins) {
      const bin = node.actorBin;
      if (bin && global.window_group.contains(bin)) global.window_group.remove_child(bin);
    }
  }

  /**
   * forge-h6jc: full scaffold teardown for disable(). Removes every
   * workspace/monitor actorBin and the root bin from global.window_group so no
   * St.Bins are leaked when the tree is dropped.
   */
  destroy() {
    this._removeScaffoldBins();
    const rootBin = this.nodeValue;
    if (rootBin && global.window_group.contains(rootBin)) global.window_group.remove_child(rootBin);
  }

  /**
   * forge-bqa: capture the STACKED/TABBED groupings before a destructive
   * reload() so they can be re-applied afterwards. node.layout lives only in
   * memory, so reload() (which clears the tree) otherwise loses every stack/tab
   * grouping and the windows come back as a flat split. Windows are keyed by
   * their live Meta.Window object, which survives reload().
   *
   * forge-4y80: groups whose children include a nested sub-split CON (the Bug
   * #57 shape) are captured as a recursive descriptor tree rather than skipped,
   * so the nested structure survives the reload instead of being flattened.
   * Only the OUTERMOST stacked/tabbed group is captured at top level; nested
   * stacked/tabbed cons are folded into their ancestor's descriptor.
   */
  snapshotLayoutGroups() {
    const groups = [];
    for (const layout of [LAYOUT_TYPES.STACKED, LAYOUT_TYPES.TABBED]) {
      for (const con of this.getNodeByLayout(layout)) {
        if (con.childNodes.length < 2) continue;
        if (this._hasStackedOrTabbedAncestor(con)) continue;
        groups.push(this._snapshotNode(con));
      }
    }
    return groups;
  }

  /** Recursive descriptor: WINDOW leaves keyed by Meta.Window, CONs by layout. */
  _snapshotNode(node) {
    if (node.isWindow()) {
      return { window: node.nodeValue };
    }
    return {
      layout: node.layout,
      lastTabFocus: node.lastTabFocus ?? null,
      children: node.childNodes.map((child) => this._snapshotNode(child)),
    };
  }

  _hasStackedOrTabbedAncestor(node) {
    let p = node.parentNode;
    while (p && p.nodeType === NODE_TYPES.CON) {
      if (p.isStackedOrTabbed()) return true;
      p = p.parentNode;
    }
    return false;
  }

  /**
   * forge-bqa / forge-4y80: re-apply the groupings captured by
   * snapshotLayoutGroups() after the tree has been rebuilt with the windows
   * flat under their monitor. For each group, resolve the surviving leaf
   * windows; when at least two landed back under one common parent, rebuild the
   * captured (possibly nested) sub-tree in place at the cohort's original
   * position.
   *
   * Rebuilt CONs get a fresh St.Bin (the original Bin died with the old tree, so
   * CONs cannot be matched by identity — only WINDOW leaves can). Percents reset
   * to equal split per level; restoring custom inner sizes is out of scope.
   */
  restoreLayoutGroups(snapshot) {
    if (!snapshot || snapshot.length === 0) return;
    for (const descriptor of snapshot) {
      const winNodes = this._descriptorWindows(descriptor)
        .map((win) => this.findNode(win))
        .filter((node) => node);
      if (winNodes.length < 2) continue;
      // Only regroup windows that all landed back under the same parent; a
      // scattered group (windows moved monitors, or some closed) is skipped.
      const parent = winNodes[0].parentNode;
      const cohort = winNodes.filter((node) => node.parentNode === parent);
      if (cohort.length < 2) continue;

      // insertIndex is the cohort's first position in the original flat parent.
      // _rebuildGroup detaches the cohort windows (via appendChild) as it builds,
      // and every node before insertIndex is a non-cohort sibling that keeps its
      // place — so splicing the rebuilt CON in afterwards lands it correctly.
      const insertIndex = Math.min(...cohort.map((node) => node.index));
      const cohortSet = new Set(cohort);
      const rebuilt = this._rebuildGroup(descriptor, cohortSet);
      // A degenerate group that collapsed to a single surviving window needs no
      // wrapping CON; leave it where the reload placed it.
      if (!rebuilt || rebuilt.isWindow()) continue;

      rebuilt.parentNode = parent;
      parent.childNodes.splice(insertIndex, 0, rebuilt);
      this.resetShares(parent);
    }
  }

  /** Flatten a descriptor to its leaf Meta.Window objects. */
  _descriptorWindows(descriptor) {
    if ("window" in descriptor) return [descriptor.window];
    return descriptor.children.flatMap((child) => this._descriptorWindows(child));
  }

  /**
   * Rebuild a descriptor sub-tree from surviving window nodes. Window leaves not
   * in `cohortSet` (closed or scattered to another parent) are dropped. A CON
   * with fewer than two surviving children collapses to that child (or null), so
   * the rebuilt tree never carries degenerate single-child containers.
   */
  _rebuildGroup(descriptor, cohortSet) {
    if ("window" in descriptor) {
      const node = this.findNode(descriptor.window);
      return node && cohortSet.has(node) ? node : null;
    }
    const children = descriptor.children
      .map((child) => this._rebuildGroup(child, cohortSet))
      .filter((node) => node);
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];

    const con = new Node(NODE_TYPES.CON, new St.Bin());
    con.settings = this.settings;
    con.layout = descriptor.layout;
    // Each child leaves the flat parent the reload put it in; restoreLayoutGroups
    // puts the rebuilt container back in its place.
    children.forEach((child) => {
      child.parentNode?.removeChild(child);
      con.appendChild(child);
    });
    if (con.isStackedOrTabbed()) {
      // lastTabFocus is the window the group shows, anywhere in its subtree. It
      // may not have survived the reload; fall back to the first surviving window
      // so it never dangles.
      const windows = con.getNodeByType(NODE_TYPES.WINDOW);
      const focusSurvived = windows.some((node) => node.nodeValue === descriptor.lastTabFocus);
      con.lastTabFocus = focusSurvived ? descriptor.lastTabFocus : windows[0].nodeValue;
    }
    this.resetShares(con);
    return con;
  }

  /**
   * Creates a new Node and attaches it to a parent toData.
   * Parent can be MONITOR or CON types only.
   */
  createNode(parentObj, type, value, mode = Window.WINDOW_MODES.TILE) {
    let parentNode = this.findNode(parentObj);
    let child;

    if (parentNode) {
      child = new Node(type, value);
      child.settings = this.settings;

      if (child.isWindow()) child.mode = mode;

      // Append after a window
      if (parentNode.isWindow()) {
        const grandParentNode = parentNode.parentNode;
        grandParentNode.insertBefore(child, parentNode.nextSibling);
        Logger.debug(
          `Parent is a window, attaching to this window's parent ${grandParentNode.nodeType}`
        );
      } else {
        // Append as the last item of the container
        parentNode.appendChild(child);
      }
    }
    return child;
  }

  /**
   * Finds any Node in the tree by its nodeValue: a Meta.Window, a
   * Meta.Workspace, or the St.Bin of a monitor or container. Look a workspace
   * or monitor node up with workspaceNode/monitorNode.
   */
  findNode(data) {
    let searchNode = this.getNodeByValue(data);
    return searchNode;
  }

  /**
   * Find the NodeWindow using the Meta.WindowActor
   * @param {*} windowActor
   * @returns {Node | undefined}
   */
  findNodeByActor(windowActor) {
    /** @type {Node | undefined} */
    let searchNode;
    let criteriaMatchFn = (node) => {
      if (node.isWindow() && node.actor === windowActor) {
        searchNode = node;
      }
    };

    this._walk(criteriaMatchFn, this._traverseDepthFirst);

    return searchNode;
  }

  /**
   * The tabbed/stacked groups (CON or MONITOR) around `node`, outermost first,
   * each with its `member`: the child of the group that holds `node`.
   * @param {Node} node
   * @returns {{group: Node, member: Node}[]}
   */
  groupMembers(node) {
    const groups = [];
    let member = node;
    let group = node?.parentNode;
    while (group && (group.isCon() || group.isMonitor())) {
      if (group.isStackedOrTabbed()) groups.unshift({ group, member });
      member = group;
      group = group.parentNode;
    }
    return groups;
  }

  /**
   * Record `nodeWindow` as the window every tabbed/stacked group around it
   * shows (lastTabFocus). Returns those groups (see groupMembers).
   * @param {Node} nodeWindow
   */
  rememberShownWindow(nodeWindow) {
    const groups = this.groupMembers(nodeWindow);
    groups.forEach(({ group }) => (group.lastTabFocus = nodeWindow.nodeValue));
    return groups;
  }

  /**
   * The windows under `group` that can be on screen: alive, unminimized tiles.
   * @param {Node} group
   * @returns {Node[]}
   */
  visibleTiles(group) {
    return group
      .getNodeByType(NODE_TYPES.WINDOW)
      .filter(
        (w) =>
          w.isTile() &&
          w !== this.dragged &&
          Utils.isWindowAlive(w.nodeValue) &&
          !w.nodeValue.minimized
      );
  }

  /**
   * The window a tabbed or stacked group shows: the one last focused in it
   * (lastTabFocus, kept by FocusManager.updateGroupFocus) while it is still a
   * visible tile there; once it is gone (closed, moved out, minimized), the
   * group's visible tile that Mutter stacks highest. Null when none is visible.
   * @param {Node} group
   * @returns {Node|null}
   */
  shownWindow(group) {
    const windows = this.visibleTiles(group);
    if (windows.length === 0) return null;
    const last = group.lastTabFocus;
    const remembered = last ? windows.find((w) => w.nodeValue === last) : null;
    if (remembered) return remembered;
    const stack = global.display.sort_windows_by_stacking(windows.map((w) => w.nodeValue));
    const top = stack[stack.length - 1];
    return windows.find((w) => w.nodeValue === top) ?? null;
  }

  /**
   * The windows `node` puts on screen: every visible tile of a split, only the
   * shown member of a tabbed or stacked group.
   * @param {Node} node
   * @returns {Node[]}
   */
  shownWindows(node) {
    if (node.isWindow()) return this._selectFocusWindow(node, false) ? [node] : [];
    if (node.isStackedOrTabbed()) {
      const win = this._selectFocusWindow(node, false);
      const member = win && node.childNodes.find((child) => child === win || child.contains(win));
      return member ? this.shownWindows(member) : [];
    }
    return node.childNodes.flatMap((child) => this.shownWindows(child));
  }

  /**
   * Select the window to focus when focus enters `node` from outside: the window
   * a tabbed or stacked group shows (i3 keeps focus history per container),
   * otherwise the first eligible window from the entry side (`previous` = from
   * after it).
   * @param {Node} node - The container node
   * @param {boolean} previous - Whether navigating to previous (before) position
   * @returns {Node|null} The selected window node
   */
  _selectFocusWindow(node, previous) {
    if (node.isWindow()) {
      const eligible =
        node.isTile() &&
        node !== this.dragged &&
        Utils.isWindowAlive(node.nodeValue) &&
        !node.nodeValue.minimized;
      return eligible ? node : null;
    }
    if (node.isStackedOrTabbed()) return this.shownWindow(node);
    // A nested CON (or a minimized/floating window) can sit anywhere in the
    // subtree; walk it for the first eligible WINDOW (forge-lqe5).
    const children = previous ? [...node.childNodes].reverse() : node.childNodes;
    for (const child of children) {
      const win = this._selectFocusWindow(child, previous);
      if (win) return win;
    }
    return null;
  }

  /**
   * Focuses on the next node, if metaWindow and tiled, raise it
   */
  focus(node, direction) {
    if (!node) return null;
    let next = this.next(node, direction);

    if (!next) return null;

    let type = next.nodeType;
    let position = Utils.positionFromDirection(direction);
    const previous = position === POSITION.BEFORE;

    switch (type) {
      case NODE_TYPES.WINDOW:
        break;
      case NODE_TYPES.CON:
        next = this._selectFocusWindow(next, previous);
        break;
      case NODE_TYPES.MONITOR: {
        // Entering another monitor: its shown or entry-side tiled window,
        // stepping over floats as next() does within a parent. A monitor with
        // no such window still takes focus on its edge window, a float or a
        // minimized tile that _activateWindowNode steps past, so directional
        // travel doesn't stop there.
        const edge = previous ? next.lastChild : next.firstChild;
        next = this._selectFocusWindow(next, previous) ?? (edge?.isWindow() ? edge : null);
        break;
      }
    }

    return this._activateWindowNode(next, direction);
  }

  /**
   * Raise/focus a resolved target WINDOW node and apply the focus-follow pointer
   * policy. Shared by directional focus() and the cyclic focusSibling() so both
   * paths get identical activation + Wayland stacking behavior (forge-zrl). The
   * optional `direction` is passed only by the directional caller, which retries
   * past a minimized target; cyclic callers pass undefined and only ever resolve
   * to non-minimized windows.
   */
  _activateWindowNode(next, direction) {
    if (!next) return null;

    let metaWindow = next.nodeValue;
    if (!metaWindow) return null;
    // forge-icm0: reachable from a Focus keybinding before the idle-only prune;
    // a finalized wrapper throws on `.minimized`/get_monitor below.
    if (!Utils.isWindowAlive(metaWindow)) return null;
    const previousMetaWindow = this.extWm.focusMetaWindow;
    if (metaWindow.minimized) {
      // A direction of 0 is valid (MotionDirection.UP), so test for presence,
      // not truthiness. Cyclic callers pass undefined and bail here.
      next = direction !== undefined ? this.focus(next, direction) : null;
    } else {
      Utils.safeRaise(metaWindow);
      Utils.safeFocus(metaWindow, global.display.get_current_time());
      Utils.safeActivate(metaWindow, global.display.get_current_time());

      // Bug #416 fix: Ensure proper stacking on Wayland (above desktop layer)
      if (Compat.isWaylandCompositor()) {
        try {
          const wasAbove = metaWindow.is_above();
          // Skip a float demoted under a fullscreen window (forge-zo4): pinned,
          // it would stay over the fullscreen window once that has focus again.
          if (!wasAbove && Utils.peekWindowState(metaWindow).pin !== PIN.DEMOTED) {
            // Forge's own transient stacking pin (pin.js). Suppress the
            // notify::above so it isn't read as the user toggling "Always on
            // Top"; isFloatingExempt does not float-eject the window while
            // pinned (forge-ph7f): rapid focus used to leak pins through a
            // single shared timer, stranding earlier windows above where
            // processFloats ejected them from the grid and they overlapped.
            this.extWm._withSuppressedAboveHandler(() => Utils.setPin(metaWindow, "focus-pin"));
            // Per-window timer keyed on the MetaWindow: each focused window
            // unpins on its own 50ms schedule, so a fast focus burst can no
            // longer cancel an earlier window's unpin.
            this.extWm.timers.timeout(metaWindow, 50, () => {
              try {
                // Only the focus pin goes: Forge's float pin stays (pin.js).
                if (Utils.isWindowAlive(metaWindow)) {
                  this.extWm._withSuppressedAboveHandler(() =>
                    Utils.setPin(metaWindow, "focus-pin-timeout")
                  );
                }
              } catch (e) {
                // Window may have been destroyed
              }
            });
          }
        } catch (e) {
          Logger.warn(`Failed to adjust Wayland stacking: ${e}`);
        }
      }

      const monitorArea = Utils.getWorkAreaSafe(metaWindow);
      const ptr = this.extWm.getPointer();
      const pointerInside = monitorArea
        ? Utils.rectContainsPoint(monitorArea, [ptr[0], ptr[1]])
        : false;
      const monitorChanged =
        !!previousMetaWindow &&
        previousMetaWindow.get_monitor &&
        previousMetaWindow.get_monitor() !== metaWindow.get_monitor();

      if (this.settings.get_boolean("move-pointer-focus-enabled")) {
        this.extWm.movePointerWith(next);
      } else if (!pointerInside) {
        this.extWm.movePointerWith(next, { force: monitorChanged });
      }
    }
    return next;
  }

  /**
   * Resolve the cyclic neighbour of `node` among its immediate tiled siblings
   * (i3 "focus/move next|prev"), wrapping around. `offset` is +1 (next) or -1
   * (prev). A CON sibling resolves to one of its tiled windows. Returns a WINDOW
   * node, or null when `node` is floating/has no parent or is the only tiled
   * sibling. Shared by focusSibling()/swapSibling() so both cycle identically.
   */
  _cyclicSiblingWindow(node, offset) {
    if (!node || !node.parentNode) return null;
    const siblings = this.getTiledChildren(node.parentNode.childNodes);
    if (siblings.length <= 1) return null;
    const idx = siblings.indexOf(node);
    if (idx < 0) return null;
    let target = siblings[(idx + offset + siblings.length) % siblings.length];
    if (target && target.isCon()) target = this._selectFocusWindow(target, offset < 0);
    return target && target !== node ? target : null;
  }

  /**
   * Cyclically focus the next/previous tiled sibling, wrapping around (forge-zrl).
   * @param {Node} node - the currently focused window node
   * @param {number} offset - +1 for next, -1 for previous
   */
  focusSibling(node, offset) {
    return this._activateWindowNode(this._cyclicSiblingWindow(node, offset), undefined);
  }

  /**
   * Cyclically swap with the next/previous tiled sibling, wrapping around
   * (forge-zrl). Returns the moved node, or null when there is no valid target.
   * @param {Node} node - the currently focused window node
   * @param {number} offset - +1 for next, -1 for previous
   */
  swapSibling(node, offset) {
    const target = this._cyclicSiblingWindow(node, offset);
    if (!target) return null;
    this.swapPairs(node, target);
    return node;
  }

  /**
   * Obtains the non-floating, non-minimized list of nodes
   * Useful for calculating the rect areas
   */
  getTiledChildren(items) {
    let filterFn = (node) => {
      if (node.isWindow()) {
        // A finalized Meta.Window wrapper throws on ANY property read
        // (.minimized included); a dead window is by definition not tiled
        // (forge-4b6 — also keeps removeNode's settle safe while
        // pruneDeadWindows removes one of several dead siblings).
        if (!Utils.isWindowAlive(node.nodeValue)) return false;
        // A dragged tile is out of the layout until its grab lets go
        if (node.isFloat() || node === this.dragged) return false;
        // A Node[Window]._data is a Meta.Window
        if (!node.nodeValue.minimized) {
          return true;
        }
      }
      // handle split containers
      if (node.isCon()) {
        return this.getTiledChildren(node.childNodes).length > 0;
      }
      return false;
    };

    return items ? items.filter(filterFn) : [];
  }

  /**
   * Move a given node into a direction.
   * Skips operation for floating, minimized or dead windows.
   */
  move(node, direction) {
    if (!node) return false;
    if (node.isFloat()) {
      Logger.debug("Skipping move for floating window");
      return false;
    }
    if (node.isWindow() && (!Utils.isWindowAlive(node.nodeValue) || node.nodeValue.minimized)) {
      Logger.debug("Skipping move for minimized or dead window");
      return false;
    }

    let next = this.next(node, direction);
    let position = Utils.positionFromDirection(direction);
    // Where the node goes into a container from the side it enters: first when
    // moving after (right, down), last when moving before
    const entering = position === POSITION.AFTER ? POSITION.BEFORE : POSITION.AFTER;

    // forge-s7ri: an edge-wrap or same-monitor fallback must keep the window on
    // its OWN monitor. extWm.currentMonWsNode is derived from get_current_monitor()
    // (the monitor under the POINTER), which teleports the window when the pointer
    // rests on a different monitor than the focused node. Resolve the node's own
    // monitor from the tree instead.
    const ownMonNode = this.findAncestorMonitor(node);
    if (!ownMonNode) return false;

    if (!next || next === -1) {
      if (next === -1) {
        // Handle edge of monitor - take the node out of its container to the
        // monitor's level (#549). A node already on the monitor's level has no
        // container to leave; against the monitor's split axis the reparent would
        // only reorder it along the other axis, so nothing moves.
        const leavesContainer = node.parentNode !== ownMonNode;
        if (
          leavesContainer ||
          Utils.orientationFromLayout(ownMonNode.layout) ===
            Utils.orientationFromDirection(direction)
        ) {
          // forge-bxng: a node already at this edge of its monitor stays put, and
          // the untouched siblings keep their split percents. Floating children
          // hold tree slots but not tiled positions.
          const tiledChildren = ownMonNode.childNodes.filter((c) => !c.isFloat());
          const atEdge =
            !leavesContainer &&
            node === (position === POSITION.AFTER ? tiledChildren.at(-1) : tiledChildren[0]);
          // forge-qxqb: a move out of a container settles the container it left
          if (!atEdge) this._relocate(node, ownMonNode, null, position);
          return true;
        }
      }
      return false;
    }

    switch (next.nodeType) {
      case NODE_TYPES.WINDOW:
        // If same parent, swap (next() may have stepped over a floating sibling)
        if (next.parentNode === node.parentNode) {
          this.swapPairs(node, next);
          if (this.settings.get_boolean("move-pointer-focus-enabled")) {
            this.extWm.movePointerWith(node);
          }
          // do not reset percent when swapped
          return true;
        }
        // Into the window's container, next to it on the side the node comes from
        this._relocate(node, null, next, entering);
        return true;
      case NODE_TYPES.CON:
        // Into the container from the side it comes from, at the end of a
        // stacked one. Its first or last child is the anchor: the container
        // itself may be flattened into its parent when the node leaves.
        if (next.isStacked() || entering === POSITION.AFTER) {
          this._relocate(node, null, next.lastChild, POSITION.AFTER);
        } else {
          this._relocate(node, null, next.firstChild, POSITION.BEFORE);
        }
        return true;
      case NODE_TYPES.MONITOR:
        // forge-n0a7: reaching the MONITOR case means next() found no in-direction
        // sibling within the monitor, so the node is already at the monitor's edge
        // in the move direction — cross regardless of first/last position (a middle
        // child of a perpendicular split, e.g. VSPLIT monitor moving right, must
        // still cross instead of reparenting to the bottom of its own monitor).
        // A window inside a container first moves out of it, to its own monitor's
        // workspace level (i3's "move out of the container"), and crosses to the
        // next monitor on the following move (forge-ext/forge#549, #559). Like i3,
        // only into a monitor split along the move: in a perpendicular split that
        // would move it across the axis (forge-n0a7), so it crosses at once.
        if (
          node.parentNode !== ownMonNode &&
          !next.contains(node) &&
          Utils.orientationFromLayout(ownMonNode.layout) ===
            Utils.orientationFromDirection(direction)
        ) {
          this._relocate(node, ownMonNode, null, position);
        } else if (!next.contains(node)) {
          let targetMonitor = next.monitorIndex;
          let targetMonRect = this.extWm.rectForMonitor(node, targetMonitor);
          if (!targetMonRect) return false;
          // forge-e3k1: resolve the work-area and perform the actual window move
          // BEFORE mutating the tree, so a finalized MetaWindow throwing here
          // leaves the node on its original monitor with intact percents (the
          // reparent commits only once the geometry move has succeeded).
          let workArea = node.nodeValue.get_work_area_for_monitor(targetMonitor);
          this.extWm.move(node.nodeValue, targetMonRect, workArea);
          this._relocate(node, next, null, entering);
          this.extWm.movePointerWith(node);
        } else {
          this._relocate(node, ownMonNode, null, position);
        }
        return true;
      default:
        return false;
    }
  }

  /**
   * A structural move: detach `node` first, so what it leaves is settled (and
   * any container it empties is gone) before it lands, then attach it next to
   * `anchor`, or first or last in `container` when there is no anchor. The
   * anchor's container is read after the detach, which may have flattened it
   * into its parent. A move evens out the shares where the node lands, and
   * where it left when that container kept its children as they were; the
   * target takes its share back when it had given it up (resetShares settles).
   * @param {Node} node
   * @param {Node | null} container where to go without an anchor
   * @param {Node | null} anchor
   * @param {string} position POSITION.BEFORE or POSITION.AFTER
   */
  _relocate(node, container, anchor, position) {
    const left = node.parentNode;
    const removed = this.detach(node);
    if (removed === null) return;
    const target = anchor ? anchor.parentNode : container;
    this.attach(node, target, anchor, position);
    if (removed.length === 0) this.resetShares(left);
    this.resetShares(target);
  }

  /**
   * Give the next sibling/parent/descendant on the tree based
   * on a given Meta.MotionDirection
   *
   * @param {Node} node
   * @param {Meta.MotionDirection} direction
   *
   * Credits: borrowed logic from tree.c of i3
   */
  next(node, direction) {
    if (!node) return null;
    let orientation = Utils.orientationFromDirection(direction);
    let position = Utils.positionFromDirection(direction);
    let previous = position === POSITION.BEFORE;

    const type = node.nodeType;

    switch (type) {
      case NODE_TYPES.ROOT:
        // Root is the top of the tree
        if (node.childNodes.length > 1) {
          if (previous) {
            return node.firstChild;
          } else {
            return node.lastChild;
          }
        } else {
          return node.firstChild;
        }
      case NODE_TYPES.WORKSPACE:
        // Let gnome-shell handle this?
        break;
      case NODE_TYPES.MONITOR: {
        // Find the next monitor
        const nodeWindow = this.findFirstNodeWindowFrom(node);
        return this.nextMonitor(nodeWindow, position, orientation);
      }
    }

    while (node && node.nodeType !== NODE_TYPES.WORKSPACE) {
      if (node.nodeType === NODE_TYPES.MONITOR) {
        return this.next(node, direction);
      }
      const parentNode = node.parentNode;
      // A detached/unrooted node (concurrent removal, malformed tree) can reach
      // the parent-walk without a WORKSPACE ancestor; reading parentNode.layout
      // would null-deref (forge-zyx3). Bail with null — every caller guards
      // `if (!next)`.
      if (!parentNode) return null;
      const parentOrientation = Utils.orientationFromLayout(parentNode.layout);

      if (parentNode.childNodes.length > 1 && orientation === parentOrientation) {
        // A floating window keeps its tree slot but has no tiling neighbour role:
        // step over it to the next tiled sibling.
        let next = previous ? node.previousSibling : node.nextSibling;
        while (next && next.isFloat()) next = previous ? next.previousSibling : next.nextSibling;
        if (next) {
          return next;
        }
      }
      node = node.parentNode;
    }
    return null;
  }

  nextMonitor(nodeWindow, position, orientation) {
    if (!nodeWindow || !nodeWindow.nodeValue) return null;
    // Use the built in logic to determine adjacent monitors
    let monitorDirection = Utils.directionFrom(position, orientation);
    // directionFrom returns undefined only when position is neither BEFORE nor
    // AFTER; without a direction there is no neighbour monitor to resolve.
    if (monitorDirection === undefined) return null;
    let targetMonitor = -1;
    let currentMonitor = nodeWindow.nodeValue.get_monitor();
    // forge-0qja: a window on no monitor (-1: just opened on Wayland) has no neighbour,
    // and Mutter crashes the shell looking one up for it.
    if (currentMonitor < 0) return null;
    targetMonitor = global.display.get_monitor_neighbor_index(currentMonitor, monitorDirection);
    // Bug #379 (forge-2zj): Mutter's neighbor lookup can return -1 for a monitor
    // that is geometrically adjacent (notably vertically-stacked monitors). Fall
    // back to a geometry-based neighbor before treating -1 as a true boundary.
    if (targetMonitor < 0) {
      targetMonitor = this._neighborMonitorByGeometry(currentMonitor, monitorDirection);
    }
    if (targetMonitor < 0) return targetMonitor;
    // A window can transiently report no workspace: then there is no target
    // monitor node to find.
    const workspace = nodeWindow.nodeValue.get_workspace();
    if (!workspace) return null;
    return this.monitorNode(workspace, targetMonitor);
  }

  /**
   * Find the nearest monitor adjacent to `currentMonitor` in the given
   * Meta.DisplayDirection, computed purely from monitor geometries. Used as a
   * fallback when get_monitor_neighbor_index() returns -1 for a real neighbor.
   * Returns the neighbor monitor index, or -1 when there is none.
   */
  _neighborMonitorByGeometry(currentMonitor, direction) {
    const cur = Utils.getMonitorGeometrySafe(currentMonitor);
    if (!cur) return -1;
    const count = global.display.get_n_monitors();
    const D = Meta.DisplayDirection;
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < count; i++) {
      if (i === currentMonitor) continue;
      const c = Utils.getMonitorGeometrySafe(i);
      if (!c) continue;
      const hOverlap = c.x < cur.x + cur.width && c.x + c.width > cur.x;
      const vOverlap = c.y < cur.y + cur.height && c.y + c.height > cur.y;
      let dist = -1;
      if (direction === D.UP && hOverlap && c.y < cur.y) dist = cur.y - c.y;
      else if (direction === D.DOWN && hOverlap && c.y > cur.y) dist = c.y - cur.y;
      else if (direction === D.LEFT && vOverlap && c.x < cur.x) dist = cur.x - c.x;
      else if (direction === D.RIGHT && vOverlap && c.x > cur.x) dist = c.x - cur.x;
      // Nearest edge wins; ties resolve to the lowest index (loop order).
      if (dist >= 0 && dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    return best;
  }

  findAncestorMonitor(node) {
    return this.findAncestor(node, NODE_TYPES.MONITOR);
  }

  findAncestor(node, ancestorType) {
    let ancestorNode;

    while (node && ancestorType && !node.isRoot()) {
      if (node.isType(ancestorType)) {
        ancestorNode = node;
        break;
      } else {
        node = node.parentNode;
      }
    }

    return ancestorNode;
  }

  nextVisible(node, direction) {
    if (!node) return null;
    let next = this.next(node, direction);
    // next() returns the numeric -1 sentinel at a monitor boundary (nextMonitor).
    // Normalize it to null so callers (e.g. _handleResizing) never mistake the
    // primitive -1 for a node and assign .percent on it.
    if (next === -1) return null;
    // forge-3cfd: this feeds the _handleResizing pair-walk (window.js:3409/3438)
    // synchronously pre-prune, so a finalized wrapper is truthy and `.minimized`
    // would throw here before minimizedWindow() is ever reached. Probe liveness;
    // a dead wrapper is skipped like a minimized one (walk past it).
    if (
      next &&
      next.nodeType === NODE_TYPES.WINDOW &&
      (!Utils.isWindowAlive(next.nodeValue) || next.nodeValue.minimized)
    ) {
      next = this.nextVisible(next, direction);
    }
    return next;
  }

  /**
   * Credits: i3-like split
   */
  // Returns the newly-created CON node when a container is actually created, and
  // null on every non-creating exit (FLOAT focus, single-child toggle, guards) so
  // callers can tell a real split from a no-op (forge-clsp).
  split(node, orientation, forceSplit = false) {
    if (!node) return null;
    let type = node.nodeType;

    if (type === NODE_TYPES.WINDOW && node.mode === Window.WINDOW_MODES.FLOAT) {
      return null;
    }

    if (!(type === NODE_TYPES.MONITOR || type === NODE_TYPES.CON || type === NODE_TYPES.WINDOW)) {
      return null;
    }

    let parentNode = node.parentNode;
    let numChildren = parentNode.childNodes.length;

    // toggle the split
    if (
      !forceSplit &&
      numChildren === 1 &&
      (parentNode.layout === LAYOUT_TYPES.HSPLIT || parentNode.layout === LAYOUT_TYPES.VSPLIT)
    ) {
      parentNode.layout =
        orientation === ORIENTATION_TYPES.HORIZONTAL ? LAYOUT_TYPES.HSPLIT : LAYOUT_TYPES.VSPLIT;
      this.attachNode = parentNode;
      return null;
    }

    // Push the node down into a new container in its place. The node itself
    // moves, so what holds it (the drag, a command's focus node) still holds
    // the node in the tree; removeChild takes its tab out of a group's strip.
    let newConNode = new Node(NODE_TYPES.CON, new St.Bin());
    newConNode.settings = this.settings;
    newConNode.layout =
      orientation === ORIENTATION_TYPES.HORIZONTAL ? LAYOUT_TYPES.HSPLIT : LAYOUT_TYPES.VSPLIT;
    newConNode.rect = node.rect;
    newConNode.percent = node.percent;
    const next = node.nextSibling;
    parentNode.removeChild(node);
    parentNode.insertBefore(newConNode, next);
    node.percent = 0.0;
    newConNode.appendChild(node);
    this.attachNode = newConNode;
    return newConNode;
  }

  swap(node, direction) {
    let nextSwapNode = this.next(node, direction);
    if (!nextSwapNode) {
      return;
    }
    let nodeSwapType = nextSwapNode.nodeType;

    switch (nodeSwapType) {
      case NODE_TYPES.WINDOW:
        break;
      case NODE_TYPES.CON:
      case NODE_TYPES.MONITOR:
        // The window showing in a tabbed/stacked group, not a hidden tab.
        nextSwapNode = this._selectFocusWindow(nextSwapNode, false);
        break;
    }

    let isNextNodeWin =
      nextSwapNode && nextSwapNode.nodeValue && nextSwapNode.nodeType === NODE_TYPES.WINDOW;
    if (isNextNodeWin) {
      if (!this.extWm.sameParentMonitor(node, nextSwapNode)) {
        // Cross-monitor swaps are not supported due to coordinate system complexity.
        // Attempting to swap windows across monitors can cause rendering issues.
        // This is a known limitation to ensure stability.
        return;
      }
      this.swapPairs(node, nextSwapNode);
    }
    return nextSwapNode;
  }

  swapPairs(fromNode, toNode, focus = true) {
    if (!(this._swappable(fromNode) && this._swappable(toNode))) return;

    // Bug #324 fix: Validate windows still exist (after sleep/resume).
    // A null nodeValue also skips now - it would crash on get_frame_rect below.
    if (!Utils.isWindowAlive(fromNode?.nodeValue)) {
      Logger.warn("swapPairs: fromNode window destroyed, skipping swap");
      return;
    }
    if (!Utils.isWindowAlive(toNode?.nodeValue)) {
      Logger.warn("swapPairs: toNode window destroyed, skipping swap");
      return;
    }

    // Swap the items in the array
    let parentForFrom = fromNode ? fromNode.parentNode : undefined;
    let parentForTo = toNode.parentNode;
    if (parentForTo && parentForFrom) {
      let nextIndex = toNode.index;
      let focusIndex = fromNode.index;

      // Bug #354 fix: Validate frame rects before swap
      let transferRect = fromNode.nodeValue.get_frame_rect();
      let transferToRect = toNode.nodeValue.get_frame_rect();
      if (!transferRect || !transferToRect) {
        Logger.warn("swapPairs: invalid frame rects");
        return;
      }

      let transferPercent = fromNode.percent;

      fromNode.percent = toNode.percent;
      toNode.percent = transferPercent;

      parentForTo.childNodes[nextIndex] = fromNode;
      fromNode.parentNode = parentForTo;
      parentForFrom.childNodes[focusIndex] = toNode;
      toNode.parentNode = parentForFrom;

      // move() unmaximizes, so a maximize Forge keeps (_keepsMaximizedTile) on the
      // focused fromNode (a directional swap or move, a swap drop) is left alone:
      // it stays maximized in its new slot, which the render skips. Its frame is
      // the whole monitor, so its partner takes its slot rect instead (left for
      // the render when there is none). toNode is never kept: fromNode takes focus below, and
      // the focus render then re-slices it. Only within one monitor, since an
      // unmoved window would stay on the old one.
      const keepsFrom =
        this.findAncestorMonitor(parentForFrom) === this.findAncestorMonitor(parentForTo) &&
        this.extWm._keepsMaximizedTile(fromNode);
      const fromSlot = keepsFrom ? fromNode.renderRect : transferRect;
      if (!keepsFrom) this.extWm.move(fromNode.nodeValue, transferToRect);
      if (fromSlot) this.extWm.move(toNode.nodeValue, fromSlot);

      if (focus) {
        // The fromNode is now on the parent-target
        Utils.safeRaise(fromNode.nodeValue);
        Utils.safeFocus(fromNode.nodeValue, global.get_current_time());
      }
    }
  }

  _swappable(node) {
    if (!node) return false;
    // forge-r63u: swapPairs (the sole caller) resolves its target via a raw
    // this.next() sibling on the directional move/swap keybinding paths, which
    // runs synchronously pre-prune and can hand back a finalized wrapper; this
    // read is upstream of swapPairs's own isWindowAlive guards (1789/1793), so a
    // dead sibling's `.minimized` would throw here first. A dead window is not
    // swappable by definition.
    // A floating window has no tiled slot to trade (i3 refuses to swap floating
    // windows too); swapping one would move it onto the tile and corrupt percents.
    if (
      node.nodeType === NODE_TYPES.WINDOW &&
      !node.isFloat() &&
      Utils.isWindowAlive(node.nodeValue) &&
      !node.nodeValue.minimized
    ) {
      return true;
    }
    return false;
  }

  /**
   * A subtree has left the tree for good: destroy the tabs of its nodes and the
   * decorations of its containers, whatever their layout now is.
   */
  _forgetRemoved(root) {
    const nodes = [root, ...root.getNodeByType(NODE_TYPES.WINDOW)];
    const cons = [...(root.isCon() ? [root] : []), ...root.getNodeByType(NODE_TYPES.CON)];
    for (const n of [...nodes, ...cons]) if (n.tab) n._destroyTab();
    for (const con of cons) con._destroyDecoration();
  }

  /**
   * Take `node` out of the tree for good: detach it, then destroy its tabs and
   * decorations.
   * @param {Node} node
   * @returns {boolean} whether it was in the tree
   */
  removeNode(node) {
    // Guard against an already-detached node: removeChild nulls parentNode after
    // detach, and a malformed/partially-built tree (or a reordered cleanup
    // sequence) can hand one in (forge-nmdo).
    if (!node || !node.parentNode) return false;
    const monitor = this.findAncestor(node, NODE_TYPES.MONITOR);
    if (this.detach(node) === null) return false;
    // MONITOR nodes persist with the workspace. When the last window closes,
    // reset the layout to this monitor's geometry-based default (forge-5ng:
    // portrait splits vertically, landscape horizontally) so the next windows
    // start from the right orientation instead of a leftover LayoutToggle. Not
    // in detach: a move empties the monitor only until attach (forge-mnpn).
    if (monitor?.childNodes.length === 0) {
      monitor.layout = this.extWm.determineSplitLayoutForRect(monitor.rect);
    }
    // forge-wrot: a removed window's tab (buttons, signals) goes with it; removeChild
    // keeps it, as a moved window keeps its tab.
    this._forgetRemoved(node);

    if (node === this.attachNode) {
      this.attachNode = null;
    } else {
      // Find the next focus node as attachNode
      this.attachNode = this.findNode(this.extWm.focusMetaWindow);
    }
    return true;
  }

  /**
   * Take `node` out of its container: the one way a node leaves one, for a
   * close (removeNode), a move, a drop and monocle. What it leaves behind is
   * settled here, as one rule:
   *  - each container the node leaves empty goes too, and so on up
   *    (forge-n48d): `vacated`, the container that keeps the rest, is the
   *    first one that still has children, or the monitor;
   *  - `vacated`'s other children fill its space (settle) and, when the node
   *    held a tile, a direction chosen there with Split has been used;
   *  - a tabbed group left with one tab returns to a split (auto-exit-tabbed);
   *  - a split is re-oriented by its shape (auto-reorient-on-close);
   *  - `vacated` left holding only a container is flattened (_collapse).
   * The node keeps its subtree and its tab: the caller puts it back with
   * attach() or forgets it (removeNode). A monitor or workspace never moves,
   * so detaching one is refused with a logged error (forge-dync).
   * @param {Node} node a WINDOW or CON node
   * @returns {Node[] | null} the containers taken out of the tree (already
   *   forgotten), or null when nothing was detached
   */
  detach(node) {
    if (!node?.parentNode) return null;
    if (!node.isWindow() && !node.isCon()) {
      logError(new Error(`a ${node.nodeType} node never leaves its parent`), "Forge: detach");
      return null;
    }
    // A floating window holds no tile, so it leaves no space to fill
    const heldTile = !node.isFloat();
    let vacated = node.parentNode;
    vacated.removeChild(node);
    const removed = [];
    while (vacated.isCon() && vacated.childNodes.length === 0) {
      const empty = vacated;
      vacated = empty.parentNode;
      vacated.removeChild(empty);
      removed.push(empty);
    }

    this.settle(vacated);
    // A tiled window left: a direction chosen here with Split has been used.
    if (heldTile && removed.length === 0) vacated.splitChosenFor = null;
    this._exitGroup(vacated);
    if (heldTile) this._reorientOnClose(vacated);
    const flattened = this._collapse(vacated);
    if (flattened) removed.push(flattened);

    removed.forEach((con) => this._forgetRemoved(con));
    if (removed.includes(this.attachNode)) this.attachNode = null;
    return removed;
  }

  /**
   * Put a detached `node` into `container`: before or after `anchor`, one of
   * its children, or first or last when there is none. Look the anchor up
   * after the detach, as a node the detach cannot have removed (the target
   * window or its group): a sibling read before it may be a container the
   * detach took out, and inserting before a node that is not a child loses
   * the window. The node arrives with no share and takes a fair one of
   * `container` (settle).
   * @param {Node} node a node detach() took out
   * @param {Node} container
   * @param {Node | null} anchor a child of `container`, or null
   * @param {string} position POSITION.BEFORE or POSITION.AFTER
   */
  attach(node, container, anchor = null, position = POSITION.AFTER) {
    const before = position === POSITION.BEFORE;
    let next = before ? container.firstChild : null;
    if (anchor) next = before ? anchor : anchor.nextSibling;
    container.insertBefore(node, next);
    node.percent = 0.0;
    node.keptShare = 0;
    this.settle(container);
  }

  /**
   * The one rule for a group a node left, after a close, a move or a drop
   * alike (forge-wtwb): with auto-exit-tabbed on, a tabbed group left with one
   * tab (singleOrNoTab) returns to a split. A stacked group stays stacked.
   * The group is the nearest at or above `container`: a container left
   * holding only floats is no longer a tab of the group around it (forge-u7iq).
   * @param {Node} container the container the node left
   */
  _exitGroup(container) {
    if (!this.settings.get_boolean("auto-exit-tabbed")) return;
    // Where windows do not tile they all float, so no child counts as a tab
    if (!this.tilesHere(container)) return;
    let group = container;
    // Up through containers that no longer hold a tile: each was a tab of the
    // container above it and is no longer one
    while (group.isCon() && !group.isStackedOrTabbed() && !group.holdsTile()) {
      group = group.parentNode;
    }
    if (group.isCon() && group.isTabbed() && group.singleOrNoTab()) {
      // forge-nl8: when auto-reorient-on-close is ON, derive the exit orientation
      // from the CONTAINER's own rect (portrait -> VSPLIT) instead of the focused
      // monitor's geometry. OFF keeps the prior monitor-based default exactly.
      // forge-ext/forge#563: back to the direction the group had as a split;
      // auto-reorient-on-close re-derives it from the container's shape.
      if (this.settings.get_boolean("auto-reorient-on-close")) {
        group.layout = this.extWm.determineSplitLayoutForRect(group.rect);
      } else {
        group.restoreSplitLayout(this.extWm.determineSplitLayout());
      }
      this.resetShares(group);
      group.lastTabFocus = null;
    }
  }

  /**
   * Flatten `container` when its only child is a container (_isConChain): the
   * child's children move up into it, keeping their shares, and it takes the
   * child's layout.
   * @param {Node} container
   * @returns {Node | null} the child it took out of the tree, not yet forgotten
   */
  _collapse(container) {
    if (!this._isConChain(container)) return null;
    const child = container.firstChild;
    // forge-gdsz: a stacked/tabbed child's decoration holds its children's tab
    // actors, and removeChild(child) below destroys it: reset each tab so it is
    // rebuilt under `container` instead of dangling (as removeChild does, forge-6asv).
    const wasStackedOrTabbed = child.isStackedOrTabbed();
    for (const grandchild of [...child.childNodes]) {
      if (wasStackedOrTabbed && grandchild.tab) grandchild._resetTabForReparent();
      child.removeChild(grandchild);
      container.appendChild(grandchild);
    }
    if (child.layout && child.layout !== LAYOUT_TYPES.ROOT) container.layout = child.layout;
    container.removeChild(child);
    if (this.attachNode === child) this.attachNode = container;
    return child;
  }

  /**
   * forge-nl8: opt-in re-orientation of a split container after a child closes.
   * Reads `auto-reorient-on-close` (default false). Only acts on a real split
   * container (HSPLIT/VSPLIT) so an explicit TABBED/STACKED layout is preserved.
   * determineSplitLayoutForRect is null-safe (falls back to monitor orientation).
   */
  _reorientOnClose(parentNode) {
    if (!this.settings.get_boolean("auto-reorient-on-close")) return;
    if (!parentNode || parentNode.nodeType !== NODE_TYPES.CON) return;
    if (parentNode.layout !== LAYOUT_TYPES.HSPLIT && parentNode.layout !== LAYOUT_TYPES.VSPLIT) {
      return;
    }
    parentNode.layout = this.extWm.determineSplitLayoutForRect(parentNode.rect);
  }

  /**
   * A container whose only child is a container, which adds a level and no
   * layout: it is flattened into one. A stacked or tabbed group whose only
   * child is a split is still the user's group, so it is not a chain.
   * @param {Node} node
   * @returns {boolean}
   */
  _isConChain(node) {
    if (!node.isCon?.() || node.childNodes.length !== 1) return false;
    const child = node.childNodes[0];
    return child.isCon() && !(node.isStackedOrTabbed() && !child.isStackedOrTabbed());
  }

  /**
   * Concise, throw-safe one-line description of a node for violation reports.
   * WINDOW values can be finalized Meta.Windows, so every access is guarded.
   * @param {Node} node
   * @returns {string}
   */
  _describeNode(node) {
    if (!node) return "<null>";
    let label = "";
    try {
      label = `${node.nodeType}#${node.index !== null ? node.index : "-"}`;
    } catch (e) {
      return "<unreadable-node>";
    }
    try {
      if (node.isWindow && node.isWindow()) {
        const w = node.nodeValue;
        const cls = w && w.get_wm_class ? w.get_wm_class() : "?";
        label += ` class:'${cls}'`;
      } else if (node.isMonitor && node.isMonitor()) {
        label += ` monitor:${node.monitorIndex}`;
      }
    } catch (e) {
      label += " <value-unreadable>";
    }
    return label;
  }

  /**
   * Dev-build structural invariant checker (forge-fhen.5). Walks the tree from
   * ROOT over childNodes/parentNode and collects EVERY structural violation of
   * the canonical rule set so the reparent/splice/single-parent corruption class
   * (forge-bomy, forge-v2yz, forge-mo27) surfaces at runtime instead of via
   * manual audit. This is the in-memory-tree subset of the e2e oracle in
   * tests/e2e/framework/bridge.js `fuzzCheckInvariants()`; the geometry-overlap
   * and shape-metrics checks stay there.
   *
   * Rules (all collected — the walk never stops at the first hit):
   *  - parent-ref:      a child's parentNode !== the container it hangs under
   *  - duplicate-node:  the same node object is reachable via two distinct paths
   *  - cycle:           a node is its own ancestor
   *  - depth-exceeded:  tree depth > 256 (pathological/backstop)
   *  - empty-con:       a CON node with zero children
   *  - con-chain:       a CON whose only child is a CON, except a stacked or
   *                     tabbed group over a split (_isConChain)
   *  - window-not-leaf: a WINDOW node with children
   *  - workspace-sync:  the root's children are not one WORKSPACE node per
   *                     Mutter workspace, in index order; the ref is the node at
   *                     the position that differs (the root when one is missing)
   *  - monitor-children: a workspace node's children are not one MONITOR node
   *                     per monitor index 0..n-1; the ref is the workspace node
   *  - share-sum:       a split container whose children's shares break the
   *                     share rule (_sharesValid)
   *
   * IMPORTANT: this method body is intentionally UNGATED (no `production`
   * check) so bridge.js — which runs against prod-built e2e images — can call
   * it at runtime. Only the render() call site is dev-gated.
   *
   * @returns {{rule: string, node: string, ref: Node}[]} one entry per
   *   violation; the returned array is empty for a healthy tree.
   */
  verifyIntegrity() {
    const violations = [];
    const add = (rule, node) =>
      violations.push({ rule, node: this._describeNode(node), ref: node });

    // seen: every node reached anywhere (identity) -> duplicate detection.
    // ancestors: the nodes on the CURRENT root->node path -> cycle detection.
    // Splitting the two lets us tell a DAG-style duplicate apart from a true
    // self-ancestor cycle. depth>256 returns before recursing deeper so a
    // pathologically deep (but acyclic) tree can't blow the JS stack.
    const seen = new Set();

    const walk = (node, parent, depth, ancestors) => {
      if (!node) return;
      if (ancestors.has(node)) {
        add("cycle", node);
        return;
      }
      if (seen.has(node)) {
        add("duplicate-node", node);
        return;
      }
      seen.add(node);
      if (depth > 256) {
        add("depth-exceeded", node);
        return;
      }
      if (parent !== null && node.parentNode !== parent) {
        add("parent-ref", node);
      }
      const children = node.childNodes || [];
      if (node.isCon && node.isCon() && children.length === 0) {
        add("empty-con", node);
      }
      if (this._isConChain(node)) {
        add("con-chain", node);
      }
      if (node.isWindow && node.isWindow() && children.length > 0) {
        add("window-not-leaf", node);
      }
      if (!this._sharesValid(node)) add("share-sum", node);
      ancestors.add(node);
      for (let i = 0; i < children.length; i++) {
        walk(children[i], node, depth + 1, ancestors);
      }
      ancestors.delete(node);
    };

    walk(this, null, 0, new Set());
    const wsManager = global.display.get_workspace_manager();
    const workspaceCount = wsManager.get_n_workspaces();
    for (let i = 0; i < Math.max(workspaceCount, this.childNodes.length); i++) {
      const node = this.childNodes[i];
      if (!node?.isWorkspace() || node.nodeValue !== wsManager.get_workspace_by_index(i)) {
        add("workspace-sync", node ?? this);
      }
    }
    const monitorCount = global.display.get_n_monitors();
    for (const wsNode of this.childNodes) {
      const indices = wsNode.childNodes
        .map((child) => (child.isMonitor() ? child.monitorIndex : -1))
        .sort((a, b) => a - b);
      if (indices.length !== monitorCount || indices.some((index, i) => index !== i)) {
        add("monitor-children", wsNode);
      }
    }
    return violations;
  }

  /**
   * The share rule, for a split container or monitor where windows tile
   * (tilesHere): the children that tile either all have no share (they split
   * the space evenly) or all have one, and those sum to 1; a child that does
   * not tile (a float, a minimized window, a container of those) has none.
   * A stacked or tabbed group's children keep theirs for when it is a split
   * again, and where nothing tiles every window keeps its share for when it
   * tiles again. The dragged tile holds its share, as settle counts it
   * (forge-00rh).
   * @param {Node} node
   * @returns {boolean}
   */
  _sharesValid(node) {
    if (!(node.isCon() || node.isMonitor()) || node.isStackedOrTabbed()) return true;
    if (!this.tilesHere(node)) return true;
    const children = node.childNodes;
    const tiled = this._shareHolders(children);
    if (children.some((child) => !tiled.includes(child) && child.percent)) return false;
    const shares = tiled.map((child) => child.percent || 0);
    if (shares.every((share) => share === 0)) return true;
    if (shares.some((share) => !(share > 0))) return false;
    return Math.abs(shares.reduce((a, b) => a + b, 0) - 1) <= SHARE_EPSILON;
  }

  /**
   * Whether windows tile where `node` is: tiling is on and neither its
   * workspace nor its monitor is set not to tile (workspace-skip-tile,
   * monitor-skip-tile). Elsewhere every window floats and keeps its share, so
   * a place that tiles again shows the sizes it had.
   * @param {Node} node
   * @returns {boolean}
   */
  tilesHere(node) {
    if (!(this.settings?.get_boolean("tiling-mode-enabled") ?? true)) return false;
    const monitor = this.findAncestorMonitor(node);
    if (!monitor) return true;
    if (Utils.inSkipList(this.settings, "monitor-skip-tile", monitor.monitorIndex)) return false;
    // By identity: the workspace's index is only its position in Mutter's list
    const wsManager = global.display.get_workspace_manager();
    for (let i = 0; i < wsManager.get_n_workspaces(); i++) {
      if (wsManager.get_workspace_by_index(i) === monitor.parentNode?.nodeValue) {
        return !Utils.inSkipList(this.settings, "workspace-skip-tile", i);
      }
    }
    return true;
  }

  render(from) {
    // Dev-build structural invariant check (forge-fhen.5). Runs BEFORE cleanTree()
    // (invoked below via the render pipeline) because cleanTree removes empty CONs
    // and flattens single-CON chains, which would mask exactly the corruption this
    // is meant to catch. Log-and-continue: never throw, just surface it.
    if (!production) {
      const violations = this.verifyIntegrity();
      if (violations.length) {
        // The throw-safe _describeNode strings in each violation already identify
        // the offending nodes; do NOT call debugParentNodes here — its unguarded
        // Meta.Window access can throw on a finalized window and its parentNode
        // walk would hang on the very cycle verifyIntegrity is detecting, both of
        // which would break this feature's own "never throw" contract.
        Logger.error(
          `render: tree integrity FAILED (${violations.length}) from ${from || "?"}: ` +
            violations.map((v) => `${v.rule} @ ${v.node}`).join("; ")
        );
      }
    }
    Logger.debug(`render tree ${from ? "from " + from : ""}`);
    this.processNode(this);
    this.apply(this);
    // cleanTree() may mutate the structure (orphan/invalid removal or single-child
    // CON flatten). When it does, own the single re-layout here so a flatten-only
    // mutation isn't left with stale renderRects (forge-tdap).
    if (this.cleanTree()) {
      this.processNode(this);
      this.apply(this);
    }
    Logger.debug(`*********************************************`);
  }

  apply(node) {
    if (!node) return;
    let tiledChildren = node
      .getNodeByMode(Window.WINDOW_MODES.TILE)
      // forge-fw8: a fullscreen window keeps mode TILE; never re-slice it to its
      // split rect (that shifts/crops it over Mutter's full-monitor geometry).
      // forge-dyt2: likewise leave a maximize Forge keeps (_keepsMaximizedTile)
      // alone — move() would unmaximize it on every render, silently reverting it.
      .filter(
        (t) =>
          t.nodeType === NODE_TYPES.WINDOW &&
          t !== this.dragged &&
          !(t.nodeValue.is_fullscreen && t.nodeValue.is_fullscreen()) &&
          !this.extWm._keepsMaximizedTile(t)
      );
    tiledChildren.forEach((w) => {
      if (w.renderRect) {
        if (w.renderRect.width > 0 && w.renderRect.height > 0) {
          let metaWin = w.nodeValue;
          this.extWm.move(metaWin, w.renderRect);
        } else {
          Logger.debug(`ignoring apply for ${w.renderRect.width}x${w.renderRect.height}`);
        }
      }
    });
  }

  /**
   * Self-heal against dead window nodes (found during the forge-4b6 sweep).
   * A missed actor-destroy (node removal lives in windowDestroy, racy vs
   * Mutter unref'ing the Meta.Window right after "unmanaged" on Wayland fast
   * close) can leave a WINDOW node whose wrapper is finalized. Any property
   * access on it throws, which would kill every subsequent render tree-wide
   * (processFloats/apply walk all workspaces) with no recovery path. GJS
   * cannot finalize a GObject mid-callback, so one prune at render start
   * makes the whole pass safe and converges any missed removal at the next
   * render.
   */
  pruneDeadWindows() {
    const dead = this.getNodeByType(NODE_TYPES.WINDOW).filter(
      (w) => !Utils.isWindowAlive(w.nodeValue)
    );
    dead.forEach((w) => this.removeNode(w));
    if (dead.length > 0) Logger.warn(`pruned ${dead.length} dead window node(s)`);
  }

  cleanTree() {
    // Phase 1: remove any cons with empty children
    const orphanCons = this.getNodeByType(NODE_TYPES.CON).filter((c) => c.childNodes.length === 0);
    const hasOrphanCons = orphanCons.length > 0;

    orphanCons.forEach((o) => {
      this.removeNode(o);
    });

    const invalidWindows = this.getNodeByType(NODE_TYPES.WINDOW).filter((w) =>
      Utils.isDesktopWindow(w.nodeValue)
    );

    invalidWindows.forEach((w) => {
      this.removeNode(w);
    });

    // Phase 2: Flatten nested single-child containers
    // [con[con[con[window]]]] --> [con[window]]
    let didFlatten = false;
    let chain;
    while ((chain = this.getNodeByType(NODE_TYPES.CON).find((c) => this._isConChain(c)))) {
      this._forgetRemoved(this._collapse(chain));
      didFlatten = true;
    }

    // Report whether the structure changed so render() can re-layout exactly once.
    // Flatten-only mutations previously skipped re-layout, stranding stale
    // renderRects until an unrelated later render (forge-tdap).
    return hasOrphanCons || invalidWindows.length > 0 || didFlatten;
  }

  /**
   * Per-title-bar height (DPI-scaled) for stacked/tabbed decorations (forge-1a5).
   * Read live so the prefs spinner takes effect without an extension reload.
   * The schema clamps the value to >= 1 so it never collides with the
   * stackedHeight === 0 "decoration hidden" path.
   */
  stackedBarHeight() {
    return this.settings.get_uint("stacked-tab-bar-height") * Utils.dpi();
  }

  /**
   * Where the stacked/tabbed title bar sits within its container: "top"
   * (default) or "bottom" (forge-drf). Read live so the prefs dropdown takes
   * effect without an extension reload. Anything other than "bottom" is treated
   * as "top" so an empty/unknown value falls back safely.
   */
  tabPosition() {
    return this.settings.get_string("tab-position") === "bottom" ? "bottom" : "top";
  }

  /**
   * Flip a decoration's content/bar anchors for "top" vs "bottom" (forge-drf).
   * Shared by processStacked/processTabbed and _applyDecorationRect so the three
   * Y anchors that must move together cannot drift. `barSize` is the caller's
   * ALREADY-CAPPED bar span (stacked passes totalBars, tabbed passes
   * stackedHeight) — this helper does NOT re-apply the forge-aydd clamp; the
   * caller still owns the `Math.max(height - barSize, 1)` content-height guard.
   *   top:    content below the bar (contentY = rectY + barSize), bar at rectY.
   *   bottom: content at the top (contentY = rectY), bar pinned to the bottom.
   */
  decorationLayout(rectY, height, barSize, position) {
    if (position === "bottom") {
      return { contentY: rectY, decorationY: rectY + height - barSize };
    }
    return { contentY: rectY + barSize, decorationY: rectY };
  }

  /**
   *
   * Credits: Do the i3-like calculations
   *
   */
  processNode(node) {
    if (!node) return;

    // Render the Root, Workspace and Monitor
    // For now, we let them render their children recursively
    if (node.nodeType === NODE_TYPES.ROOT) {
      node.childNodes.forEach((child) => {
        this.processNode(child);
      });
    }

    if (node.nodeType === NODE_TYPES.WORKSPACE) {
      node.childNodes.forEach((child) => {
        this.processNode(child);
      });
    }

    let params = {};

    if (node.nodeType === NODE_TYPES.MONITOR || node.nodeType === NODE_TYPES.CON) {
      // The workarea from Meta.Window's assigned monitor
      // is important so it computes to `remove` the panel size
      // really well. However, this type of workarea would only
      // appear if there is window present on the monitor.
      if (node.childNodes.length === 0) {
        return;
      }

      // If monitor, get the workarea
      if (node.nodeType === NODE_TYPES.MONITOR) {
        // The workspace this monitor node belongs to, not always the active one
        let workspace = node.parentNode.nodeValue;
        let monitorArea = workspace.get_work_area_for_monitor(node.monitorIndex);
        if (!monitorArea) return; // there is no visible child window
        node.rect = this.applyMargins(monitorArea);
        node.rect = this.processGap(node);
      }

      let tiledChildren = this.getTiledChildren(node.childNodes);
      let sizes = this.computeSizes(node, tiledChildren);

      params.sizes = sizes;
      let showTabs = this.settings.get_boolean("showtab-decoration-enabled");
      params.stackedHeight = showTabs ? this.stackedBarHeight() : 0;
      params.tiledChildren = tiledChildren;

      let decoration = node.decoration;

      if (decoration) {
        let decoChildren = decoration.get_children();
        decoChildren.forEach((decoChild) => {
          decoration.remove_child(decoChild);
        });
      }

      tiledChildren.forEach((child, index) => {
        // A monitor can contain a window or container child
        if (node.layout === LAYOUT_TYPES.HSPLIT || node.layout === LAYOUT_TYPES.VSPLIT) {
          this.processSplit(node, child, params, index);
        } else if (node.layout === LAYOUT_TYPES.STACKED) {
          // Bug #57 (forge-37r): nested CON children need their own header tab.
          if (child.isCon()) child._ensureConTab();
          this.processStacked(node, child, params, index);
        } else if (node.layout === LAYOUT_TYPES.TABBED) {
          // Bug #57 (forge-37r): nested CON children need their own header tab.
          if (child.isCon()) child._ensureConTab();
          this.processTabbed(node, child, params, index);
        }
        this.processNode(child);
      });
    }

    if (node.isWindow()) {
      if (!node.rect) {
        const wa = Utils.getWorkAreaSafe(node.nodeValue);
        if (wa) node.rect = wa;
      }
      // A monitor-less window (get_monitor() === -1) leaves node.rect unset;
      // processGap dereferences node.rect, so skip it and let a later render —
      // once Mutter assigns a monitor — produce the renderRect. forge-tpgh.
      if (node.rect) node.renderRect = this.processGap(node);
    }
  }

  /**
   * Forge processes both non-Window and Window gaps
   */
  processGap(node) {
    let nodeWidth = node.rect.width;
    let nodeHeight = node.rect.height;
    let nodeX = node.rect.x;
    let nodeY = node.rect.y;
    let gap = this.extWm.calculateGaps(node);

    // Bug #411 fix: Skip gaps for Waydroid (non-standard frame extents)
    if (node.isWindow() && node.nodeValue) {
      const wmClass = node.nodeValue.get_wm_class();
      if (wmClass && wmClass.toLowerCase().includes("waydroid")) {
        return { x: nodeX, y: nodeY, width: nodeWidth, height: nodeHeight };
      }
    }

    if (nodeWidth > gap * 2 && nodeHeight > gap * 2) {
      nodeX += gap;
      nodeY += gap;

      nodeWidth -= gap * 2;
      nodeHeight -= gap * 2;
    }
    return { x: nodeX, y: nodeY, width: nodeWidth, height: nodeHeight };
  }

  /**
   * Apply screen edge margins from settings to the work area rect.
   * This shrinks the available tiling area to avoid overlapping auto-hide panels/docks.
   * @param {Object} rect - The work area rectangle {x, y, width, height}
   * @returns {Object} - The adjusted rectangle with margins applied
   */
  applyMargins(rect) {
    const marginTop = this.settings.get_uint("window-margin-top");
    const marginBottom = this.settings.get_uint("window-margin-bottom");
    const marginLeft = this.settings.get_uint("window-margin-left");
    const marginRight = this.settings.get_uint("window-margin-right");

    return {
      x: rect.x + marginLeft,
      y: rect.y + marginTop,
      width: rect.width - marginLeft - marginRight,
      height: rect.height - marginTop - marginBottom,
    };
  }

  processSplit(node, child, params, index) {
    let layout = node.layout;
    let nodeRect = node.rect;
    let nodeWidth;
    let nodeHeight;
    let nodeX;
    let nodeY;

    if (layout === LAYOUT_TYPES.HSPLIT) {
      nodeWidth = params.sizes[index];
      nodeHeight = nodeRect.height;
      nodeX = nodeRect.x;
      if (index != 0) {
        let i = 1;
        while (i <= index) {
          nodeX += params.sizes[i - 1];
          i++;
        }
      }
      nodeY = nodeRect.y;
    } else if (layout === LAYOUT_TYPES.VSPLIT) {
      nodeWidth = nodeRect.width;
      nodeHeight = params.sizes[index];
      nodeX = nodeRect.x;
      nodeY = nodeRect.y;
      if (index != 0) {
        let i = 1;
        while (i <= index) {
          nodeY += params.sizes[i - 1];
          i++;
        }
      }
    }

    child.rect = {
      x: nodeX,
      y: nodeY,
      width: nodeWidth,
      height: nodeHeight,
    };
  }

  /**
   * Size/position the stacked or tabbed decoration host and attach the child's
   * tab (forge-u8ni). Both layouts share the gap/border probe, the adjust math,
   * the guarded set_size/set_position + show/hide, the _destroyDecoration()
   * self-heal, and the tab add — they differ only in the decoration's bar
   * dimension (`barSize`) and whether the tab y-expands to fill a vertical
   * column (`tabExpand`). Orientation and the child rect stay caller-side. A
   * placement or self-heal fix belongs here, once, so the two layouts cannot
   * drift.
   */
  _applyDecorationRect(node, child, params, barSize, tabExpand) {
    let gap = this.extWm.calculateGaps(node);
    let renderRect = this.processGap(node);
    let position = this.tabPosition();
    // Only window actors carry a themed border; a CON header tab contributes none
    // (forge-37r) — guard so CON children don't throw on a null border.
    let borderWidth =
      child.isWindow() && child.actor && child.actor.border
        ? child.actor.border.get_theme_node().get_border_width(St.Side.TOP)
        : 0;

    let adjust = DECORATION_ADJUST_FACTOR * Utils.dpi();
    let adjustWidth = renderRect.width + (borderWidth * 2 + gap) / adjust;
    let adjustX = renderRect.x - (gap + borderWidth * 2) / (adjust * 2);
    // Top keeps the original gap/adjust nuance (don't regress pixel placement);
    // bottom pins the bar to the container's lower edge (forge-drf). The helper
    // owns the bottom anchor; the top branch keeps its existing adjust term.
    let adjustY =
      position === "bottom"
        ? this.decorationLayout(renderRect.y, renderRect.height, barSize, position).decorationY
        : gap === 0
        ? renderRect.y
        : renderRect.y - adjust;

    // Callers reach this only inside `if (node.decoration && ...)`, so the host
    // is non-null here. The try/catch — not a null-check — is the Bug #303 /
    // forge-s7qo defense: a throw self-heals via _destroyDecoration so the tab
    // bar recreates next render instead of vanishing for the rest of the session.
    let decoration = node.decoration;
    try {
      decoration.set_size(adjustWidth, barSize);
      decoration.set_position(adjustX, adjustY);
      if (params.tiledChildren.length > 0 && params.stackedHeight !== 0) {
        decoration.show();
      } else {
        decoration.hide();
      }
      // Attach the tab. y_expand differs by layout: a stacked column stretches
      // each tab over its share of the vertical strip; a horizontal tab row does
      // not (reset it in case this tab was just toggled over from stacked).
      if (child.tab && !decoration.contains(child.tab)) {
        // A keyboard swap (swapPairs) reparents the WINDOW node without detaching its
        // tab, so the tab may still be parented in the PREVIOUS container's decoration.
        // add_child asserts the child is unparented; the !contains() guard above only
        // rules out THIS decoration, so detach from any other parent first to avoid
        // "clutter_actor_add_child: assertion 'child->priv->parent == NULL'" (forge-bomy).
        const tabParent = child.tab.get_parent();
        if (tabParent) tabParent.remove_child(child.tab);
        child.tab.y_expand = tabExpand;
        decoration.add_child(child.tab);
      }
    } catch (e) {
      Logger.warn(`Failed to update decoration: ${e}`);
      // Destroy the orphaned header before nulling: _createDecoration's
      // contains() guard tests the NEW actor, so the old St.BoxLayout would
      // otherwise stay parented in window_group forever (forge-ogmd). A second
      // throw on a finalized actor must not escape the render loop.
      node._destroyDecoration();
    }
    child.render();
  }

  /**
   * Ensure `node` has a decoration host laid out as a column (`vertical`) or a
   * row. Shared by processStacked (vertical column) and processTabbed (row).
   *
   * The _createDecoration call doubles as the forge-s7qo self-heal: it is
   * otherwise only invoked from the Node constructor, so without recreating it
   * here a single decoration throw (nulled in _applyDecorationRect's catch) would
   * leave the tab bar gone for the rest of the session. It early-returns when a
   * decoration already exists, so it is a no-op on the normal path.
   *
   * Setting the orientation every render also re-homes a host just toggled
   * between stacked and tabbed. St.BoxLayout.vertical was replaced by
   * `orientation` on GNOME 48 and removed on 51; Compat.stBoxOrientation picks
   * whichever property the running shell has.
   */
  _ensureDecoration(node, vertical) {
    if (!node.decoration) node._createDecoration();
    Object.assign(node.decoration, Compat.stBoxOrientation(vertical));
  }

  processStacked(node, child, params, _index) {
    // Mirror processTabbed, but lay the per-child header tabs out as a vertical
    // column (i3 "stacked"): N title bars at the top, the focused window fills the
    // area below them. Reuses the same tab actors (_createWindowTab/_ensureConTab)
    // and decoration host as tabbed.
    this._ensureDecoration(node, true);

    let nodeRect = node.rect;
    let stackHeight = params.stackedHeight;
    let count = params.tiledChildren.length;
    let totalBars = stackHeight * count;

    // forge-aydd: when the title-bar column is taller than the container (many
    // stacked headers), cap the content offset so the window stays inside the
    // container instead of being pushed off the bottom. The decoration keeps the
    // full (uncapped) totalBars height below — i3 squeezes the content, not the
    // header column. Clamp at 0 so a degenerate (<=0) container height never
    // produces a negative offset.
    let cappedBars = Math.min(totalBars, Math.max(nodeRect.height - 1, 0));

    // Every child gets the same area beside the title-bar column; the focused one is
    // raised on top (focus handling lives in getFocusOnAttach/findNextFocus). The
    // helper flips the content anchor for tab-position top vs bottom (forge-drf);
    // the content HEIGHT is the same either way (the bar span is cappedBars).
    let { contentY } = this.decorationLayout(
      nodeRect.y,
      nodeRect.height,
      cappedBars,
      this.tabPosition()
    );
    child.rect = {
      x: nodeRect.x,
      y: contentY,
      width: nodeRect.width,
      // Guard against a degenerate negative height when many stacked headers
      // exceed the container (i3 has the same too-many-headers limit).
      height: Math.max(nodeRect.height - cappedBars, 1),
    };

    if (node.decoration && (child.isWindow() || child.isCon())) {
      // Stacked: the decoration spans the full N-bar column height; each tab
      // y-expands to share that column.
      this._applyDecorationRect(node, child, params, totalBars, true);
    }
  }

  processTabbed(node, child, params, _index) {
    this._ensureDecoration(node, false);

    let layout = node.layout;
    let nodeRect = node.rect;
    let nodeWidth;
    let nodeHeight;
    let nodeX;
    let nodeY;

    if (layout === LAYOUT_TYPES.TABBED) {
      nodeWidth = nodeRect.width;
      nodeX = nodeRect.x;
      nodeY = nodeRect.y;
      nodeHeight = nodeRect.height;

      let alwaysShowDecorationTab = true;

      if (node.childNodes.length > 1 || alwaysShowDecorationTab) {
        // Flip the content anchor for tab-position top vs bottom (forge-drf); the
        // tabbed bar span is stackedHeight (single row). The content HEIGHT is the
        // same either way — only the anchor moves.
        ({ contentY: nodeY } = this.decorationLayout(
          nodeRect.y,
          nodeRect.height,
          params.stackedHeight,
          this.tabPosition()
        ));
        // forge-aydd: never let a sub-tab-bar-height container yield a negative height.
        nodeHeight = Math.max(nodeRect.height - params.stackedHeight, 1);
        if (node.decoration && (child.isWindow() || child.isCon())) {
          // Tabbed: the decoration is a single tab-strip row; the tab does not
          // y-expand (it distributes along the horizontal strip).
          this._applyDecorationRect(node, child, params, params.stackedHeight, false);
        }
      }

      child.rect = {
        x: nodeX,
        y: nodeY,
        width: nodeWidth,
        height: nodeHeight,
      };
    }
  }

  computeSizes(node, childItems) {
    let sizes = [];
    let orientation = Utils.orientationFromLayout(node.layout);
    let totalSize =
      orientation === ORIENTATION_TYPES.HORIZONTAL ? node.rect.width : node.rect.height;
    // While a tile under the node is dragged its siblings share the space equally
    let grabTiled = !!this.dragged && node.contains(this.dragged);
    const percents = childItems.map((childNode) =>
      childNode.percent && childNode.percent > 0.0 && !grabTiled
        ? childNode.percent
        : 1.0 / childItems.length
    );
    // A child that does not tile can still hold a share (a maximized window, one
    // minimized without the shell's minimize signal, or one given 1/n when its
    // siblings had none), so the others' percents can sum to less than 1: scale
    // them up together (the #330 fold below gave all that space to one of them)
    const percentTotal = percents.reduce((a, b) => a + b, 0);
    percents.forEach((percent, index) => {
      sizes[index] = Math.floor((percent / percentTotal) * totalSize);
    });

    // forge-s6g: honor window minimum sizes by redistributing space (i3-style).
    // Only real splits place windows side-by-side; STACKED/TABBED give each
    // window the full container, so minimums can't be violated there. Skipped
    // during a grab (a drag must not fight min-resize) and inert when no child
    // reports a minimum in the split orientation.
    const isSplit = node.layout === LAYOUT_TYPES.HSPLIT || node.layout === LAYOUT_TYPES.VSPLIT;
    let mins = [];
    let minTotal = 0;
    if (isSplit && !grabTiled) {
      mins = childItems.map((childNode) => this._minSizeInOrientation(childNode, orientation));
      minTotal = mins.reduce((a, b) => a + b, 0);
      if (minTotal > 0) {
        this._redistributeForMinSizes(sizes, mins, minTotal, totalSize);
      }
    }

    // Bug #330 fix: Ensure total allocated size equals parent size. Fold the
    // rounding remainder onto the child with the most slack above its minimum
    // (legacy: the last child) so a min-constrained child is never pushed back
    // below its minimum by the correction.
    let totalAllocated = sizes.reduce((a, b) => a + b, 0);
    if (totalAllocated !== totalSize) {
      let foldIndex = minTotal > 0 ? this._mostShrinkableIndex(sizes, mins) : sizes.length - 1;
      sizes[foldIndex] += totalSize - totalAllocated;
    }
    return sizes;
  }

  // forge-s6g / forge-sbw3: minimum size of a node measured along the fixed
  // query axis (always the outer split's orientation). A WINDOW reports its own
  // size hint; a CON projects its tiled descendants' minimums — summed when the
  // CON splits along the query axis (children sit side-by-side), maxed otherwise
  // (perpendicular split, STACKED or TABBED, where children overlap on the axis).
  _minSizeInOrientation(node, orientation) {
    if (node.isWindow()) {
      // Also reached from a resize (_clampPairSize), before any render has pruned
      // a neighbour whose wrapper is finalized (hazards.md class 2)
      if (!Utils.isWindowAlive(node.nodeValue)) return 0;
      const hints = Compat.getMinFrameSize(node.nodeValue);
      if (!hints) return 0;
      const min = orientation === ORIENTATION_TYPES.HORIZONTAL ? hints.min_width : hints.min_height;
      // A slot includes the gap on both sides of the window (processGap)
      return min > 0 ? min + this.extWm.calculateGaps(node) * 2 : 0;
    }
    if (node.isCon()) {
      const children = this.getTiledChildren(node.childNodes);
      if (children.length === 0) return 0;
      const mins = children.map((child) => this._minSizeInOrientation(child, orientation));
      const sideBySide =
        (node.layout === LAYOUT_TYPES.HSPLIT || node.layout === LAYOUT_TYPES.VSPLIT) &&
        Utils.orientationFromLayout(node.layout) === orientation;
      if (sideBySide) return mins.reduce((a, b) => a + b, 0);
      // A stacked or tabbed group's title bars sit above its windows: count them
      // too, or the windows get laid out below their minimum height
      let bars = 0;
      if (
        orientation === ORIENTATION_TYPES.VERTICAL &&
        node.isStackedOrTabbed() &&
        this.settings.get_boolean("showtab-decoration-enabled")
      ) {
        bars = this.stackedBarHeight() * (node.isStacked() ? children.length : 1);
      }
      return mins.reduce((a, b) => Math.max(a, b), 0) + bars;
    }
    return 0;
  }

  // forge-s6g: floor each child at its minimum and shrink the slack-bearing
  // siblings proportionally to absorb the deficit, preserving the total.
  _redistributeForMinSizes(sizes, mins, minTotal, totalSize) {
    // Container can't satisfy every minimum: fall back to a min-proportional
    // split so nothing goes negative and the column still fills the parent.
    if (minTotal >= totalSize) {
      for (let i = 0; i < sizes.length; i++) {
        // Guarantee at least 1px: a child with min 0 would otherwise floor to 0,
        // and apply() skips zero-size rects so the window is never placed and
        // keeps stale geometry overlapping its siblings (forge-l8av).
        sizes[i] = Math.max(1, Math.floor((mins[i] / minTotal) * totalSize));
      }
      // Trim any over-allocation (the +1 floors / rounding) off the largest
      // children down to totalSize, never below 1, so the sum stays exact and the
      // #330 remainder-fold in computeSizes() can't push a floored child back to 0.
      let over = sizes.reduce((a, b) => a + b, 0) - totalSize;
      while (over > 0) {
        let idx = -1;
        let best = 1;
        for (let i = 0; i < sizes.length; i++) {
          if (sizes[i] > best) {
            best = sizes[i];
            idx = i;
          }
        }
        if (idx === -1) break; // every child already at the 1px floor
        sizes[idx]--;
        over--;
      }
      return;
    }
    let deficit = 0;
    let slackTotal = 0;
    for (let i = 0; i < sizes.length; i++) {
      if (sizes[i] < mins[i]) deficit += mins[i] - sizes[i];
      else slackTotal += sizes[i] - mins[i];
    }
    if (deficit === 0) return;
    // Raise constrained children to their minimum.
    for (let i = 0; i < sizes.length; i++) {
      if (sizes[i] < mins[i]) sizes[i] = mins[i];
    }
    if (slackTotal <= 0) return;
    // Shrink the slack-bearing children proportionally, never below their min.
    // slackTotal always exceeds the deficit here (totalSize - minTotal > 0), so
    // the deficit is fully absorbed; any rounding leftover is reconciled by the
    // Bug #330 correction in computeSizes().
    for (let i = 0; i < sizes.length && deficit > 0; i++) {
      const slack = sizes[i] - mins[i];
      if (slack <= 0) continue;
      const take = Math.min(slack, Math.round((deficit * slack) / slackTotal));
      sizes[i] -= take;
    }
  }

  // forge-s6g: index of the child with the most room above its minimum, used as
  // the safe target for the Bug #330 rounding remainder.
  _mostShrinkableIndex(sizes, mins) {
    let best = 0;
    let bestSlack = -Infinity;
    for (let i = 0; i < sizes.length; i++) {
      const slack = sizes[i] - (mins[i] || 0);
      if (slack > bestSlack) {
        bestSlack = slack;
        best = i;
      }
    }
    return best;
  }

  findFirstNodeWindowFrom(node) {
    let results = node.getNodeByType(NODE_TYPES.WINDOW);
    if (results.length > 0) {
      return results[0];
    }
    return null;
  }

  /**
   * The children of a container that hold a share: a window that tiles, or a
   * container holding one. Unlike getTiledChildren, the dragged tile counts:
   * the drag takes it out of the layout, not out of its place.
   * @param {Node[]} children
   * @returns {Node[]}
   */
  _shareHolders(children) {
    return children.filter((child) => this._holdsShare(child));
  }

  /** @param {Node} node */
  _holdsShare(node) {
    if (node.isWindow()) {
      // A finalized wrapper throws on any read, and a dead window holds no tile
      if (!Utils.isWindowAlive(node.nodeValue)) return false;
      return !node.isFloat() && !node.nodeValue.minimized;
    }
    return node.isCon() && node.childNodes.some((child) => this._holdsShare(child));
  }

  /**
   * Settle the shares of `container`'s children, and of each container's
   * above it up to its monitor, by the share rule (_sharesValid), after
   * anything that changed which of them tile or where they are:
   *  - a child that holds no tile (a float, a minimized window, a container of
   *    those) has no share;
   *  - a tile with no share beside tiles that have one is new there (it opened,
   *    arrived, or tiles again): k of n such tiles take 1/n each and the others
   *    keep their proportions in the rest (i3's con_fix_percent, k times). One
   *    that kept its share while it floated (keepShare) takes that instead;
   *  - shares that no longer sum to 1 (one gave its share up) are scaled to,
   *    unless they are within a resize's rounding of it (SHARE_EPSILON).
   * Tiles that all have no share split evenly and keep none. A stacked or
   * tabbed group's children keep theirs for when it is a split again; where
   * windows do not tile (tilesHere) every child keeps its share for when they
   * tile again. A monitor's own share is never touched (Bug #470).
   * @param {Node | null | undefined} container
   */
  settle(container) {
    if (!container || !this.tilesHere(container)) return;
    for (let con = container; con && (con.isCon() || con.isMonitor()); con = con.parentNode) {
      if (!con.isStackedOrTabbed()) this._settleChildren(con);
      if (con.isMonitor()) return;
    }
  }

  /**
   * Keep the share of a tile that is about to float, for when it tiles again in
   * the same container (settle), or with `keep` false forget one kept before.
   * @param {Node} node a WINDOW node
   * @param {boolean} keep
   */
  keepShare(node, keep) {
    node.keptShare = keep && node.percent < 1 ? node.percent : 0;
  }

  /** @param {Node} con */
  _settleChildren(con) {
    const tiles = this._shareHolders(con.childNodes);
    for (const child of con.childNodes) if (!tiles.includes(child)) child.percent = 0.0;
    const held = tiles.filter((child) => child.percent > 0);
    for (const child of tiles) {
      if (!child.keptShare) continue;
      if (!(child.percent > 0) && held.length > 0) {
        const rest = held.reduce((sum, other) => sum + other.percent, 0);
        held.forEach((other) => (other.percent *= (1 - child.keptShare) / rest));
        child.percent = child.keptShare;
        held.push(child);
      }
      child.keptShare = 0;
    }
    const fresh = tiles.filter((child) => !(child.percent > 0));
    fresh.forEach((child) => (child.percent = 0.0));
    if (held.length === 0) return;
    const total = held.reduce((sum, child) => sum + child.percent, 0);
    if (fresh.length > 0) {
      const scale = (tiles.length - fresh.length) / tiles.length / total;
      held.forEach((child) => (child.percent *= scale));
      fresh.forEach((child) => (child.percent = 1.0 / tiles.length));
    } else if (Math.abs(total - 1) > SHARE_EPSILON) {
      held.forEach((child) => (child.percent /= total));
    }
  }

  /**
   * Make a window float (WINDOW_MODES.FLOAT) or tile (TILE). The node's float
   * setter pins or unpins it as Forge's float pin (pin.js); with `pin: false`
   * only the mode is written (tiling turned off floats every window and leaves
   * the pins to _pinAllWithTilingOff). Its share follows at the next settle:
   * the render's processFloats settles every window's container once all the
   * modes are decided, so windows that tile again together each take a share
   * against the others, where settling one at a time would leave the ones not
   * yet flipped none.
   * @param {Node} node a WINDOW node
   * @param {"FLOAT" | "TILE" | "DEFAULT"} mode a WINDOW_MODES value
   * @param {{pin?: boolean}} [options]
   */
  setMode(node, mode, { pin = true } = {}) {
    if (pin) node.float = mode === Window.WINDOW_MODES.FLOAT;
    else node.mode = mode;
  }

  /**
   * Even out the shares of `container`'s children (a new layout there, a move
   * or a drop into it, WindowResetSizes), then settle.
   * @param {Node | null | undefined} container
   */
  resetShares(container) {
    if (!container) return;
    container.childNodes.forEach((child) => (child.percent = 0.0));
    this.settle(container);
  }

  /**
   * Give children of `container` the shares a resize asks for, then settle
   * that container: the shares of its tiles that a resize leaves within
   * rounding of 1 stay as they are, so no edge the user did not move moves.
   * @param {Node} container
   * @param {Map<Node, number>} shares
   */
  setShares(container, shares) {
    for (const [child, share] of shares) child.percent = share;
    if (this.tilesHere(container) && !container.isStackedOrTabbed()) {
      this._settleChildren(container);
    }
  }

  debugParentNodes(node) {
    if (node) {
      if (node.parentNode) {
        this.debugParentNodes(node.parentNode);
      }
      this.debugNode(node);
    }
  }

  debugNode(node) {
    let spacing = "";
    let dashes = "-->";
    let level = node.level;
    for (let i = 0; i < level; i++) {
      let parentSpacing = i === 0 ? " " : "|";
      spacing += `${parentSpacing}   `;
    }
    let rootSpacing = level === 0 ? "#" : "*";

    let attributes = "";

    if (node.isWindow && node.isWindow()) {
      let metaWindow = node.nodeValue;
      attributes += `class:'${metaWindow.get_wm_class()}',title:'${
        metaWindow.title
      }',string:'${metaWindow}'${metaWindow === this.extWm.focusMetaWindow ? " FOCUS" : ""}`;
    } else if (node.isCon() || node.isMonitor() || node.isWorkspace()) {
      attributes += `${node.nodeValue}`;
      if (node.isCon() || node.isMonitor()) {
        attributes += `,layout:${node.layout}`;
      }
    }

    if (node.rect) {
      attributes += `,rect:${node.rect.width}x${node.rect.height}+${node.rect.x}+${node.rect.y}`;
      const pointerCoord = global.get_pointer();
      const pointerInside = Utils.rectContainsPoint(node.rect, pointerCoord) ? "yes" : "no";
      attributes += `,pointer:${pointerInside}`;
    }

    if (level !== 0) Logger.debug(`${spacing}|`);
    Logger.debug(
      `${spacing}${rootSpacing}${dashes} ${node.nodeType}#${
        node.index !== null ? node.index : "-"
      } @${attributes}`
    );
  }

  findParent(childNode, parentNodeType) {
    let parents = this.getNodeByType(parentNodeType);
    // Only get the first parent
    return parents.filter((p) => p.contains(childNode))[0];
  }
}
