import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createWindowManagerFixture } from "../mocks/helpers/index.js";
import { Workspace } from "../mocks/gnome/Meta.js";

/**
 * Bug forge-pj65: bindWorkspaceSignals connected "window-added" UNCONDITIONALLY but
 * stored the signal id only when the workspace had an index >= 0. A workspace whose
 * index() returned -1 got a handler connected on the long-lived Meta.Workspace whose
 * id was dropped on the floor — never disconnected, surviving disable() and pinning
 * the WindowManager.
 *
 * The ids are kept by workspace object, so every handler connected is one
 * destroy() disconnects, whatever the workspace's index.
 */
describe("Bug forge-pj65: no untracked connect on a workspace", () => {
  let ctx, wsm;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    wsm = ctx.tree.workspaceManager;
  });

  afterEach(() => ctx.cleanup());

  it("disconnects on destroy a handler bound on a workspace Mutter does not list", () => {
    const orphan = new Workspace({ index: -1 });

    wsm.bindWorkspaceSignals(orphan);
    wsm.bindWorkspaceSignals(orphan);
    expect(orphan.getHandlerCount("window-added")).toBe(1);

    wsm.destroy();
    expect(orphan.hasHandlers("window-added")).toBe(false);
  });
});
