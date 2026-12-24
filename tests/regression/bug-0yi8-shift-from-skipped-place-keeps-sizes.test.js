import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ORIENTATION_TYPES } from "../../lib/extension/tree.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-0yi8: windows keep their sizes where windows do not tile, for when they
 * tile again. All of them shifting together to an empty workspace that tiles, as
 * when GNOME inserts one before theirs, came out even: the new place was settled
 * while they still floated, which took their shares.
 */
describe("forge-0yi8: windows shifted together to a place that tiles keep their sizes", () => {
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

  // As GNOME sends them: every window has moved by the time the reconcile runs
  function send(nodes, from, to) {
    for (const { nodeValue } of nodes) {
      from._windows.splice(from._windows.indexOf(nodeValue), 1);
      to._windows.push(nodeValue);
      nodeValue.change_workspace(to);
    }
    wm._reconcileWindowHomes();
    wm.processFloats();
  }

  /** A at 3/4 and B at 1/4 on `workspace`, which then stops tiling */
  function skippedPair(workspace) {
    const [a, b] = ["A", "B"].map((id) => track(id, workspace));
    ctx.tree.setShares(
      a.parentNode,
      new Map([
        [a, 0.75],
        [b, 0.25],
      ])
    );
    ctx.settings.set_string("workspace-skip-tile", `${workspace.index()}`);
    wm.processFloats();
    expect([a.isFloat(), a.percent, b.percent]).toEqual([true, 0.75, 0.25]);
    return [a, b];
  }

  function expectSizesKept(a, b, workspace) {
    expect(a.parentNode).toBe(ctx.tree.monitorNode(workspace, 0));
    expect(a.isTile()).toBe(true);
    expect(a.percent).toBeCloseTo(0.75);
    expect(b.percent).toBeCloseTo(0.25);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  }

  it("from a workspace in workspace-skip-tile", () => {
    const [ws0, ws1] = ctx.workspaces;
    const [a, b] = skippedPair(ws0);

    send([a, b], ws0, ws1);

    expectSizesKept(a, b, ws1);
  });

  it("from a workspace in workspace-skip-tile that is removed", () => {
    const [ws0, ws1] = ctx.workspaces;
    const [a, b] = skippedPair(ws1);
    wm._bindSignals();
    // An idle in the shell: workspace-removed comes first
    vi.spyOn(wm, "_queueWindowHomeReconcile").mockImplementation(() => {});

    ctx.workspaceManager.remove_workspace(ws1, 0);
    wm.processFloats();

    expectSizesKept(a, b, ws0);
  });

  it("when a window of a removed workspace joins them where they do not tile", () => {
    const [ws0, ws1] = ctx.workspaces;
    const [a, b] = skippedPair(ws1);
    track("C", ws0);
    wm._bindSignals();
    vi.spyOn(wm, "_queueWindowHomeReconcile").mockImplementation(() => {});

    // ws1 takes index 0, and until the mark follows it, it reads as one that tiles
    ctx.workspaceManager.remove_workspace(ws0, 0);
    wm.processFloats();

    expect(ctx.settings.get_string("workspace-skip-tile")).toBe("0");
    expect([a.isFloat(), a.percent, b.percent]).toEqual([true, 0.75, 0.25]);
  });

  it("when one from a container that stays arrives after them", () => {
    const [ws0, ws1] = ctx.workspaces;
    const [a, b, c, d] = ["A", "B", "C", "D"].map((id) => track(id, ws0));
    const con = ctx.tree.split(c, ORIENTATION_TYPES.VERTICAL, true);
    ctx.tree.detach(d);
    ctx.tree.attach(d, con);
    ctx.tree.setShares(
      a.parentNode,
      new Map([
        [a, 0.6],
        [b, 0.1],
        [con, 0.3],
      ])
    );
    ctx.settings.set_string("workspace-skip-tile", "0");
    wm.processFloats();

    send([a, b, c], ws0, ws1);

    // C is new there and takes a third; A and B keep their proportions
    expect(c.percent).toBeCloseTo(1 / 3);
    expect(a.percent / b.percent).toBeCloseTo(6);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);
  });
});
