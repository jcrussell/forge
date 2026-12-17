import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createContainerNode,
  createMockWindow,
  createWindowManagerFixture,
  createWindowNode,
} from "../mocks/helpers/index.js";

/**
 * forge-2s5b / forge-5k87: Meta.WorkspaceManager.reorder_workspace() changes
 * workspace indices WITHOUT emitting workspace-added/removed and WITHOUT
 * per-window workspace-changed, so the tree's index-keyed nodes (ws{n},
 * mo{m}ws{n}) point at the wrong workspaces. Reloading the tree fixed the keys
 * but rebuilt every workspace flat: splits and percents were lost.
 *
 * The workspace signal map holds each node's Meta.Workspace, so a reorder now
 * renames each workspace node and its monitor nodes to the new index and sorts
 * the root's children: every node, layout and percent is kept. When the active
 * index moves, Mutter emits active-workspace-changed BEFORE workspaces-reordered;
 * that handler renames the nodes first, so it never acts on the stale keys.
 */
describe("forge-2s5b: workspaces-reordered keeps the tree", () => {
  let ctx, tree, wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount: 3, activeWorkspaceIndex: 0 } },
    });
    tree = ctx.tree;
    wm = ctx.windowManager;
    vi.spyOn(wm, "renderTree").mockImplementation(() => {});
    wm._bindSignals();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  /** ws0's monitor: VSPLIT [A .3, TABBED[B, C] .7] */
  function buildWs0() {
    const wsNode = tree.findNode("ws0");
    const monitor = tree.findNode("mo0ws0");
    monitor.layout = LAYOUT_TYPES.VSPLIT;
    const a = createWindowNode(tree, monitor, {
      windowOverrides: { workspace: ctx.workspaces[0] },
    }).nodeWindow;
    const group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    createWindowNode(tree, group, { windowOverrides: { workspace: ctx.workspaces[0] } });
    createWindowNode(tree, group, { windowOverrides: { workspace: ctx.workspaces[0] } });
    a.percent = 0.3;
    group.percent = 0.7;
    return { wsNode, monitor, a, group };
  }

  it("keeps every node and percent and renames the nodes to the new indices", () => {
    const [ws0, ws1, ws2] = ctx.workspaces;
    const { wsNode, monitor, a, group } = buildWs0();
    const ws1Node = tree.findNode("ws1");
    const ws2Node = tree.findNode("ws2");
    const reload = vi.spyOn(wm, "reloadTree");

    ctx.workspaceManager.reorder_workspace(ws0, 2);

    expect(reload).not.toHaveBeenCalled();
    expect(tree.childNodes).toEqual([ws1Node, ws2Node, wsNode]);
    expect(tree.childNodes.map((n) => n.nodeValue)).toEqual(["ws0", "ws1", "ws2"]);
    expect(tree.findNode("ws2")).toBe(wsNode);
    expect(tree.findNode("mo0ws2")).toBe(monitor);
    expect(tree.findNode("mo0ws0")).toBe(ws1Node.childNodes[0]);
    expect(monitor.layout).toBe(LAYOUT_TYPES.VSPLIT);
    expect(monitor.childNodes).toEqual([a, group]);
    expect(group.layout).toBe(LAYOUT_TYPES.TABBED);
    expect([a.percent, group.percent]).toEqual([0.3, 0.7]);
    expect(tree.verifyIntegrity()).toEqual([]);
    // The signal map follows the workspaces to their new indices
    const signals = tree.workspaceManager._workspaceSignals;
    expect([0, 1, 2].map((i) => signals.get(i).workspace)).toEqual([ws1, ws2, ws0]);
  });

  it("renames the nodes before active-workspace-changed acts on them", () => {
    const [ws0] = ctx.workspaces;
    const { wsNode } = buildWs0();
    let seen;
    vi.spyOn(wm, "_rehomeStickyWindows").mockImplementation(() => {
      seen = tree.findNode(`ws${ctx.workspaceManager.get_active_workspace_index()}`);
    });

    // ws0 is active, so moving it emits active-workspace-changed first
    ctx.workspaceManager.reorder_workspace(ws0, 2);

    expect(wm._rehomeStickyWindows).toHaveBeenCalled();
    expect(seen).toBe(wsNode);
  });

  it("tiles a window opened afterwards under the moved workspace's node", () => {
    const [ws0, ws1, ws2] = ctx.workspaces;
    const { monitor } = buildWs0();

    // ws0 stays active and is now at index 2, where ws2's node used to be
    ctx.workspaceManager.reorder_workspace(ws0, 2);
    const metaWindow = createMockWindow({ workspace: ws0 });
    wm.trackWindow(null, metaWindow);

    const node = wm.findNodeWindow(metaWindow);
    expect(monitor.contains(node)).toBe(true);
    for (const ws of [ws1, ws2]) {
      expect(tree.findNode(`mo0ws${ws.index()}`).getNodeByType(NODE_TYPES.WINDOW)).toEqual([]);
    }
  });

  it("rebuilds the tree when a workspace node has no workspace in the signal map", () => {
    const [ws0] = ctx.workspaces;
    tree.workspaceManager.unbindWorkspaceSignals(1);
    const destroy = vi.spyOn(tree.workspaceManager, "destroy");
    const reload = vi.spyOn(wm, "reloadTree").mockImplementation(() => {});

    ctx.workspaceManager.reorder_workspace(ws0, 2);

    expect(destroy).toHaveBeenCalled();
    expect(reload).toHaveBeenCalledWith("workspaces-reordered");
  });
});

/**
 * forge-5k87: workspace-skip-tile marks follow their workspaces through a
 * reorder, as they do through a removal (forge-33b7).
 */
describe("forge-5k87: workspace-skip-tile follows workspaces when they are reordered", () => {
  let ctx, wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount: 3, activeWorkspaceIndex: 0 } },
      settings: { "workspace-skip-tile": "0" },
    });
    wm = ctx.windowManager;
    vi.spyOn(wm, "renderTree").mockImplementation(() => {});
    wm._bindSignals();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it("keeps a non-tiling workspace non-tiling and tiles the one moved into its slot", () => {
    const [ws0, ws1] = ctx.workspaces;
    const onWs0 = createMockWindow({ workspace: ws0 });
    const onWs1 = createMockWindow({ workspace: ws1 });

    // ws0 moves to index 1; ws1 moves into index 0, the marked slot
    ctx.workspaceManager.reorder_workspace(ws0, 1);

    expect(ctx.settings.get_string("workspace-skip-tile")).toBe("1");
    expect(wm.isActiveWindowWorkspaceTiled(onWs0)).toBe(false);
    expect(wm.isActiveWindowWorkspaceTiled(onWs1)).toBe(true);
  });

  it("moves every mark with its workspace", () => {
    ctx.settings.set_string("workspace-skip-tile", "0,2,7,x");
    const [ws0] = ctx.workspaces;

    // [ws0, ws1, ws2] -> [ws1, ws2, ws0]
    ctx.workspaceManager.reorder_workspace(ws0, 2);

    expect(ctx.settings.get_string("workspace-skip-tile")).toBe("2,1,7,x");
  });
});
