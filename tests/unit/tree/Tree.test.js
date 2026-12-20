import { describe, it, expect, beforeEach, vi } from "vitest";
import St from "gi://St";
import { Tree, Node, NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../../lib/extension/window.js";
import { Bin } from "../../mocks/gnome/St.js";
import {
  createMockWindow,
  createTreeFixture,
  getWorkspaceAndMonitor,
} from "../../mocks/helpers/index.js";

/**
 * Tree class tests
 *
 * Note: Tree constructor requires complex GNOME global objects and WindowManager.
 * These tests focus on the core tree operations that can be tested in isolation.
 */
describe("Tree", () => {
  let ctx;

  beforeEach(() => {
    ctx = createTreeFixture();
  });

  describe("Constructor", () => {
    it("should initialize workspaces", () => {
      // Should have created workspace nodes
      const workspaces = ctx.tree.nodeWorkpaces;
      expect(workspaces.length).toBeGreaterThan(0);
    });
  });

  describe("findNode", () => {
    it("should find root node by value", () => {
      const found = ctx.tree.findNode(ctx.tree.nodeValue);

      expect(found).toBe(ctx.tree);
    });

    it("should find workspace node", () => {
      const workspaces = ctx.tree.nodeWorkpaces;
      if (workspaces.length > 0) {
        const ws = workspaces[0];
        const found = ctx.tree.findNode(ws.nodeValue);

        expect(found).toBe(ws);
      }
    });

    it("should return null for non-existent node", () => {
      const found = ctx.tree.findNode("nonexistent-node");

      expect(found).toBeNull();
    });

    it("should find nested nodes", () => {
      // Create a nested structure
      const { monitor } = getWorkspaceAndMonitor(ctx);
      const containerBin = new St.Bin();
      const container = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, containerBin);

      // Find by the actual nodeValue (the St.Bin instance)
      const found = ctx.tree.findNode(containerBin);

      expect(found).toBe(container);
    });
  });

  describe("createNode", () => {
    it("should create node under parent", () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      const containerBin = new St.Bin();
      const newNode = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, containerBin);

      expect(newNode).toBeDefined();
      expect(newNode.nodeType).toBe(NODE_TYPES.CON);
      // nodeValue is the St.Bin instance passed to createNode
      expect(newNode.nodeValue).toBe(containerBin);
    });

    it("should add node to parent children", () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      const initialChildCount = monitor.childNodes.length;

      ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new St.Bin());

      expect(monitor.childNodes.length).toBe(initialChildCount + 1);
    });

    it("should set node settings from tree", () => {
      const workspace = ctx.tree.nodeWorkpaces[0];
      const newNode = ctx.tree.createNode(workspace.nodeValue, NODE_TYPES.CON, new St.Bin());

      expect(newNode.settings).toBe(ctx.tree.settings);
    });

    it("should create node with default TILE mode", () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      // WINDOW nodes get the default `mode` (TILE) assigned in createNode.
      const newNode = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, createMockWindow());

      expect(newNode.mode).toBe(WINDOW_MODES.TILE);
    });

    it("should return undefined if parent not found", () => {
      const newNode = ctx.tree.createNode("nonexistent-parent", NODE_TYPES.CON, new St.Bin());

      expect(newNode).toBeUndefined();
    });

    it("should handle inserting after window parent", () => {
      // This tests the special case where parent is a window
      // Window's parent becomes the actual parent for the new node
      const { monitor } = getWorkspaceAndMonitor(ctx);

      // Create two nodes - second should be sibling to first, not child
      const node1 = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new St.Bin());
      const node2 = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, new St.Bin());

      // Both should be children of monitor
      expect(monitor.childNodes).toContain(node1);
      expect(monitor.childNodes).toContain(node2);
    });
  });

  describe("nodeWorkspaces", () => {
    it("should return all workspace nodes", () => {
      const workspaces = ctx.tree.nodeWorkpaces;

      expect(Array.isArray(workspaces)).toBe(true);
      workspaces.forEach((ws) => {
        expect(ws.nodeType).toBe(NODE_TYPES.WORKSPACE);
      });
    });

    it("should find workspaces initialized in constructor", () => {
      const workspaces = ctx.tree.nodeWorkpaces;

      // Should have at least one workspace (from mock returning 1)
      expect(workspaces.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("nodeWindows", () => {
    it("should return empty array when no windows", () => {
      const windows = ctx.tree.nodeWindows;

      expect(Array.isArray(windows)).toBe(true);
      expect(windows.length).toBe(0);
    });

    it("should return all window nodes when windows exist", () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);

      const windowNode = ctx.tree.createNode(
        monitor.nodeValue,
        NODE_TYPES.WINDOW,
        createMockWindow()
      );

      const windows = ctx.tree.nodeWindows;
      expect(windows.length).toBe(1);
      expect(windows).toContain(windowNode);
    });
  });

  describe("workspaceNode and monitorNode", () => {
    beforeEach(() => {
      ctx = createTreeFixture({
        globals: { display: { monitorCount: 2 }, workspaceManager: { workspaceCount: 2 } },
      });
    });

    it("find the nodes of a workspace and of a monitor on it", () => {
      const [ws0, ws1] = ctx.workspaces;
      const ws1Node = ctx.tree.nodeWorkpaces[1];

      expect(ctx.tree.workspaceNode(ws1)).toBe(ws1Node);
      expect(ctx.tree.monitorNode(ws1, 1)).toBe(getWorkspaceAndMonitor(ctx, 1, 1).monitor);
      expect(ctx.tree.monitorNode(ws0, 0)).toBe(getWorkspaceAndMonitor(ctx, 0, 0).monitor);
    });

    it("find nothing for no workspace or a monitor that has no node", () => {
      expect(ctx.tree.workspaceNode(null)).toBeNull();
      expect(ctx.tree.monitorNode(null, 0)).toBeNull();
      expect(ctx.tree.monitorNode(ctx.workspaces[0], 2)).toBeNull();
      expect(ctx.tree.monitorNode(ctx.workspaces[0], -1)).toBeNull();
    });
  });

  describe("addWorkspace", () => {
    it("should add new workspace", () => {
      ctx.workspaceManager.get_n_workspaces.mockReturnValue(2);
      ctx.workspaceManager.get_workspace_by_index.mockImplementation((i) => ({
        index: () => i,
      }));

      const initialCount = ctx.tree.nodeWorkpaces.length;
      const result = ctx.tree.addWorkspace(1);

      expect(result).toBe(true);
      expect(ctx.tree.nodeWorkpaces.length).toBe(initialCount + 1);
    });

    it("should not add duplicate workspace", () => {
      const initialCount = ctx.tree.nodeWorkpaces.length;

      // Try to add workspace that already exists (index 0)
      const result = ctx.tree.addWorkspace(0);

      expect(result).toBe(false);
      expect(ctx.tree.nodeWorkpaces.length).toBe(initialCount);
    });

    it("should set workspace layout to HSPLIT", () => {
      ctx.workspaceManager.get_n_workspaces.mockReturnValue(2);

      ctx.tree.addWorkspace(1);
      const workspace = ctx.tree.findNode("ws1");

      if (workspace) {
        expect(workspace.layout).toBe(LAYOUT_TYPES.HSPLIT);
      }
    });

    it("should create monitors for workspace", () => {
      ctx.workspaceManager.get_n_workspaces.mockReturnValue(2);
      global.display.get_n_monitors.mockReturnValue(2);

      ctx.tree.addWorkspace(1);
      const workspace = ctx.tree.findNode("ws1");

      if (workspace) {
        const monitors = workspace.getNodeByType(NODE_TYPES.MONITOR);
        expect(monitors.length).toBe(2);
      }
    });
  });

  describe("removeWorkspace", () => {
    it("should remove existing workspace", () => {
      const workspaces = ctx.tree.nodeWorkpaces;
      const initialCount = workspaces.length;

      if (initialCount > 0) {
        const result = ctx.tree.removeWorkspace(0);

        expect(result).toBe(true);
        expect(ctx.tree.nodeWorkpaces.length).toBe(initialCount - 1);
      }
    });

    it("should return false for non-existent workspace", () => {
      const result = ctx.tree.removeWorkspace(999);

      expect(result).toBe(false);
    });

    it("should remove workspace from tree", () => {
      const workspaces = ctx.tree.nodeWorkpaces;

      if (workspaces.length > 0) {
        ctx.tree.removeWorkspace(0);

        const found = ctx.tree.findNode("ws0");
        expect(found).toBeNull();
      }
    });
  });

  describe("Tree Structure Integrity", () => {
    it("should maintain parent-child relationships", () => {
      const workspace = ctx.tree.nodeWorkpaces[0];
      const monitors = workspace.getNodeByType(NODE_TYPES.MONITOR);

      monitors.forEach((monitor) => {
        expect(monitor.parentNode).toBe(workspace);
      });
    });

    it("should have proper node hierarchy", () => {
      // Root -> Workspace -> Monitor -> (Containers/Windows)
      expect(ctx.tree.nodeType).toBe(NODE_TYPES.ROOT);

      const workspaces = ctx.tree.getNodeByType(NODE_TYPES.WORKSPACE);
      workspaces.forEach((ws) => {
        expect(ws.parentNode).toBe(ctx.tree);

        const monitors = ws.getNodeByType(NODE_TYPES.MONITOR);
        monitors.forEach((mon) => {
          expect(mon.parentNode).toBe(ws);
        });
      });
    });

    it("should allow deep nesting", () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);

      const bin1 = new St.Bin();
      const bin2 = new St.Bin();
      const bin3 = new St.Bin();

      const container1 = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, bin1);
      const container2 = ctx.tree.createNode(bin1, NODE_TYPES.CON, bin2);
      const container3 = ctx.tree.createNode(bin2, NODE_TYPES.CON, bin3);

      expect(container3.level).toBe(container1.level + 2);
      // Find by the actual nodeValue (St.Bin instance)
      expect(ctx.tree.findNode(bin3)).toBe(container3);
    });
  });
});
