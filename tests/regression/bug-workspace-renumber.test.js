import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { Workspace } from "../mocks/gnome/Meta.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Bug: Workspace index renumbering on add/remove
 *
 * When GNOME Shell removes a workspace (e.g., a middle workspace closed), the
 * later workspaces' indices shift down. Forge's tree used index keys (ws0,
 * mo0ws1, ...) that went stale, so the node lookup for a window on the old ws2
 * (now index 1) failed and windows were orphaned.
 *
 * Workspace nodes now hold their Meta.Workspace, so they need no renumbering:
 * after Mutter removes or adds a workspace, a lookup by the live workspace finds
 * the node that holds its windows, and the root's children stay in index order.
 */
describe("Bug: Workspace index renumbering on add/remove", () => {
  let ctx, tree, wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount: 3, activeWorkspaceIndex: 0 } },
    });
    tree = ctx.tree;
    wm = ctx.windowManager;
    vi.spyOn(wm, "renderTree").mockImplementation(() => {});
    vi.spyOn(wm, "trackCurrentMonWs").mockImplementation(() => {});
    for (let i = 0; i < 3; i++) {
      const { monitor } = getWorkspaceAndMonitor(ctx, i, 0);
      monitor.layout = LAYOUT_TYPES.HSPLIT;
      monitor.rect = { x: 0, y: 0, width: 1920, height: 1080 };
    }
    wm._bindSignals();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function addWindow(id, wsIndex, percent) {
    const ws = ctx.workspaces[wsIndex];
    const win = createMockWindow({ id, workspace: ws });
    ws._windows.push(win);
    const node = tree.createNode(tree.monitorNode(ws, 0).nodeValue, NODE_TYPES.WINDOW, win);
    node.mode = WINDOW_MODES.TILE;
    if (percent != null) node.percent = percent;
    return node;
  }

  const rules = () => tree.verifyIntegrity().map((v) => v.rule);
  const liveMonitorNode = (index) =>
    tree.monitorNode(ctx.workspaceManager.get_workspace_by_index(index), 0);

  describe("After removing middle workspace", () => {
    it("finds the windows of old ws2 through its new index 1", () => {
      const [ws0, ws1, ws2] = ctx.workspaces;
      const nodeA = addWindow("A", 0);
      const nodeB = addWindow("B", 2);

      ctx.workspaceManager.remove_workspace(ws1, 0);

      expect(tree.childNodes.map((n) => n.nodeValue)).toEqual([ws0, ws2]);
      expect(liveMonitorNode(0).childNodes).toEqual([nodeA]);
      expect(liveMonitorNode(1).childNodes).toEqual([nodeB]);
      expect(rules()).toEqual([]);
    });

    it("should preserve window layout", () => {
      const nodeB = addWindow("B", 2, 0.6);
      const nodeC = addWindow("C", 2, 0.4);

      ctx.workspaceManager.remove_workspace(ctx.workspaces[1], 0);

      expect(nodeB.percent).toBe(0.6);
      expect(nodeC.percent).toBe(0.4);
      expect(liveMonitorNode(1).childNodes).toEqual([nodeB, nodeC]);
    });
  });

  describe("After removing first workspace", () => {
    it("keeps one node per remaining workspace, in index order", () => {
      const [ws0, ws1, ws2] = ctx.workspaces;
      const ws1Node = tree.workspaceNode(ws1);
      const ws2Node = tree.workspaceNode(ws2);

      ctx.workspaceManager.remove_workspace(ws0, 0);

      expect(tree.childNodes).toEqual([ws1Node, ws2Node]);
      expect(tree.workspaceNode(ws0)).toBeNull();
      expect(rules()).toEqual([]);
    });
  });

  describe("After adding workspace at non-end position", () => {
    it("puts the new node at its index and keeps the others", () => {
      const before = [...tree.childNodes];
      const ws = new Workspace();
      ws._list = ctx.workspaces;
      ctx.workspaces.splice(1, 0, ws);

      ctx.workspaceManager.emit("workspace-added", ctx.workspaceManager, 1);

      expect(tree.childNodes.map((n) => n.nodeValue)).toEqual(ctx.workspaces);
      expect(tree.childNodes.filter((n) => n.nodeValue !== ws)).toEqual(before);
      expect(rules()).toEqual([]);
    });
  });

  // forge-2jxz: the per-workspace window-added signal IDs must stay with their
  // workspace, or disable() can never disconnect them.
  describe("workspace signals", () => {
    it("disconnects the removed workspace's signals and keeps the others'", () => {
      const [ws0, ws1, ws2] = ctx.workspaces;

      ctx.workspaceManager.remove_workspace(ws1, 0);

      expect(ws1.getHandlerCount("window-added")).toBe(0);
      expect(ws0.getHandlerCount("window-added")).toBe(1);
      expect(ws2.getHandlerCount("window-added")).toBe(1);

      tree.workspaceManager.destroy();
      expect(ws0.getHandlerCount("window-added")).toBe(0);
      expect(ws2.getHandlerCount("window-added")).toBe(0);
    });
  });
});
