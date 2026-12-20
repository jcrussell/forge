import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Node, NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import { Workspace } from "../../mocks/gnome/Meta.js";
import { createTreeFixture } from "../../mocks/helpers/index.js";

/**
 * MonitorManager unit tests, on a real Tree:
 * - addMonitor(): a MONITOR node per monitor under a workspace node, carrying
 *   its monitor index, split to suit the monitor's shape
 * - getMonitorCount(): the number of monitors
 */
describe("MonitorManager", () => {
  let ctx, tree, monitorManager;

  const setup = (monitorGeometries) => {
    ctx = createTreeFixture({
      globals: { display: { monitorCount: monitorGeometries.length, monitorGeometries } },
    });
    tree = ctx.tree;
    monitorManager = tree.monitorManager;
  };
  const landscape = (x) => ({ x, y: 0, width: 1920, height: 1080 });
  const portrait = (x) => ({ x, y: 0, width: 1080, height: 1920 });

  /** A workspace node with no monitors yet */
  const bareWorkspaceNode = () => {
    const ws = new Workspace();
    ws._list = ctx.workspaces;
    ctx.workspaces.push(ws);
    const wsNode = new Node(NODE_TYPES.WORKSPACE, ws);
    tree.appendChild(wsNode);
    return wsNode;
  };

  beforeEach(() => setup([landscape(0), landscape(1920)]));

  afterEach(() => {
    ctx.cleanup();
  });

  describe("getMonitorCount()", () => {
    it("returns the number of monitors from display", () => {
      expect(monitorManager.getMonitorCount()).toBe(2);

      global.display.get_n_monitors.mockReturnValue(3);
      expect(monitorManager.getMonitorCount()).toBe(3);
    });
  });

  describe("addMonitor()", () => {
    it("adds one monitor node per monitor, carrying its index", () => {
      const wsNode = bareWorkspaceNode();

      monitorManager.addMonitor(wsNode);

      expect(wsNode.childNodes.map((n) => [n.nodeType, n.monitorIndex])).toEqual([
        [NODE_TYPES.MONITOR, 0],
        [NODE_TYPES.MONITOR, 1],
      ]);
      expect(tree.monitorNode(wsNode.nodeValue, 1)).toBe(wsNode.childNodes[1]);
    });

    it("gives each monitor node a bin of its own, parented in window_group", () => {
      const wsNode = bareWorkspaceNode();

      monitorManager.addMonitor(wsNode);

      const [m0, m1] = wsNode.childNodes;
      expect(m0.actorBin).not.toBe(m1.actorBin);
      for (const node of [m0, m1]) {
        expect(node.actor).toBe(node.actorBin);
        expect(tree.findNode(node.nodeValue)).toBe(node);
        expect(global.window_group.contains(node.actorBin)).toBe(true);
      }
    });

    it("splits each monitor to suit its own shape (#311)", () => {
      ctx.cleanup();
      setup([landscape(0), portrait(1920)]);

      const [m0, m1] = tree.workspaceNode(ctx.workspaces[0]).childNodes;
      expect(m0.layout).toBe(LAYOUT_TYPES.HSPLIT);
      expect(m1.layout).toBe(LAYOUT_TYPES.VSPLIT);
    });

    it("adds three monitor nodes on each workspace of a three-monitor setup", () => {
      ctx.cleanup();
      setup([landscape(0), landscape(1920), landscape(3840)]);

      tree.addWorkspace(ctx.workspaceManager.append_new_workspace(false, 0));

      for (const ws of ctx.workspaces) {
        expect(tree.workspaceNode(ws).childNodes.map((n) => n.monitorIndex)).toEqual([0, 1, 2]);
      }
      expect(tree.verifyIntegrity()).toEqual([]);
    });
  });
});
