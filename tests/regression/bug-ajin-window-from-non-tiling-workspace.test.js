import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-ajin: a window that tiled on a workspace, floated there when the
 * workspace stopped tiling, and then moved to a workspace that tiles kept the
 * percent it had on its old workspace and got no share of the new one: it sat
 * beside a window that kept the whole one. It now drops that percent as it
 * arrives and takes its share when it tiles.
 */
describe("forge-ajin: a window from a non-tiling workspace takes its share", () => {
  let ctx;
  let wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount: 2 } },
    });
    wm = ctx.windowManager;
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
    return wm.findNodeWindow(metaWindow);
  }

  // A and B tile on ws0, then ws0 stops tiling and they float there
  function floatedOnWs0(bPercent) {
    const [ws0, ws1] = ctx.workspaces;
    const a = track("A", ws0);
    const b = track("B", ws0);
    const y = track("Y", ws1);
    a.percent = 1 - bPercent;
    b.percent = bPercent;
    y.percent = 1.0;
    ctx.settings.set_string("workspace-skip-tile", "0");
    wm.processFloats();
    expect(b.mode).toBe(WINDOW_MODES.FLOAT);
    expect(y.mode).toBe(WINDOW_MODES.TILE);
    return { b, y };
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
    ["no percent", 0],
    ["a stale percent", 1 / 3],
  ])("splits the workspace it moves to with the window there (%s)", (_, bPercent) => {
    const { b, y } = floatedOnWs0(bPercent);

    moveToWorkspace(b, ctx.workspaces[1]);

    expect(b.mode).toBe(WINDOW_MODES.TILE);
    expect(b.parentNode).toBe(y.parentNode);
    expect(b.percent).toBeCloseTo(0.5);
    expect(y.percent).toBeCloseTo(0.5);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });

  it("keeps the proportions of the windows there", () => {
    const { b, y } = floatedOnWs0(1 / 3);
    const z = track("Z", ctx.workspaces[1]);
    y.percent = 0.7;
    z.percent = 0.3;

    moveToWorkspace(b, ctx.workspaces[1]);

    expect(b.percent).toBeCloseTo(1 / 3);
    expect(b.percent + y.percent + z.percent).toBeCloseTo(1);
    expect(y.percent / z.percent).toBeCloseTo(0.7 / 0.3);
  });

  it("takes its share only when it tiles on the workspace it moves to", () => {
    const { b, y } = floatedOnWs0(1 / 3);
    // A float rule matches it
    const exempt = wm.isFloatingExempt.bind(wm);
    const rule = vi
      .spyOn(wm, "isFloatingExempt")
      .mockImplementation((metaWindow) => metaWindow === b.nodeValue || exempt(metaWindow));

    moveToWorkspace(b, ctx.workspaces[1]);

    expect(b.mode).toBe(WINDOW_MODES.FLOAT);
    expect(y.percent).toBeCloseTo(1.0);

    rule.mockRestore();
    wm.processFloats();

    expect(b.percent).toBeCloseTo(0.5);
    expect(y.percent).toBeCloseTo(0.5);
  });
});
