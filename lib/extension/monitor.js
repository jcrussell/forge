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
import * as Compat from "./compat.js";
import { NODE_TYPES } from "./tree.js";

/**
 * MonitorManager handles monitor-related operations for the tiling tree.
 */
export class MonitorManager extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  /** @type {import('./tree.js').Tree} */
  _tree;

  /** @type {import('./window.js').WindowManager} */
  _extWm;

  /** @type {string[]} the connector of each monitor the nodes are numbered by */
  _connectors = Compat.monitorConnectors();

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
   * Add a MONITOR node for each monitor that has none under a workspace node. A
   * monitor node carries its monitor's index (monitorIndex); its nodeValue is its
   * actor bin.
   * @param {import('./tree.js').Node} wsNode
   */
  addMonitor(wsNode) {
    let monitors = global.display.get_n_monitors();
    for (let mi = 0; mi < monitors; mi++) {
      if (wsNode.childNodes.some((node) => node.monitorIndex === mi)) continue;
      const bin = new St.Bin();
      let monitorWsNode = this._tree.createNode(wsNode.nodeValue, NODE_TYPES.MONITOR, bin);
      if (!monitorWsNode) continue;
      monitorWsNode.monitorIndex = mi;
      // forge-5ng (#311): default split orientation follows each monitor's own
      // geometry — portrait splits vertically, landscape horizontally.
      let monitorRect = global.display.get_monitor_geometry(mi);
      monitorWsNode.layout = /** @type {typeof monitorWsNode.layout} */ (
        this._extWm.determineSplitLayoutForRect(monitorRect)
      );
      monitorWsNode.actorBin = bin;
      if (!global.window_group.contains(bin)) global.window_group.add_child(bin);
    }
  }

  /**
   * Mutter may number the monitors anew when one comes or goes. Give each node the index
   * its monitor has now, found by its connector, and one whose monitor is gone an index
   * past the last, which removeGoneMonitors drops.
   */
  renumberMonitors() {
    const connectors = Compat.monitorConnectors();
    // No monitor at all is a passing state: the nodes wait for the next change
    if (connectors.length === 0) return;
    for (const node of this._tree.getNodeByType(NODE_TYPES.MONITOR)) {
      const index = connectors.indexOf(this._connectors[node.monitorIndex]);
      node.monitorIndex = index >= 0 ? index : connectors.length + node.monitorIndex;
    }
    this._connectors = connectors;
  }

  /**
   * Drop the nodes of monitors that are gone, on each workspace. One that still
   * holds a window, which is closing by then, stays until the next time.
   */
  removeGoneMonitors() {
    const monitors = global.display.get_n_monitors();
    for (const node of this._tree.getNodeByType(NODE_TYPES.MONITOR)) {
      if (node.monitorIndex < monitors || node.childNodes.length > 0) continue;
      const bin = node.actorBin;
      this._tree.dropScaffoldNode(node);
      if (global.window_group.contains(bin)) global.window_group.remove_child(bin);
      bin.destroy();
    }
  }
}
