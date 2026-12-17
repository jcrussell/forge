import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-7h5i: a window that moved to a workspace whose only window floated there
 * (its workspace or monitor did not tile) kept the percent it carried, while the
 * window there kept the whole workspace. Once tiling came back they split 2:1.
 * The window it joins now counts though it floats, so the arrival takes its
 * share when they tile.
 */
describe("forge-7h5i: a window that joins floating windows takes its share", () => {
  let ctx;
  let wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount: 2 }, display: { monitorCount: 2 } },
    });
    wm = ctx.windowManager;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  function track(id, workspace, overrides = {}) {
    const metaWindow = createMockWindow({ id, title: id, workspace, monitor: 1, ...overrides });
    workspace._windows.push(metaWindow);
    wm.trackWindow(ctx.display, metaWindow);
    wm.updateMetaWorkspaceMonitor("track", 1, metaWindow);
    return wm.findNodeWindow(metaWindow);
  }

  function moveToWorkspace(node, workspace) {
    const metaWindow = node.nodeValue;
    const from = metaWindow.get_workspace();
    from._windows.splice(from._windows.indexOf(metaWindow), 1);
    workspace._windows.push(metaWindow);
    metaWindow.change_workspace(workspace);
    // What the reconcile workspace-changed queues does, then its render
    wm._reconcileWindowHomes();
    wm.processFloats();
  }

  it.each([
    // The bead's repro: the monitor does not tile either, so A floats before it moves
    ["A floats before it moves", "1"],
    ["A tiles until it moves", ""],
  ])("splits the workspace evenly once it tiles again (%s)", (_, monitorSkip) => {
    const [ws0, ws1] = ctx.workspaces;
    const b = track("B", ws0);
    const a = track("A", ws1);
    // B kept the whole of ws0's second monitor
    b.percent = 1.0;
    ctx.settings.set_string("workspace-skip-tile", "0");
    ctx.settings.set_string("monitor-skip-tile", monitorSkip);
    wm.processFloats();
    expect(b.mode).toBe(WINDOW_MODES.FLOAT);

    moveToWorkspace(a, ws0);
    expect(a.parentNode).toBe(b.parentNode);
    expect(a.mode).toBe(WINDOW_MODES.FLOAT);

    ctx.settings.set_string("workspace-skip-tile", "");
    ctx.settings.set_string("monitor-skip-tile", "");
    wm.processFloats();

    expect(a.mode).toBe(WINDOW_MODES.TILE);
    expect(b.mode).toBe(WINDOW_MODES.TILE);
    expect(a.percent).toBeCloseTo(0.5);
    expect(b.percent).toBeCloseTo(0.5);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  it("keeps the proportions of windows that move onto a float of its own", () => {
    const [ws0, ws1] = ctx.workspaces;
    ctx.configMgr.windowProps.overrides = [{ wmClass: "Float", mode: "float" }];
    const f = track("F", ws0, { wm_class: "Float" });
    const a = track("A", ws1);
    const c = track("C", ws1);
    wm.processFloats();
    expect(f.mode).toBe(WINDOW_MODES.FLOAT);
    a.percent = 0.7;
    c.percent = 0.3;

    // GNOME moves both windows of ws1 together
    [a, c].forEach((node) => {
      const metaWindow = node.nodeValue;
      ws1._windows.splice(ws1._windows.indexOf(metaWindow), 1);
      ws0._windows.push(metaWindow);
      metaWindow.change_workspace(ws0);
    });
    wm._reconcileWindowHomes();
    wm.processFloats();

    expect(a.parentNode).toBe(f.parentNode);
    expect(a.percent).toBeCloseTo(0.7);
    expect(c.percent).toBeCloseTo(0.3);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });
});
