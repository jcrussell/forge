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
import St from "gi://St";

// App imports
import * as Compat from "./compat.js";
import { LAYOUT_TYPES, NODE_TYPES } from "./tree.js";
import * as Utils from "./utils.js";

/** @typedef {import('./tree.js').Node} Node */

/**
 * A tab: its actor and the app whose icon it shows.
 * @typedef {{ actor: St.BoxLayout, app: import('gi://Shell').default.App }} Tab
 */

/**
 * The title bar of a stacked or tabbed container: the strip actor and the tab
 * of each child on it.
 * @typedef {{ actor: St.BoxLayout, tabs: Map<Node, Tab> }} Strip
 */

const TAB_ACTIVE_CLASS = "window-tabbed-tab-active";

/**
 * Set or clear the active class on a tab, touching the actor only when the state
 * actually changes. Every class change makes St drop the tab's theme node and
 * rebuild its box-shadow pipeline; doing that needlessly on each render is what
 * kept hitting the Cogl shadow crash (mutter#4973).
 * @param {St.Widget} tab
 * @param {boolean} active
 */
function setTabActive(tab, active) {
  if (tab.has_style_class_name(TAB_ACTIVE_CLASS) === active) return;
  if (active) tab.add_style_class_name(TAB_ACTIVE_CLASS);
  else tab.remove_style_class_name(TAB_ACTIVE_CLASS);
}

/**
 * The window whose icon and title the tab of `node` shows: its own, or for a
 * container (one tab for the whole split, as in i3: forge-37r) its first.
 * @param {Node} node
 * @returns {Node | undefined}
 */
function shownWindow(node) {
  return node.isWindow() ? node : node.getNodeByType(NODE_TYPES.WINDOW)[0];
}

/**
 * The title bars of a tree. Each stacked or tabbed container has one strip, and
 * the strip owns the tabs of the container's children: a tab is built on its
 * strip, never moves to another and is destroyed with it. Nodes hold no actor.
 * The tree changes freely; reconcile() then drops what it no longer has, and
 * place() builds what it has now.
 */
export class TitleBars {
  /** @type {Map<Node, Strip>} */
  _strips = new Map();

  /** @param {import('./tree.js').Tree} tree */
  constructor(tree) {
    this._tree = tree;
  }

  /** The strip actor of `con`, or null. @param {Node} con */
  stripOf(con) {
    return this._strips.get(con)?.actor ?? null;
  }

  /** The tab actor of `node` on its container's strip, or null. @param {Node} node */
  tabOf(node) {
    return this._strips.get(node.parentNode)?.tabs.get(node)?.actor ?? null;
  }

  /**
   * Drop each strip whose container is no longer a stacked or tabbed one of
   * `tree`, and each tab whose node is no longer a child of its container.
   * @param {Node} tree
   */
  reconcile(tree) {
    const groups = new Set([
      ...tree.getNodeByLayout(LAYOUT_TYPES.STACKED),
      ...tree.getNodeByLayout(LAYOUT_TYPES.TABBED),
    ]);
    for (const [con, { tabs }] of [...this._strips]) {
      if (groups.has(con)) this._keepTabs(tabs, con.childNodes);
      else this.drop(con);
    }
  }

  /**
   * Give stacked or tabbed `con` a strip at `rect` with a tab for each of
   * `members`, its tiled children, in their order. The tabs already there stay
   * on the strip unless their order changes.
   * @param {Node} con
   * @param {Node[]} members
   * @param {{x: number, y: number, width: number, height: number}} rect
   * @param {boolean} visible
   */
  place(con, members, rect, visible) {
    const { actor, tabs } = this._strips.get(con) ?? this._addStrip(con);
    // A stacked group's strip is a column. St.BoxLayout.vertical was replaced by
    // `orientation` on GNOME 48 and removed on 51 (Compat.stBoxOrientation).
    Object.assign(actor, Compat.stBoxOrientation(con.isStacked()));
    actor.set_size(rect.width, rect.height);
    actor.set_position(rect.x, rect.y);
    if (visible) actor.show();
    else actor.hide();

    this._keepTabs(tabs, members);
    members.forEach((node) => this._ensureTab(tabs, node));
    const wanted = members.flatMap((node) => tabs.get(node)?.actor ?? []);
    const shown = actor.get_children();
    if (wanted.length !== shown.length || wanted.some((tab, i) => tab !== shown[i])) {
      shown.forEach((tab) => actor.remove_child(tab));
      wanted.forEach((tab) => actor.add_child(tab));
    }
    // A stacked column stretches each tab over its share of the strip
    wanted.forEach((tab) => (tab.y_expand = con.isStacked()));
  }

  /** Update the titles and icons on the strip of `con`. @param {Node} con */
  refresh(con) {
    this._strips.get(con)?.tabs.forEach((tab, node) => this._refreshTab(tab, node));
  }

