import { describe, it, expect, beforeEach, vi } from "vitest";
import { Node, NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import {
  createMockWindow,
  createTreeFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  createContainerNode,
} from "../../mocks/helpers/index.js";
import { Workspace } from "../../mocks/gnome/Meta.js";
import { WINDOW_MODES } from "../../../lib/extension/window.js";

/**
 * forge-fhen.5: Tree.verifyIntegrity() is the dev-build structural invariant
 * checker that catches the reparent/splice/single-parent corruption class
 * (forge-bomy, forge-v2yz, forge-mo27) at runtime. It walks ROOT over
 * childNodes/parentNode and collects EVERY violation of the canonical rule set
 * (parent-ref, duplicate-node, cycle, depth-exceeded, empty-con, con-chain,
 * window-not-leaf, workspace-sync, monitor-children, share-sum) rather than stopping at the first. This is the pure
 * in-memory subset of the e2e oracle in bridge.js fuzzCheckInvariants();
 * geometry/shape checks stay in bridge.js.
 */
describe("forge-fhen.5: Tree.verifyIntegrity structural invariants", () => {
  let ctx;

  beforeEach(() => {
    ctx = createTreeFixture({ fullExtWm: true, settings: { "tiling-mode-enabled": true } });
  });

  const rulesOf = (tree) => tree.verifyIntegrity().map((v) => v.rule);

  it("reports no violations for the fresh scaffold tree", () => {
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  it("reports no violations for a healthy tiled tree", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    createWindowNode(ctx.tree, monitor);
    createWindowNode(ctx.tree, monitor);
    const con = createContainerNode(monitor, LAYOUT_TYPES.VSPLIT);
    createWindowNode(ctx.tree, con);
    createWindowNode(ctx.tree, con);

    const violations = ctx.tree.verifyIntegrity();
    expect(violations).toEqual([]);
  });

  it("flags parent-ref when a child's parentNode disagrees with its container", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    const a = createWindowNode(ctx.tree, monitor).nodeWindow;
    const b = createWindowNode(ctx.tree, monitor).nodeWindow;

    // b stays in monitor.childNodes but its parentNode is repointed at a sibling.
    b.parentNode = a;

    const rules = rulesOf(ctx.tree);
    expect(rules).toContain("parent-ref");
    // The offending node is described in the returned entry.
    const entry = ctx.tree.verifyIntegrity().find((v) => v.rule === "parent-ref");
    expect(entry.ref).toBe(b);
    expect(typeof entry.node).toBe("string");
  });

  it("flags duplicate-node when one node object is reachable via two parents", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const a = createWindowNode(ctx.tree, monitor).nodeWindow;

    // Splice the SAME node object under a second live CON without detaching it.
    const con = createContainerNode(monitor, LAYOUT_TYPES.HSPLIT);
    con.childNodes.push(a);

    expect(rulesOf(ctx.tree)).toContain("duplicate-node");
  });

  it("flags empty-con for a CON node with zero children", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    createContainerNode(monitor, LAYOUT_TYPES.HSPLIT); // no children appended

    expect(rulesOf(ctx.tree)).toContain("empty-con");
  });

  it("flags con-chain for a CON whose only child is a CON", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const outer = createContainerNode(monitor, LAYOUT_TYPES.HSPLIT);
    const inner = createContainerNode(outer, LAYOUT_TYPES.VSPLIT);
    createWindowNode(ctx.tree, inner);
    createWindowNode(ctx.tree, inner);

    const entry = ctx.tree.verifyIntegrity().find((v) => v.rule === "con-chain");
    expect(entry.ref).toBe(outer);
  });

  it("flags con-chain for a group whose only child is a group", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const outer = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    const inner = createContainerNode(outer, LAYOUT_TYPES.STACKED);
    createWindowNode(ctx.tree, inner);

    expect(rulesOf(ctx.tree)).toEqual(["con-chain"]);
  });

  it("keeps a stacked or tabbed group whose only child is a split, and a CON of one window", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    for (const layout of [LAYOUT_TYPES.STACKED, LAYOUT_TYPES.TABBED]) {
      const group = createContainerNode(monitor, layout);
      const split = createContainerNode(group, LAYOUT_TYPES.HSPLIT);
      createWindowNode(ctx.tree, split);
      createWindowNode(ctx.tree, split);
    }
    createWindowNode(ctx.tree, createContainerNode(monitor, LAYOUT_TYPES.VSPLIT));

    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  it("flags window-not-leaf for a WINDOW node carrying children", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const a = createWindowNode(ctx.tree, monitor).nodeWindow;

    // A WINDOW is a leaf by construction; a corrupt insert gives it a child.
    const bogusChild = new Node(NODE_TYPES.WINDOW, createMockWindow());
    a.childNodes.push(bogusChild);
    bogusChild.parentNode = a;

    expect(rulesOf(ctx.tree)).toContain("window-not-leaf");
  });

  it("flags cycle when a node becomes its own ancestor", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const con = createContainerNode(monitor, LAYOUT_TYPES.HSPLIT);

    // con's child list re-includes its own ancestor -> self-ancestor cycle.
    con.childNodes.push(monitor);

    const rules = rulesOf(ctx.tree);
    expect(rules).toContain("cycle");
  });

  it("collects ALL violations in one pass rather than stopping at the first", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    const a = createWindowNode(ctx.tree, monitor).nodeWindow;

    // Corruption #1: an empty CON.
    createContainerNode(monitor, LAYOUT_TYPES.HSPLIT);
    // Corruption #2: a WINDOW with a child.
    const bogusChild = new Node(NODE_TYPES.WINDOW, createMockWindow());
    a.childNodes.push(bogusChild);
    bogusChild.parentNode = a;

    const rules = rulesOf(ctx.tree);
    expect(rules).toContain("empty-con");
    expect(rules).toContain("window-not-leaf");
  });

  describe("share-sum", () => {
    /** Windows in a horizontal split of the monitor with these shares */
    function split(shares, parent = getWorkspaceAndMonitor(ctx).monitor) {
      parent.layout = LAYOUT_TYPES.HSPLIT;
      return shares.map((share) => {
        const { nodeWindow } = createWindowNode(ctx.tree, parent);
        nodeWindow.percent = share;
        return nodeWindow;
      });
    }

    it("keeps tiles that all have no share, or shares that sum to 1", () => {
      split([0, 0, 0]);
      split([0.5, 0.3, 0.2], createContainerNode(getWorkspaceAndMonitor(ctx).monitor));

      expect(rulesOf(ctx.tree)).toEqual([]);
    });

    it("flags tiles whose shares do not sum to 1", () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      split([0.5, 0.3]);

      const entry = ctx.tree.verifyIntegrity().find((v) => v.rule === "share-sum");
      expect(entry.ref).toBe(monitor);
    });

    it("flags a tile with no share beside tiles that have one", () => {
      split([0.6, 0.4, 0]);

      expect(rulesOf(ctx.tree)).toEqual(["share-sum"]);
    });

    it("flags a float, a minimized window or a container of those that keeps a share", () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      const [, float] = split([0.5, 0.2, 0.5]);
      float.mode = WINDOW_MODES.FLOAT;
      expect(rulesOf(ctx.tree)).toEqual(["share-sum"]);

      float.mode = WINDOW_MODES.TILE;
      float.nodeValue.minimized = true;
      expect(rulesOf(ctx.tree)).toEqual(["share-sum"]);

      float.nodeValue.minimized = false;
      float.percent = 0;
      monitor.childNodes.forEach((n) => (n.percent = 0));
      const con = createContainerNode(monitor, LAYOUT_TYPES.VSPLIT);
      split([0], con)[0].mode = WINDOW_MODES.FLOAT;
      con.percent = 0.25;
      expect(rulesOf(ctx.tree)).toEqual(["share-sum"]);
    });

    it("leaves a stacked or tabbed group's shares and a place that does not tile alone", () => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      const [a] = split([0.5, 0.2]);
      a.mode = WINDOW_MODES.FLOAT;
      monitor.layout = LAYOUT_TYPES.STACKED;
      expect(rulesOf(ctx.tree)).toEqual([]);

      monitor.layout = LAYOUT_TYPES.HSPLIT;
      ctx.settings.set_string("workspace-skip-tile", "0");
      expect(rulesOf(ctx.tree)).toEqual([]);
      ctx.settings.set_string("workspace-skip-tile", "");
      ctx.settings.set_string("monitor-skip-tile", "0");
      expect(rulesOf(ctx.tree)).toEqual([]);
      ctx.settings.set_string("monitor-skip-tile", "");
      ctx.settings.set_boolean("tiling-mode-enabled", false);
      expect(rulesOf(ctx.tree)).toEqual([]);
      ctx.settings.set_boolean("tiling-mode-enabled", true);
      expect(rulesOf(ctx.tree)).toEqual(["share-sum"]);
    });
  });

  describe("workspace-sync and monitor-children", () => {
    beforeEach(() => {
      ctx = createTreeFixture({
        globals: { display: { monitorCount: 2 }, workspaceManager: { workspaceCount: 3 } },
      });
    });

    it("flags workspace-sync for a workspace with no node", () => {
      const ws = new Workspace();
      ws._list = ctx.workspaces;
      ctx.workspaces.push(ws);

      const entry = ctx.tree.verifyIntegrity().find((v) => v.rule === "workspace-sync");
      expect(entry.ref).toBe(ctx.tree);
    });

    it("flags workspace-sync for a node left for a removed workspace, without calling it", () => {
      const [, ws1] = ctx.workspaces;
      const ws1Node = ctx.tree.workspaceNode(ws1);
      ctx.workspaces.splice(1, 1);
      const index = vi.spyOn(ws1, "index");

      const entries = ctx.tree.verifyIntegrity();

      expect(entries.map((v) => v.rule)).toContain("workspace-sync");
      expect(entries[0].ref).toBe(ws1Node);
      expect(entries[0].node).toBe("WORKSPACE#1");
      expect(index).not.toHaveBeenCalled();
    });

    it("flags workspace-sync when the nodes are out of index order", () => {
      const [ws0, ws1] = ctx.workspaces;
      ctx.workspaces.splice(0, 2, ws1, ws0);

      expect(rulesOf(ctx.tree)).toEqual(["workspace-sync", "workspace-sync"]);
    });

    it("flags monitor-children for a workspace missing a monitor's node", () => {
      global.display.get_n_monitors.mockReturnValue(3);

      expect(rulesOf(ctx.tree)).toEqual(Array(3).fill("monitor-children"));
    });

    it("flags monitor-children for two nodes of one monitor", () => {
      const wsNode = ctx.tree.workspaceNode(ctx.workspaces[2]);
      wsNode.childNodes[1].monitorIndex = 0;

      const entries = ctx.tree.verifyIntegrity();
      expect(entries.map((v) => [v.rule, v.ref])).toEqual([["monitor-children", wsNode]]);
    });
  });
});
