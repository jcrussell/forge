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

/** @typedef {import('gi://Meta').default.Workspace} MetaWorkspace */

// Shared state
import { Logger } from "../shared/logger.js";

// App imports
import { Node, NODE_TYPES, LAYOUT_TYPES } from "./tree.js";

/**
 * WorkspaceManager keeps a WORKSPACE node for each Meta.Workspace and the
 * signals Forge connects on it. A workspace node's nodeValue is its
 * Meta.Workspace, which keeps its identity when workspaces are added, removed
 * or reordered, so no node is ever renumbered; the root's children follow the
 * workspaces' index order.
 */
export class WorkspaceManager extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  /** @type {import('./tree.js').Tree} */
  _tree;

  /** @type {import('./window.js').WindowManager} */
  _extWm;

  /** @type {Map<MetaWorkspace, number[]>} each workspace's signal IDs */
  _workspaceSignals = new Map();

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
   * Add a node for `workspace` and its monitors, at its index among the
   * root's children.
   * @param {MetaWorkspace | null} workspace
   * @returns {boolean} True if workspace was added, false if it already exists
   */
  addWorkspace(workspace) {
    if (!workspace || this._tree.workspaceNode(workspace)) return false;

    const newWsNode = new Node(NODE_TYPES.WORKSPACE, workspace);
    newWsNode.settings = this._tree.settings;
    newWsNode.layout = LAYOUT_TYPES.HSPLIT;
    newWsNode.actorBin = new St.Bin({ style_class: "workspace-actor-bg" });
    // The nodes from its index on belong to the workspaces after it
    this._tree.insertBefore(newWsNode, this._tree.childNodes[workspace.index()] ?? null);

    if (!global.window_group.contains(newWsNode.actorBin))
      global.window_group.add_child(newWsNode.actorBin);

    this.bindWorkspaceSignals(workspace);
    this._tree.addMonitor(newWsNode);

    return true;
  }

  /**
   * The WORKSPACE nodes whose workspace Mutter no longer lists. When
   * workspace-removed is emitted the workspace is already out of the list and
   * its index() returns -1 with a critical, so its node is told apart by
   * identity and nothing is called on its workspace.
   * @returns {import('./tree.js').Node[]}
   */
  removedWorkspaceNodes() {
    const live = new Set(this._liveWorkspaces());
    return this._tree.childNodes.filter((node) => !live.has(node.nodeValue));
  }

  /** @returns {MetaWorkspace[]} Mutter's workspaces in index order */
  _liveWorkspaces() {
    const wsManager = global.workspace_manager;
    const workspaces = [];
    for (let i = 0; i < wsManager.get_n_workspaces(); i++) {
      const workspace = wsManager.get_workspace_by_index(i);
      if (workspace) workspaces.push(workspace);
    }
    return workspaces;
  }

  /**
   * Remove a workspace node, its scaffold bins and its workspace's signals.
   * @param {import('./tree.js').Node} wsNode
   */
  removeWorkspace(wsNode) {
    // forge-98sa: addMonitor parents one St.Bin per monitor directly into
    // window_group (not under the workspace bin), so detaching only the workspace
    // bin leaks every monitor bin on each dynamic-workspace removal. Tear down the
    // workspace bin and all of this workspace's monitor bins together, mirroring
    // the contains()-guarded teardown in Tree._removeScaffoldBins. Resolve the
    // monitor bins before removeChild detaches the subtree.
    const scaffoldBins = [
      wsNode.actorBin,
      ...wsNode.getNodeByType(NODE_TYPES.MONITOR).map((monNode) => monNode.actorBin),
    ];
    for (const bin of scaffoldBins) {
      if (!bin) continue;
      if (global.window_group.contains(bin)) global.window_group.remove_child(bin);
      if (bin.destroy) bin.destroy();
    }

    // forge-21xq: a STACKED/TABBED CON in this subtree owns a decoration
    // St.BoxLayout parented straight into window_group, and removeChild only
    // tears down the decoration of the node handed to it (the WORKSPACE node,
    // always HSPLIT). Once the subtree is spliced the CON is unreachable, so
    // updateDecorationLayout can no longer hide it and cleanTree can no longer
    // collect it — it stays parented, and stays drawn if the last render showed
    // it. _destroyDecoration already does the guarded remove + child-tab reset.
    for (const conNode of wsNode.getNodeByType(NODE_TYPES.CON)) {
      conNode._destroyDecoration();
    }

    this._tree.removeChild(wsNode);

    this.unbindWorkspaceSignals(wsNode.nodeValue);
  }

  /**
   * Bind signals to a workspace for window tracking
   * @param {MetaWorkspace} metaWorkspace - The workspace to bind signals to
   */
  bindWorkspaceSignals(metaWorkspace) {
    if (!metaWorkspace) return;

    // Check if workspace supports signal connection (may be missing in tests)
    if (typeof metaWorkspace.connect !== "function") return;

    if (this._workspaceSignals.has(metaWorkspace)) {
      return;
    }

    const signals = [
      metaWorkspace.connect("window-added", (_, metaWindow) => {
        // forge-wqlx: queue every window added during the debounce. The single
        // shared timer id otherwise coalesced a burst (session restore, multi-
        // window apps) and re-homed only the first window, dropping the rest on
        // the multi-monitor fast-open path.
        if (!this._extWm._wsWindowAddQueue) {
          this._extWm._wsWindowAddQueue = new Set();
        }
        this._extWm._wsWindowAddQueue.add(metaWindow);
        if (!this._extWm.timers.has("window-added")) {
          this._extWm.timers.timeout("window-added", 200, () => {
            const queue = this._extWm._wsWindowAddQueue;
            this._extWm._wsWindowAddQueue = null;
            for (const metaWindow of queue) {
              // Isolate each window: one destroyed within the debounce throws
              // on the finalized wrapper, but must not strand its siblings.
              try {
                this._extWm.updateMetaWorkspaceMonitor(
                  "window-added",
                  metaWindow.get_monitor(),
                  metaWindow
                );
              } catch (e) {
                Logger.debug(`window-added re-home skipped (finalized window): ${e}`);
              }
            }
          });
        }
      }),
    ];

    this._workspaceSignals.set(metaWorkspace, signals);
  }

  /**
   * Disconnect the signals Forge connected on a workspace. Safe on a removed
   * workspace: disconnect() is the only call made on it.
   * @param {MetaWorkspace} metaWorkspace
   */
  unbindWorkspaceSignals(metaWorkspace) {
    const signals = this._workspaceSignals.get(metaWorkspace);
    if (!signals) return;

    signals.forEach((signalId) => {
      try {
        metaWorkspace.disconnect(signalId);
      } catch (e) {
        // Signal may already be disconnected
      }
    });

    this._workspaceSignals.delete(metaWorkspace);
  }

  /**
   * Move workspace-skip-tile's indices with their workspaces, so a non-tiling
   * mark stays on its workspace when a workspace is removed or the workspaces
   * are reordered. Appends need nothing: Mutter only ever appends a workspace,
   * and GNOME inserts one by appending and moving windows down, which Forge
   * cannot tell from an append. Written in the comma-joined form
   * WorkspaceActiveTileToggle uses, and only when an entry changes. Entries
   * that are not plain indices never match a workspace (_isInSkipList) and are
   * kept as they are.
   * @param {function(number): number} newIndex - Maps an old index to its new
   *   index, or to -1 to drop the entry
   */
  _renumberSkipTile(newIndex) {
    const settings = this._extWm.ext.settings;
    if (!settings) return;
    const current = settings.get_string("workspace-skip-tile");
    if (!current || current.trim() === "") return;

    let changed = false;
    const entries = [];
    for (const item of current.split(",").map((s) => s.trim())) {
      if (!/^(0|[1-9]\d*)$/.test(item)) {
        entries.push(item);
        continue;
      }
      const idx = newIndex(Number(item));
      if (idx !== Number(item)) changed = true;
      if (idx >= 0) entries.push(`${idx}`);
    }

    if (changed) settings.set_string("workspace-skip-tile", entries.toString());
  }

  /**
   * Drop workspace-skip-tile's mark on a removed workspace and shift the marks
   * above it down by one, so each mark stays on its workspace.
   * @param {number} removedIndex - The index the removed workspace had
   */
  renumberSkipTileAfterRemoval(removedIndex) {
    this._renumberSkipTile((idx) => {
      if (idx === removedIndex) return -1;
      return idx > removedIndex ? idx - 1 : idx;
    });
  }

  /**
   * After Meta.WorkspaceManager.reorder_workspace(), sort the root's children
   * back into workspace index order. Each node holds its Meta.Workspace, so
   * every subtree, layout and percent stays with its workspace. A node's
   * position is its workspace's index before the reorder, which gives the
   * permutation the reorder signal does not carry: workspace-skip-tile's marks
   * move with their workspaces through it. Does nothing when the order is
   * unchanged, or while the tree's workspaces differ from Mutter's (an add or
   * remove in progress; their own handlers place the nodes).
   */
  sortWorkspaceNodes() {
    const live = this._liveWorkspaces();
    const nodes = this._tree.childNodes;
    if (nodes.length !== live.length) return;
    const newIndices = nodes.map((node) => live.indexOf(node.nodeValue));
    if (newIndices.includes(-1)) return;
    if (newIndices.every((newIndex, oldIndex) => newIndex === oldIndex)) return;

    this._renumberSkipTile((idx) => newIndices[idx] ?? idx);
    nodes.sort((a, b) => live.indexOf(a.nodeValue) - live.indexOf(b.nodeValue));
  }

  /**
   * Clean up all workspace signals
   */
  destroy() {
    for (const workspace of [...this._workspaceSignals.keys()]) {
      this.unbindWorkspaceSignals(workspace);
    }
  }
}