  /** Make the tabs of `nodes` the active ones, and no other. @param {Set<Node>} nodes */
  setActive(nodes) {
    for (const { tabs } of this._strips.values()) {
      tabs.forEach(({ actor }, node) => setTabActive(actor, nodes.has(node)));
    }
  }

  /** Destroy the strip of `con` and its tabs. @param {Node} con */
  drop(con) {
    const strip = this._strips.get(con);
    this._strips.delete(con);
    strip?.actor.destroy();
  }

  /** Destroy every strip. */
  destroy() {
    [...this._strips.keys()].forEach((con) => this.drop(con));
  }

  /**
   * @param {Node} con
   * @returns {Strip}
   */
  _addStrip(con) {
    const actor = new St.BoxLayout({ style_class: "window-tabbed-bg", visible: false });
    global.window_group.add_child(actor);
    const strip = { actor, tabs: new Map() };
    this._strips.set(con, strip);
    return strip;
  }

  /**
   * Destroy the tabs of nodes not in `nodes`.
   * @param {Map<Node, Tab>} tabs
   * @param {Node[]} nodes
   */
  _keepTabs(tabs, nodes) {
    for (const [node, { actor }] of [...tabs]) {
      if (nodes.includes(node)) continue;
      tabs.delete(node);
      actor.destroy();
    }
  }

  /**
   * Build the tab of `node`, or refresh the one it has. A window whose app is
   * not known yet has none (forge-v4u0): it gets one when the app resolves
   * (forge-2uc0).
   * @param {Map<Node, Tab>} tabs
   * @param {Node} node
   */
  _ensureTab(tabs, node) {
    let tab = tabs.get(node);
    if (!tab) {
      const app = shownWindow(node)?.app;
      if (!app) return;
      tab = { actor: this._buildTab(tabs, node, app), app };
      tabs.set(node, tab);
    }
    this._refreshTab(tab, node);
  }

  /**
   * Show the title of `node`'s window, or its app's name, and the icon of its
   * app when that is another one now (forge-n4ie). A window closed since the last
   * render keeps the tab it had.
   * @param {Tab} tab
   * @param {Node} node
   */
  _refreshTab(tab, node) {
    const window = shownWindow(node);
    if (!window || !Utils.isWindowAlive(window.nodeValue)) return;
    const [icon, title] = /** @type {St.Button[]} */ (tab.actor.get_children());
    title.label = window.nodeValue.title || window.app?.get_name() || title.label;
    if (window.app && window.app !== tab.app) {
      icon.child = window.app.create_icon_texture(24);
      tab.app = window.app;
    }
  }

  /**
   * A tab: the icon, the title and, for a window, a close button.
   * @param {Map<Node, Tab>} tabs the tabs of the strip it goes on
   * @param {Node} node
   * @param {import('gi://Shell').default.App} app
   */
  _buildTab(tabs, node, app) {
    const tab = new St.BoxLayout({ style_class: "window-tabbed-tab", x_expand: true });
    const icon = new St.Button({ style_class: "window-tabbed-tab-icon" });
    // forge-qy65: Shell.App.create_icon_texture(size) takes a LOGICAL icon-size
    // that St scales by scale_factor internally. Passing 24*dpi() double-scales it
    // (96 physical at 2x) and distorts the tab bar. Pass the logical 24 and let St
    // scale — unlike the raw layout constants (stackedBarHeight etc.) which do need dpi().
    icon.child = app.create_icon_texture(24);
    const title = new St.Button({ x_expand: true, label: "" });
    tab.add_child(icon);
    tab.add_child(title);

    const activate = () => {
      tabs.forEach(({ actor }) => setTabActive(actor, actor === tab));
      // Clicking a container's tab raises its whole split over the other tabs, and
      // enters it as directional focus does
      if (!node.isWindow())
        node.getNodeByType(NODE_TYPES.WINDOW).forEach((w) => Utils.safeRaise(w.nodeValue));
      const window = node.isWindow() ? node : this._tree._selectFocusWindow(node, false);
      Utils.safeActivate(window?.nodeValue, global.display.get_current_time());
    };
    // The buttons are children of the tab and are destroyed with it, so Clutter
    // disconnects these handlers (forge-fhen.12).
    /* eslint-disable local/no-untracked-connect */
    icon.connect("clicked", activate);
    title.connect("clicked", activate);
    if (node.isWindow()) {
      const close = () => Utils.safeDelete(node.nodeValue, global.get_current_time());
      const closeButton = new St.Button({
        style_class: "window-tabbed-tab-close",
        // Sized, or St's 48px default makes a stacked header taller than its slot
        child: new St.Icon({ icon_name: "window-close-symbolic", icon_size: 16 }),
      });
      tab.add_child(closeButton);
      closeButton.connect("clicked", close);
      for (const button of [icon, title, closeButton]) {
        button.connect("button-release-event", (_, event) => {
          if (event.get_button() === Clutter.BUTTON_MIDDLE) close();
        });
      }
    }
    /* eslint-enable local/no-untracked-connect */
    return tab;
  }
}
