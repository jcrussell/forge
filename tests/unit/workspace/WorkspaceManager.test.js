import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import { Workspace } from "../../mocks/gnome/Meta.js";
import { createTreeFixture } from "../../mocks/helpers/index.js";

/**
 * WorkspaceManager unit tests, on a real Tree:
 * - addWorkspace(): a node per Meta.Workspace, at its index, with its monitors
 * - removedWorkspaceNodes(): the nodes of workspaces Mutter no longer lists
 * - removeWorkspace(): the node, its scaffold bins and its workspace's signals go
 * - bindWorkspaceSignals() / unbindWorkspaceSignals() / destroy(): window-added
 *   handlers kept per workspace object
 */
describe("WorkspaceManager", () => {
  let ctx, tree, workspaceManager, workspace0, workspace1;
  const handlers = (ws) => ws.getHandlerCount("window-added");

  beforeEach(() => {
    ctx = createTreeFixture({
      globals: { display: { monitorCount: 2 }, workspaceManager: { workspaceCount: 2 } },
    });
    tree = ctx.tree;
    workspaceManager = tree.workspaceManager;
    [workspace0, workspace1] = ctx.workspaces;
  });

  afterEach(() => {
    ctx.cleanup();
  });

  /** Mutter appends a workspace; Forge has not seen it yet */
  const appendWorkspace = () => {
    const ws = new Workspace();
    ws._list = ctx.workspaces;
    ctx.workspaces.push(ws);
    return ws;
  };

  describe("addWorkspace()", () => {
    it("creates a node holding the workspace, with a node per monitor", () => {
      const ws = appendWorkspace();

      expect(workspaceManager.addWorkspace(ws)).toBe(true);

      const wsNode = tree.workspaceNode(ws);
      expect(wsNode.nodeType).toBe(NODE_TYPES.WORKSPACE);
      expect(wsNode.nodeValue).toBe(ws);
      expect(wsNode.parentNode).toBe(tree);
      expect(wsNode.layout).toBe(LAYOUT_TYPES.HSPLIT);
      expect(wsNode.childNodes.map((m) => m.monitorIndex)).toEqual([0, 1]);
    });

    it("parents the workspace's and its monitors' bins in window_group", () => {
      const ws = appendWorkspace();

      workspaceManager.addWorkspace(ws);

      const wsNode = tree.workspaceNode(ws);
      expect(wsNode.actorBin.style_class).toBe("workspace-actor-bg");
      for (const bin of [wsNode.actorBin, ...wsNode.childNodes.map((m) => m.actorBin)]) {
        expect(global.window_group.contains(bin)).toBe(true);
      }
    });

    it("places the node at the workspace's index", () => {
      const ws = new Workspace();
      ws._list = ctx.workspaces;
      ctx.workspaces.splice(1, 0, ws);

      workspaceManager.addWorkspace(ws);

      expect(tree.childNodes.map((n) => n.nodeValue)).toEqual([workspace0, ws, workspace1]);
    });

    it("returns false for a workspace that has a node or no workspace", () => {
      expect(workspaceManager.addWorkspace(workspace0)).toBe(false);
      expect(workspaceManager.addWorkspace(null)).toBe(false);
      expect(tree.childNodes.length).toBe(2);
    });

    it("binds the workspace's signals", () => {
      const ws = appendWorkspace();

      workspaceManager.addWorkspace(ws);

      expect(handlers(ws)).toBe(1);
    });
  });

  describe("removedWorkspaceNodes()", () => {
    it("lists the nodes of workspaces gone from Mutter's list, without calling them", () => {
      const ws1Node = tree.workspaceNode(workspace1);
      ctx.workspaces.splice(1, 1);
      const index = vi.spyOn(workspace1, "index");

      expect(workspaceManager.removedWorkspaceNodes()).toEqual([ws1Node]);
      expect(index).not.toHaveBeenCalled();
    });

    it("lists nothing while the tree matches Mutter", () => {
      expect(workspaceManager.removedWorkspaceNodes()).toEqual([]);
    });
  });

  describe("removeWorkspace()", () => {
    it("removes the node, its bins and the workspace's signals", () => {
      const wsNode = tree.workspaceNode(workspace1);
      const bins = [wsNode.actorBin, ...wsNode.childNodes.map((m) => m.actorBin)];

      workspaceManager.removeWorkspace(wsNode);

      expect(tree.workspaceNode(workspace1)).toBeNull();
      bins.forEach((bin) => expect(global.window_group.contains(bin)).toBe(false));
      expect(handlers(workspace1)).toBe(0);
      expect(handlers(workspace0)).toBe(1);
    });
  });

  describe("bindWorkspaceSignals()", () => {
    it("connects window-added once per workspace", () => {
      workspaceManager.destroy();
      const connectSpy = vi.spyOn(workspace0, "connect");

      workspaceManager.bindWorkspaceSignals(workspace0);
      workspaceManager.bindWorkspaceSignals(workspace0);

      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(connectSpy).toHaveBeenCalledWith("window-added", expect.any(Function));
      expect(workspaceManager._workspaceSignals.get(workspace0)).toHaveLength(1);
    });

    it("queues an added window for a re-home", () => {
      const metaWindow = { get_monitor: () => 0 };
      ctx.extWm.updateMetaWorkspaceMonitor = vi.fn();

      workspace0.emit("window-added", workspace0, metaWindow);

      expect(ctx.extWm._wsWindowAddQueue.has(metaWindow)).toBe(true);
      expect(ctx.extWm.timers.has("window-added")).toBe(true);
      ctx.extWm.timers.clearAll();
    });
  });

  describe("unbindWorkspaceSignals() and destroy()", () => {
    it("unbind disconnects that workspace only", () => {
      workspaceManager.unbindWorkspaceSignals(workspace0);

      expect(handlers(workspace0)).toBe(0);
      expect(handlers(workspace1)).toBe(1);
      expect(workspaceManager._workspaceSignals.has(workspace0)).toBe(false);
    });

    it("destroy disconnects every workspace", () => {
      workspaceManager.destroy();

      expect([workspace0, workspace1].map(handlers)).toEqual([0, 0]);
      expect(workspaceManager._workspaceSignals.size).toBe(0);
    });
  });
});
