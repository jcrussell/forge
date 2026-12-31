import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LAYOUT_TYPES, ORIENTATION_TYPES } from "../../lib/extension/tree.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-90vk: a window that moves to another workspace alone leaves its
 * container through Tree.rehome, not Tree.detach. A container left holding
 * only a container stayed a container chain until render's cleanTree
 * flattened it (it no longer does). rehome now flattens it as detach does.
 */
describe("forge-90vk: a window rehomed out of a split leaves no container chain", () => {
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

  it("flattens the split it left holding only a split", () => {
    const [ws0, ws1] = ctx.workspaces;
    // ws0: HSPLIT[A, VSPLIT[B, C]]
    const [a, b, c] = ["A", "B", "C"].map((id) => track(id, ws0));
    const outer = ctx.tree.split(a, ORIENTATION_TYPES.HORIZONTAL, true);
    ctx.tree.detach(b);
    ctx.tree.attach(b, outer);
    const inner = ctx.tree.split(b, ORIENTATION_TYPES.VERTICAL, true);
    ctx.tree.detach(c);
    ctx.tree.attach(c, inner);
    track("Y", ws1);
    expect(ctx.tree.verifyIntegrity()).toEqual([]);

    const metaWindow = a.nodeValue;
    ws0._windows.splice(ws0._windows.indexOf(metaWindow), 1);
    ws1._windows.push(metaWindow);
    metaWindow.change_workspace(ws1);
    wm._reconcileWindowHomes();

    expect(ctx.tree.verifyIntegrity()).toEqual([]);
    expect(outer.layout).toBe(LAYOUT_TYPES.VSPLIT);
    expect(outer.childNodes).toEqual([b, c]);
  });
});
