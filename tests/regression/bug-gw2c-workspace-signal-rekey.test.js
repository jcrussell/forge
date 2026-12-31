import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * Bug forge-gw2c: _workspaceSignals was keyed by workspace INDEX while the
 * signals are connected on the workspace OBJECT. After a reorder the
 * index→object association went stale, so a later removal disconnected the
 * WRONG workspace (stranding a survivor's window-added handler) and destroy()
 * missed the right one (leaking handlers past disable()).
 *
 * The map is keyed by the Meta.Workspace itself, so a reorder cannot desync it.
 */
describe("Bug forge-gw2c: workspace signals stay with their workspace", () => {
  let ctx, wsm, A, B, C;
  const handlers = (ws) => ws.getHandlerCount("window-added");

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount: 3, activeWorkspaceIndex: 0 } },
    });
    wsm = ctx.tree.workspaceManager;
    [A, B, C] = ctx.workspaces;
    vi.spyOn(ctx.windowManager, "renderTree").mockImplementation(() => {});
    ctx.windowManager._bindSignals();
  });

  afterEach(() => ctx.cleanup());

  it("a reorder keeps one handler on each workspace", () => {
    ctx.workspaceManager.reorder_workspace(C, 1);

    expect([A, B, C].map(handlers)).toEqual([1, 1, 1]);
  });

  it("removing a workspace after a reorder disconnects that workspace and no other", () => {
    // A,C,B after the reorder; removing C (index 1) must not touch B
    ctx.workspaceManager.reorder_workspace(C, 1);

    ctx.workspaceManager.remove_workspace(C, 0);

    expect(handlers(C)).toBe(0);
    expect(handlers(A)).toBe(1);
    expect(handlers(B)).toBe(1);
  });

  it("destroy disconnects every bound workspace after a reorder (no leak)", () => {
    ctx.workspaceManager.reorder_workspace(C, 1);

    wsm.destroy();

    expect([A, B, C].map(handlers)).toEqual([0, 0, 0]);
  });
});
