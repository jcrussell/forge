import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-ojew: lowering the workspace count strands windows when the removed
 * workspace held ALL tracked windows.
 *
 * Mutter relocates windows off the doomed workspace by emitting each window's
 * 'workspace-changed' (which Forge only QUEUES into an idle reconcile), THEN
 * synchronously emits 'workspace-removed'. The synchronous handler calls
 * removeWorkspace -> removeChild, which splices out the ENTIRE workspace subtree
 * INCLUDING its still-unreconciled WINDOW nodes. The later idle reconcile iterates
 * only tree nodes, so the detached windows can no longer be found — and the
 * _onWorkareasChanged recovery only retracks when the tree still has WINDOW nodes,
 * which it doesn't when every window lived on the removed workspace. Result: those
 * windows are permanently stranded until a full reloadTree.
 *
 * Fix: in the 'workspace-removed' handler, synchronously re-home the doomed
 * workspace's WINDOW descendants to the surviving workspace their Meta.Window now
 * reports (mirroring _reconcileWindowHomes), BEFORE removeChild splices the
 * subtree out.
 */
describe("Bug forge-ojew: workspace-removed re-homes windows instead of stranding them", () => {
  let ctx, tree, wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount: 2, activeWorkspaceIndex: 0 } },
    });
    tree = ctx.tree;
    wm = ctx.windowManager;
    // We assert on tree structure only; skip render (unmocked workspace actors).
    vi.spyOn(wm, "renderTree").mockImplementation(() => {});
    vi.spyOn(wm, "trackCurrentMonWs").mockImplementation(() => {});

    for (let i = 0; i < 2; i++) {
      const { monitor } = getWorkspaceAndMonitor(ctx, i, 0);
      monitor.layout = LAYOUT_TYPES.HSPLIT;
      monitor.rect = { x: 0, y: 0, width: 1920, height: 1080 };
    }
  });

  afterEach(() => ctx.cleanup());

  /** Build a tiled window node under `parentValue` whose Meta.Window lives on `wsObj`. */
  function addWindow(id, parentValue, wsObj) {
    const win = createMockWindow({ id });
    win._workspace = wsObj;
    wsObj._windows.push(win);
    win._monitor = 0;
    const node = tree.createNode(parentValue, NODE_TYPES.WINDOW, win);
    node.mode = WINDOW_MODES.TILE;
    return { win, node };
  }

  it("re-homes windows to the surviving workspace when ALL windows lived on the removed one", () => {
    wm._bindSignals();
    const [ws0, ws1] = ctx.workspaces;
    const { monitor: mon0ws1 } = getWorkspaceAndMonitor(ctx, 1, 0);

    // All tracked windows live (in the tree) on the LAST workspace (ws1).
    const { node: nodeA } = addWindow("A", mon0ws1.nodeValue, ws1);
    const { node: nodeB } = addWindow("B", mon0ws1.nodeValue, ws1);

    // ws0 (surviving) currently has no windows.
    const mo0ws0 = tree.monitorNode(ws0, 0);
    expect(mo0ws0.getNodeByType(NODE_TYPES.WINDOW).length).toBe(0);
    expect(tree.getNodeByType(NODE_TYPES.WINDOW).length).toBe(2);

    // Mutter relocates both windows to ws0, then emits 'workspace-removed'.
    ctx.workspaceManager.remove_workspace(ws1, 0);

    // Windows are NOT lost: both still tracked in the tree...
    const remaining = tree.getNodeByType(NODE_TYPES.WINDOW);
    expect(remaining).toContain(nodeA);
    expect(remaining).toContain(nodeB);
    expect(remaining.length).toBe(2);

    // ...and now live under the surviving workspace's monitor node, not detached.
    expect(nodeA.parentNode).toBe(mo0ws0);
    expect(nodeB.parentNode).toBe(mo0ws0);
  });
});

/**
 * Bug forge-zky9: Mutter's meta_workspace_manager_remove_workspace removes the
 * workspace from its list (renumbering every later workspace) BEFORE it emits
 * 'workspace-removed'. A window whose live workspace follows the removed one
 * reports an index one lower than it had, so the re-home must find its
 * destination by the workspace itself, not by its index.
 */
describe("Bug forge-zky9: workspace-removed re-homes to the live workspace's node", () => {
  let ctx, tree, wm;

  function setup(workspaceCount) {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount, activeWorkspaceIndex: 0 } },
    });
    tree = ctx.tree;
    wm = ctx.windowManager;
    vi.spyOn(wm, "renderTree").mockImplementation(() => {});
    vi.spyOn(wm, "trackCurrentMonWs").mockImplementation(() => {});
    for (let i = 0; i < workspaceCount; i++) {
      const { monitor } = getWorkspaceAndMonitor(ctx, i, 0);
      monitor.layout = LAYOUT_TYPES.HSPLIT;
      monitor.rect = { x: 0, y: 0, width: 1920, height: 1080 };
    }
    wm._bindSignals();
  }

  afterEach(() => ctx.cleanup());

  function addWindow(id, parent, wsObj) {
    const win = createMockWindow({ id });
    win._workspace = wsObj;
    win._monitor = 0;
    const node = tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, win);
    node.mode = WINDOW_MODES.TILE;
    return node;
  }

  it("removing ws0 re-homes its windows to the next workspace, not back into ws0", () => {
    setup(2);
    const [ws0, ws1] = ctx.workspaces;
    const survivor = tree.monitorNode(ws1, 0);
    const node = addWindow("A", tree.monitorNode(ws0, 0), ws0);
    ws0._windows.push(node.nodeValue);

    // Mutter relocates ws0's windows to its next neighbour, which now reports index 0.
    ctx.workspaceManager.remove_workspace(ws0, 0);

    expect(tree.getNodeByType(NODE_TYPES.WINDOW)).toContain(node);
    expect(node.parentNode).toBe(survivor);
    expect(tree.childNodes.map((n) => n.nodeValue)).toEqual([ws1]);
  });

  it("a window already living on a later workspace lands on that workspace", () => {
    setup(4);
    const [, ws1, , ws3] = ctx.workspaces;
    const target = tree.monitorNode(ws3, 0);
    // Still under the doomed ws1 in the tree (idle reconcile pending), but its live
    // workspace is ws3 — index 2 once Mutter removes ws1.
    const node = addWindow("A", tree.monitorNode(ws1, 0), ws3);
    ctx.workspaceManager.remove_workspace(ws1, 0);

    expect(node.parentNode).toBe(target);
    expect(tree.monitorNode(ctx.workspaces[2], 0)).toBe(target);
  });
});
