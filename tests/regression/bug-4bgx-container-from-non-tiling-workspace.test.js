import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { ORIENTATION_TYPES } from "../../lib/extension/tree.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-4bgx: a window that moves alone from a workspace that does not tile to
 * one where windows live drops the share it carried and takes a fair one there
 * (forge-ajin). A container that moved whole kept the share it had on its old
 * workspace: beside a window holding the whole of the new one it came out at
 * 0.3 / 1.3, about a quarter, instead of half.
 */
describe("forge-4bgx: a container from a non-tiling workspace takes a fair share", () => {
  let ctx;
  let wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount: 2 } },
    });
    wm = ctx.windowManager;
    vi.spyOn(wm, "renderTree").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  function track(id, workspace) {
    const metaWindow = createMockWindow({ id, title: id, workspace });
    workspace._windows.push(metaWindow);
    wm.trackWindow(ctx.display, metaWindow);
    wm.updateMetaWorkspaceMonitor("track", 0, metaWindow);
    wm.processFloats();
    return wm.findNodeWindow(metaWindow);
  }

  function moveToWorkspace(nodes, workspace) {
    for (const node of nodes) {
      const metaWindow = node.nodeValue;
      const from = metaWindow.get_workspace();
      from._windows.splice(from._windows.indexOf(metaWindow), 1);
      workspace._windows.push(metaWindow);
      metaWindow.change_workspace(workspace);
    }
    // What the reconcile the workspace-changed burst queues does, then its render
    wm._reconcileWindowHomes();
    wm.processFloats();
  }

  // ws0: A (0.7) | [B / C] (0.3), floating since ws0 does not tile; ws1: Y
  // alone with the whole of it
  function containerOnWs0() {
    const [ws0, ws1] = ctx.workspaces;
    const a = track("A", ws0);
    const b = track("B", ws0);
    const con = ctx.tree.split(b, ORIENTATION_TYPES.VERTICAL, true);
    const c = track("C", ws0);
    ctx.tree.detach(c);
    ctx.tree.attach(c, con);
    a.percent = 0.7;
    con.percent = 0.3;
    const y = track("Y", ws1);
    y.percent = 1.0;
    ctx.settings.set_string("workspace-skip-tile", "0");
    wm.processFloats();
    expect(b.mode).toBe(WINDOW_MODES.FLOAT);
    expect(con.percent).toBe(0.3);
    return { b, c, con, y };
  }

  it("moved whole next to the one tile there, it takes half", () => {
    const { b, c, con, y } = containerOnWs0();

    moveToWorkspace([b, c], ctx.workspaces[1]);

    expect(con.parentNode).toBe(y.parentNode);
    expect(b.mode).toBe(WINDOW_MODES.TILE);
    expect(con.percent).toBeCloseTo(0.5);
    expect(y.percent).toBeCloseTo(0.5);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  it("moved whole to a workspace that does not tile either, it takes half when that one tiles", () => {
    const { b, c, con, y } = containerOnWs0();
    ctx.settings.set_string("workspace-skip-tile", "0,1");
    wm.processFloats();
    expect(y.mode).toBe(WINDOW_MODES.FLOAT);

    moveToWorkspace([b, c], ctx.workspaces[1]);
    expect(con.parentNode).toBe(y.parentNode);
    ctx.settings.set_string("workspace-skip-tile", "0");
    wm.processFloats();

    expect(b.mode).toBe(WINDOW_MODES.TILE);
    expect(con.percent).toBeCloseTo(0.5);
    expect(y.percent).toBeCloseTo(0.5);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });
});
