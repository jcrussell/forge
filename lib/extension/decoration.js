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
import GObject from "gi://GObject";
import St from "gi://St";

// App imports
import * as Arrange from "./arrange.js";
import * as Utils from "./utils.js";
import { NODE_TYPES } from "./tree.js";
import * as Compat from "./compat.js";

/**
 * A window's border actors: the focus border and, once it has shown one, the
 * split direction hint.
 * @typedef {{ focus: St.Bin | null, split: St.Bin | null }} Borders
 */

/**
 * DecorationManager owns the decoration/border rendering for tiled windows.
 * Extracted from window.js (WindowManager) to keep the rendering cluster in one
 * place. Shared WindowManager state (renderFrozen, focusMetaWindow, currentWsNode,
 * ext.settings, calculate'd helpers) is read LIVE via this._extWm so behavior is
 * preserved.
 */
export class DecorationManager extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  /** @type {import('./tree.js').Tree} */
  _tree;

  /** @type {import('./window.js').WindowManager} */
  _extWm;

  /** @type {Map<object | null, Borders>} the borders of each tracked window, by its actor */
  _borders = new Map();

  /**
   * @param {import('./tree.js').Tree} tree
   * @param {import('./window.js').WindowManager} extWm
   */
  constructor(tree, extWm) {
    super();
    this._tree = tree;
    this._extWm = extWm;
  }

  /**
   * The borders of a window actor, to use and not to keep.
   * @param {object | null} [windowActor]
   * @returns {Borders}
   */
  bordersOf(windowActor) {
    return this._borders.get(windowActor) ?? { focus: null, split: null };
  }

  /**
   * Give a tracked window its focus border, unless it has one: a window tracked
   * again on a tree reload keeps it.
   * @param {object} windowActor
   */
  addBorder(windowActor) {
    if (this._borders.has(windowActor)) return;
    const focus = new St.Bin({ style_class: "window-tiled-border", visible: false });
    global.window_group.add_child(focus);
    this._borders.set(windowActor, { focus, split: null });
  }

  /** Destroy the borders of every window actor `keep` lacks, or of all. */
  dropBorders(keep = new Set()) {
    for (const [windowActor, { focus, split }] of [...this._borders]) {
      if (keep.has(windowActor)) continue;
      this._borders.delete(windowActor);
      focus?.destroy();
      split?.destroy();
    }
  }

  hideActorBorder(windowActor) {
    const { focus, split } = this.bordersOf(windowActor);
    focus?.hide();
    split?.hide();
  }

  /**
   * The group members whose tab is active while `nodeWindow` is focused: the
   * member holding it in each tabbed/stacked group around it, so a split's
   * (CON) tab highlights too when a window inside the split has focus.
   * @param {object} [nodeWindow]
   */
  _activeTabMembers(nodeWindow) {
    return this._tree.groupMembers(nodeWindow).map(({ member }) => member);
  }

  /**
   * Hide every border and leave only the tabs of `activeTabOf` active.
   * @param {object} [activeTabOf] the focused node window
   */
  hideWindowBorders(activeTabOf = null) {
    for (const windowActor of this._borders.keys()) this.hideActorBorder(windowActor);
    this._tree.titleBars.setActive(new Set(this._activeTabMembers(activeTabOf)));
  }

  showWindowBorders() {
    let metaWindow = this._extWm.focusMetaWindow;
    if (!metaWindow) return;
    const windowActor = metaWindow.get_compositor_private();
    if (!windowActor) return;
    let nodeWindow = this._extWm.findNodeWindow(metaWindow);
    if (!nodeWindow) return;
    if (!metaWindow.get_wm_class()) return;

    const settings = this._extWm.ext.settings;
    if (!settings) return;

    let borders = [];
    let focusBorderEnabled = settings.get_boolean("focus-border-toggle");
    let focusBorderHiddenOnSingle = settings.get_boolean("focus-border-hidden-on-single");
    let splitBorderEnabled = settings.get_boolean("split-border-toggle");
    let tilingModeEnabled = settings.get_boolean("tiling-mode-enabled");
    let gap = this._extWm.calculateGaps(nodeWindow);
    let maximized = () => Compat.isMaximized(metaWindow) || metaWindow.is_fullscreen() || gap === 0;
    let monitorCount = global.display.get_n_monitors();
    let monitorNode = this._tree.findAncestorMonitor(nodeWindow);
    let tiledChildren = this._extWm._tiledWindowsOnMonitor(monitorNode);
    // forge-hcbz: the border's CSS border-width is scaled to physical px by St
    // (6 at 2x for the 3px default), but this inset positions the border actor in
    // physical coords — a raw 3 leaves the border painting over window content at
    // integer HiDPI. This 3px is only the fallback default; forge-8rm0 refines it
    // from the actual themed border-width once the style class is applied (below).
    let inset = 3 * Utils.dpi();
    let parentNode = nodeWindow.parentNode;

    const floatingWindow = nodeWindow.isFloat();
    const windowBorders = this.bordersOf(windowActor);
    const tiledBorder = windowBorders.focus;

    // Feature #262: Skip focus border if single window and setting enabled
    let isSingleWindow = tiledChildren.length === 1 && monitorCount === 1;
    let skipBorderForSingle = focusBorderHiddenOnSingle && isSingleWindow && !floatingWindow;

    if (tiledBorder && focusBorderEnabled && !skipBorderForSingle) {
      if (
        !maximized() ||
        (gap === 0 && tiledChildren.length === 1 && monitorCount > 1) ||
        (gap === 0 && tiledChildren.length > 1)
      ) {
        if (tilingModeEnabled) {
          if (parentNode.isStacked()) {
            if (!floatingWindow) {
              tiledBorder.set_style_class_name("window-stacked-border");
            } else {
              tiledBorder.set_style_class_name("window-floated-border");
            }
          } else if (parentNode.isTabbed()) {
            if (!floatingWindow) {
              tiledBorder.set_style_class_name("window-tabbed-border");
              if (nodeWindow.backgroundTab) {
                tiledBorder.add_style_class_name("window-tabbed-bg");
              }
            } else {
              tiledBorder.set_style_class_name("window-floated-border");
            }
          } else {
            if (!floatingWindow) {
              tiledBorder.set_style_class_name("window-tiled-border");
            } else {
              tiledBorder.set_style_class_name("window-floated-border");
            }
          }
          borders.push(tiledBorder);
        }
        // Feature #297: Don't show floating border when tiling is disabled
      }
    }

    // forge-8rm0: the focus-border width is user-configurable in prefs (written to
    // the CSS stylesheet), but the inset hardcoded 3px so a wider ring overlapped
    // window content and a narrower one left a gap. Read the actual painted width
    // from the border actor's themed node (already scaled to physical px), like
    // Tree._stripRect. Keep the 3px fallback when no width is themed.
    if (tiledBorder && tiledBorder.get_theme_node) {
      const themedWidth = tiledBorder.get_theme_node().get_border_width(St.Side.TOP);
      if (themedWidth > 0) inset = themedWidth;
    }

    if (gap === 0 || Compat.isMaximized(metaWindow)) {
      inset = 0;
    }

    // Show split direction indicator for windows in H/V-Split containers
    if (
      tiledBorder &&
      splitBorderEnabled &&
      focusBorderEnabled &&
      tilingModeEnabled &&
      !nodeWindow.isFloat() &&
      !maximized() && // Bug #407/#409 fix: maximized is a function, call it
      (parentNode.isCon() || parentNode.isMonitor()) &&
      !parentNode.isStackedOrTabbed()
    ) {
      if (!windowBorders.split) {
        windowBorders.split = new St.Bin({ style_class: "window-split-border" });
        global.window_group.add_child(windowBorders.split);
      }

      const splitBorder = windowBorders.split;
      splitBorder.remove_style_class_name("window-split-vertical");
      splitBorder.remove_style_class_name("window-split-horizontal");

      if (parentNode.isVSplit()) {
        splitBorder.add_style_class_name("window-split-vertical");
      } else if (parentNode.isHSplit()) {
        splitBorder.add_style_class_name("window-split-horizontal");
      }
      borders.push(splitBorder);
    }

    /** @type {{ x: number, y: number, width: number, height: number }} */
    let rect = metaWindow.get_frame_rect();

    // Bug #164 fix: align the border rect to buffer scale on Wayland HiDPI, the
    // same alignment move() applies to the window itself (Arrange.alignToScale).
    // Without this the border is sourced from the unaligned frame rect and ends up
    // offset/smaller than the window it outlines on fractional/2x scaling.
    if (rect && Compat.isWaylandCompositor()) {
      const scale = Utils.dpi();
      if (scale > 1) {
        rect = {
          x: Arrange.alignToScale(rect.x, scale),
          y: Arrange.alignToScale(rect.y, scale),
          width: Arrange.alignToScale(rect.width, scale),
          height: Arrange.alignToScale(rect.height, scale),
        };
      }
    }

    // Bug #164 fix: Validate rect has valid dimensions before setting border size
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return;
    }

    // forge-36le pins the split hint's corners square (St won't paint a one-sided
    // border otherwise), so its single drawn edge overshoots the focus border's
    // rounded corners. Shorten that edge along its long axis by the focus border
    // radius at each end so it ends inside the straight portion; the cross axis stays
    // flush with the focus border. The maximized/gap==0 case (inset 0) never reaches
    // here — the split border guard above excludes it.
    const splitBorder = windowBorders.split;
    const splitRadius = settings.get_uint("focus-border-radius") * Utils.dpi();

    borders.forEach((border) => {
      if (border === splitBorder) {
        let x = rect.x - inset;
        let y = rect.y - inset;
        let width = rect.width + inset * 2;
        let height = rect.height + inset * 2;
        if (parentNode.isVSplit()) {
          // bottom edge: shorten horizontally
          x += splitRadius;
          width -= splitRadius * 2;
        } else if (parentNode.isHSplit()) {
          // right edge: shorten vertically
          y += splitRadius;
          height -= splitRadius * 2;
        }
        border.set_size(Math.max(width, 1), Math.max(height, 1));
        border.set_position(x, y);
        if (metaWindow.appears_focused && !metaWindow.minimized) {
          border.show();
        }
        return;
      }
      // Ensure positive dimensions after inset adjustment
      const width = Math.max(rect.width + inset * 2, 1);
      const height = Math.max(rect.height + inset * 2, 1);
      border.set_size(width, height);
      border.set_position(rect.x - inset, rect.y - inset);
      if (metaWindow.appears_focused && !metaWindow.minimized) {
        border.show();
      }
    });
    this.restackBorders(windowActor);
  }

  /**
   * Put the borders of a window just above it, and so below its menus, the split
   * hint over the focus border.
   * @param {object} windowActor
   */
  restackBorders(windowActor) {
    let below = windowActor;
    const { focus, split } = this.bordersOf(windowActor);
    [focus, split].forEach((border) => {
      if (!border) return;
      global.window_group.set_child_above_sibling(border, below);
      below = border;
    });
  }

  /**
   * Bring the borders up to date with the tree and the focus: a window that left
   * the tree loses its borders, and the focused one shows them.
   */
  updateBorderLayout() {
    this.dropBorders(new Set(this._tree.nodeWindows.map((node) => node.windowActor)));
    const focusMetaWindow = this._extWm.focusMetaWindow;
    const focusNodeWindow = focusMetaWindow ? this._extWm.findNodeWindow(focusMetaWindow) : null;
    this._extWm.hideWindowBorders(focusNodeWindow);
    this._extWm.showWindowBorders();
  }

  calculateGaps(node) {
    if (!node) return 0;

    let settings = this._extWm.ext.settings;
    if (!settings) return 0;
    let gapSize = settings.get_uint("window-gap-size");
    let gapIncrement = settings.get_uint("window-gap-size-increment");
    // forge-2s37: gaps are applied to physical-pixel work-area rects, so scale the
    // logical gap setting by dpi() — otherwise gaps visually halve at integer HiDPI
    // while tab bars/borders on the same screen stay dpi-scaled. (Margins/resize-amount
    // are left unscaled: separate, intent-ambiguous settings.)
    let gap = gapSize * gapIncrement * Utils.dpi();

    if (!node.isRoot()) {
      let hideGapWhenSingle = settings.get_boolean("window-gap-hidden-on-single");
      let parentNode = this._tree.findAncestorMonitor(node);
      if (parentNode) {
        let tiled = this._extWm._tiledWindowsOnMonitor(parentNode);
        if (tiled.length == 1 && hideGapWhenSingle) gap = 0;
      }
    }

    return gap;
  }

  /**
   * Bring the title bars up to date with the tree and show those of the active
   * workspace. A frozen render only drops what left the tree or its group, as a
   * window can during a tile drag.
   */
  updateDecorationLayout() {
    const titleBars = this._tree.titleBars;
    titleBars.reconcile(this._tree);
    if (this._extWm.renderFrozen) return;
    const settings = this._extWm.ext.settings;
    if (!settings) return;
    let activeWsNode = this._extWm.currentWsNode;
    let allCons = this._tree.getNodeByType(NODE_TYPES.CON);

    allCons.forEach((con) => titleBars.stripOf(con)?.hide());

    // Next, handle showing-desktop usually by Super + D
    if (!activeWsNode) return;
    // forge-e5mh: invoked pre-prune from raw signal handlers, so a finalized
    // wrapper's showing_on_its_workspace()/minimized/is_fullscreen() would throw
    // and abort the relayout (tab/stack bars vanish, workspace not re-rendered).
    // Drop dead windows up front so both filters below are consistent.
    let allWindows = activeWsNode
      .getNodeByType(NODE_TYPES.WINDOW)
      .filter((w) => Utils.isWindowAlive(w.nodeValue));
    let allHiddenWindows = allWindows.filter((w) => {
      let metaWindow = w.nodeValue;
      return !metaWindow.showing_on_its_workspace() || metaWindow.minimized;
    });

    if (allWindows.length === allHiddenWindows.length) return;

    // Show the decoration where on all monitors of active workspace
    // But not on the monitor where there is a maximized or fullscreen window
    // Note, that when multi-display, user can have multi maximized windows,
    // So it needs to be fully filtered:
    let monWsNoMaxWindows = activeWsNode.getNodeByType(NODE_TYPES.MONITOR).filter((monitor) => {
      return (
        monitor
          .getNodeByType(NODE_TYPES.WINDOW)
          // forge-iwi: a minimized maximized/fullscreen window covers nothing, so
          // it must not keep tab/stack decorations hidden (they never returned).
          .filter(
            (w) =>
              // forge-e5mh: guard against finalized wrappers here too.
              Utils.isWindowAlive(w.nodeValue) &&
              !w.nodeValue.minimized &&
              (Compat.isMaximized(w.nodeValue) || w.nodeValue.is_fullscreen())
          ).length === 0
      );
    });

    // Bars are not window actors, so moving one leaves the windows' order intact.
    const stacking = global.window_group?.get_children() ?? [];
    monWsNoMaxWindows.forEach((monitorWs) => {
      let activeMonWsCons = monitorWs.getNodeByType(NODE_TYPES.CON);
      activeMonWsCons.forEach((con) => {
        let tiled = this._tree.getTiledChildren(con.childNodes);
        let showTabs = settings.get_boolean("showtab-decoration-enabled");
        const strip = titleBars.stripOf(con);
        if (strip && tiled.length > 0 && showTabs) {
          strip.show();
          this._anchorDecoration(con, stacking);
          titleBars.refresh(con);
        }
      });
    });
  }

  /**
   * Stack a tab/stack bar directly below the topmost window its container
   * shows: above the container's windows, but under an unrelated window (e.g. a
   * float) stacked over them, which the bar used to paint over when it was
   * anchored to whichever window had focus (forge-zhms). A minimized or
   * floating member is not shown, so it never lifts the bar.
   * @param {object} con
   * @param {object[]} children - global.window_group's children, bottom first
   */
  _anchorDecoration(con, children) {
    const windowGroup = global.window_group;
    const strip = this._tree.titleBars.stripOf(con);
    if (!windowGroup || !strip) return;
    let top = null;
    let topIndex = -1;
    this._tree.shownWindows(con).forEach((nodeWindow) => {
      const index = children.indexOf(nodeWindow.windowActor);
      if (index > topIndex) {
        top = nodeWindow.windowActor;
        topIndex = index;
      }
    });
    if (top) windowGroup.set_child_below_sibling(strip, top);
  }

  /**
   * Re-anchor every tab/stack bar after Mutter restacks: its sync lowers each
   * window actor in turn to the bottom of window_group, which leaves the bars
   * (not window actors) above every window until they are re-anchored.
   */
  restackDecorations() {
    if (!global.window_group) return;
    const children = global.window_group.get_children();
    this._tree
      .getNodeByType(NODE_TYPES.CON)
      .filter((con) => con.isStackedOrTabbed())
      .forEach((con) => this._anchorDecoration(con, children));
  }
}
