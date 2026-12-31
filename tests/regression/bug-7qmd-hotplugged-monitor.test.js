import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LAYOUT_TYPES, NODE_TYPES } from "../../lib/extension/tree.js";
import {
  createContainerNode,
  createWindowManagerFixture,
  createWindowNode,
  getMonitors,
} from "../mocks/helpers/index.js";
import { GrabOp } from "../mocks/gnome/Meta.js";

/**
 * forge-7qmd, forge-85ex: only a new workspace gave the tree its monitor nodes. A monitor
 * plugged in while Forge ran had none, so a window moved to it was pulled back to the old
 * one until some window opened there and reloaded the tree. The node of a monitor that
 * went stayed, with its split.
 */
describe("the tree has a node for each monitor there is", () => {
  let ctx, wm, tree, count;

  /** Two monitors on two workspaces; H[A V[B C]] on the first, `T[D E]` and F on the second. */
  beforeEach(() => {
    count = 2;
    ctx = createWindowManagerFixture({
      globals: {
        display: {
          monitorCount: 2,
          monitorGeometries: [0, 1920, 3840].map((x) => ({ x, y: 0, width: 1920, height: 1080 })),
        },
        workspaceManager: { workspaceCount: 2 },
      },
    });
    ctx.display.get_n_monitors.mockImplementation(() => count);
    ({ windowManager: wm, tree } = ctx);
    const [first, second] = getMonitors(ctx);
    second.layout = LAYOUT_TYPES.VSPLIT;
    tile(first, "A", 0);
    const split = createContainerNode(first, LAYOUT_TYPES.VSPLIT);
    ["B", "C"].forEach((id) => tile(split, id, 0));
    const tabs = createContainerNode(second, LAYOUT_TYPES.TABBED);
    ["D", "E"].forEach((id) => tile(tabs, id, 1));
    tile(second, "F", 1);
  });
  afterEach(() => ctx.cleanup());

  const tile = (parent, id, monitor) =>
    createWindowNode(tree, parent, {
      windowOverrides: { id, monitor, workspace: ctx.workspaces[0] },
    }).nodeWindow;
  const nodeOf = (id) =>
    tree.getNodeByType(NODE_TYPES.WINDOW).find((n) => n.nodeValue.get_id() === id);
  const text = (node) =>
    node.isWindow()
      ? node.nodeValue.get_id()
      : `${{ HSPLIT: "H", VSPLIT: "V", TABBED: "T" }[node.layout]}[${node.childNodes
          .map(text)
          .join(" ")}]`;
  const layouts = () => getMonitors(ctx).map(text);
  const indices = () =>
    tree.childNodes.map((ws) => ws.childNodes.map((node) => node.monitorIndex).join());

  /** Mutter tells of each window it moves, then of the new work areas. */
  const setMonitors = (n, moves) => {
    count = n;
    for (const [id, monitor] of moves) {
      const metaWindow = nodeOf(id).nodeValue;
      metaWindow._monitor = monitor;
      wm.updateMetaWorkspaceMonitor("window-entered-monitor", monitor, metaWindow);
    }
    wm._onWorkareasChanged(ctx.display);
  };
  const toFirst = [
    ["D", 0],
    ["E", 0],
    ["F", 0],
  ];

  it("a new monitor takes a window that moves there", () => {
    setMonitors(3, []);
    expect(indices()).toEqual(["0,1,2", "0,1,2"]);
    expect(layouts().slice(0, 2)).toEqual(["H[A V[B C]]", "V[T[D E] F]"]);

    const { nodeValue: b } = nodeOf("B");
    b._monitor = 2;
    wm.updateMetaWorkspaceMonitor("window-entered-monitor", 2, b);
    expect(layouts()).toEqual(["H[A V[C]]", "V[T[D E] F]", "H[B]"]);
  });

  it("a new monitor has a node in an empty tree too", () => {
    tree.getNodeByType(NODE_TYPES.WINDOW).forEach((node) => tree.removeNode(node));
    setMonitors(3, []);
    expect(indices()).toEqual(["0,1,2", "0,1,2"]);
  });

  it("the node of a monitor that is gone goes, with its bin", () => {
    const bins = tree.getNodeByType(NODE_TYPES.MONITOR).map((node) => node.actorBin);
    setMonitors(1, toFirst);
    expect(indices()).toEqual(["0", "0"]);
    expect(bins.filter((bin) => ctx.windowGroup.contains(bin))).toHaveLength(2);
    expect(tree.verifyIntegrity()).toEqual([]);
  });

  it("a monitor that comes back takes the windows Mutter moves there before it tells of it", () => {
    setMonitors(1, toFirst);
    count = 2;
    const { nodeValue: f } = nodeOf("F");
    f._monitor = 1;
    wm.updateMetaWorkspaceMonitor("window-entered-monitor", 1, f);
    expect(getMonitors(ctx)[1].contains(nodeOf("F"))).toBe(true);
  });

  it("with no monitor left, everything waits where it is", () => {
    const before = layouts();
    setMonitors(0, []);
    expect(layouts()).toEqual(before);
    setMonitors(2, []);
    expect(layouts()).toEqual(before);
  });

  it("a monitor unplugged in mid-drag leaves no node behind", () => {
    const f = nodeOf("F");
    wm._handleGrabOpBegin(ctx.display, f.nodeValue, GrabOp.MOVING_UNCONSTRAINED);
    setMonitors(1, toFirst);
    wm._handleGrabOpEnd(ctx.display, f.nodeValue, GrabOp.MOVING_UNCONSTRAINED);
    expect(indices()).toEqual(["0", "0"]);
    expect(tree.verifyIntegrity()).toEqual([]);
  });

  it("a dragged tile whose monitor went and came back stays where the others joined it", () => {
    const f = nodeOf("F");
    wm._handleGrabOpBegin(ctx.display, f.nodeValue, GrabOp.MOVING_UNCONSTRAINED);
    setMonitors(1, toFirst);
    setMonitors(2, []);
    expect(getMonitors(ctx)[0].contains(f)).toBe(true);
  });

  // D, E and F each on any of three monitors, told in any order; then only the first is left
  const PLACES = [0, 1, 2].flatMap((d) =>
    [0, 1, 2].flatMap((e) => [0, 1, 2].map((f) => ({ D: d, E: e, F: f })))
  );
  const ORDERS = ["DEF", "DFE", "EDF", "EFD", "FDE", "FED"];
  describe.each(ORDERS)("windows told of in the order %s", (order) => {
    it.each(PLACES)("at %j: each is under its monitor and the others stay", (places) => {
      const windows = [...order];
      setMonitors(
        3,
        windows.map((id) => [id, places[id]])
      );
      const monitors = getMonitors(ctx);
      for (const id of windows) expect(monitors[places[id]].contains(nodeOf(id))).toBe(true);
      expect(text(monitors[0])).toMatch(/^H\[A V\[B C\]/);
      expect(tree.verifyIntegrity()).toEqual([]);

      setMonitors(
        1,
        windows.map((id) => [id, 0])
      );
      expect(layouts()).toHaveLength(1);
      expect(layouts()[0]).toMatch(/^H\[A V\[B C\]/);
      expect(tree.getNodeByType(NODE_TYPES.WINDOW)).toHaveLength(6);
      expect(tree.verifyIntegrity()).toEqual([]);
    });
  });
});
