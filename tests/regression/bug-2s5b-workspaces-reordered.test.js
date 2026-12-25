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
 * per-window workspace-changed. When the tree keyed its nodes by index
 * (ws{n}, mo{m}ws{n}) they then pointed at the wrong workspaces, and reloading
 * the tree rebuilt every workspace flat: splits and percents were lost.
 *
 * Each workspace node holds its Meta.Workspace, so a reorder only sorts the
 * root's children back into index order: every node, layout and percent is
 * kept. When the active index moves, Mutter emits active-workspace-changed
 * BEFORE workspaces-reordered; that handler sorts first.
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
    const wsNode = tree.workspaceNode(ctx.workspaces[0]);
    const monitor = tree.monitorNode(ctx.workspaces[0], 0);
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

  it("keeps every node and percent and sorts the nodes into the new order", () => {
    const [ws0, ws1, ws2] = ctx.workspaces;
    const { wsNode, monitor, a, group } = buildWs0();
    const ws1Node = tree.workspaceNode(ws1);
    const ws2Node = tree.workspaceNode(ws2);
    const reload = vi.spyOn(wm, "reloadTree");

    ctx.workspaceManager.reorder_workspace(ws0, 2);

    expect(reload).not.toHaveBeenCalled();
    expect(tree.childNodes).toEqual([ws1Node, ws2Node, wsNode]);
    expect(tree.childNodes.map((n) => n.nodeValue)).toEqual([ws1, ws2, ws0]);
    expect(tree.workspaceNode(ws0)).toBe(wsNode);
    expect(tree.monitorNode(ws0, 0)).toBe(monitor);
    expect(monitor.layout).toBe(LAYOUT_TYPES.VSPLIT);
    expect(monitor.childNodes).toEqual([a, group]);
    expect(group.layout).toBe(LAYOUT_TYPES.TABBED);
    expect([a.percent, group.percent]).toEqual([0.3, 0.7]);
    expect(tree.verifyIntegrity()).toEqual([]);
  });

  it("sorts the nodes before active-workspace-changed acts on them", () => {
    const [ws0] = ctx.workspaces;
    const { wsNode } = buildWs0();
    let seen;
    vi.spyOn(wm, "_rehomeStickyWindows").mockImplementation(() => {
      seen = tree.childNodes[ctx.workspaceManager.get_active_workspace_index()];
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
      expect(tree.monitorNode(ws, 0).getNodeByType(NODE_TYPES.WINDOW)).toEqual([]);
    }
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
