import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-5tug: with animations on, the closed window's actor is destroyed
 * only after the close animation, by when Mutter's default focus has already
 * moved off it, so the focus restore never ran. Mutter emits "unmanaging"
 * before that refocus, with the node still attached, so the restore runs there.
 */
describe("Bug forge-5tug: focus restore runs on unmanaging, not on the animated actor destroy", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    vi.spyOn(ctx.windowManager, "renderTree").mockImplementation(() => {});
    vi.spyOn(ctx.windowManager, "queueEvent").mockImplementation(() => {});
    vi.spyOn(ctx.windowManager, "removeWindowOverrides").mockImplementation(() => {});
  });

  afterEach(() => {
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  it("closing B in A B C (focused A, C, B) focuses C although destroy fires after focus moved", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0);
    const wins = ["A", "B", "C"].map((id) => createMockWindow({ id, title: id }));
    const nodes = wins.map((w) => {
      const n = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, w);
      n.mode = WINDOW_MODES.TILE;
      return n;
    });
    const [winA, winB, winC] = wins;
    wins.forEach((w) => ctx.windowManager._bindWindowSignals(w, w.get_compositor_private()));
    // Focus A, C, then B through the real focus handler, as Mutter does.
    for (const w of [winA, winC, winB]) {
      ctx.display.get_focus_window.mockReturnValue(w);
      w.emit("focus", w);
    }

    const activateA = vi.spyOn(winA, "activate");
    const activateC = vi.spyOn(winC, "activate");

    // Mutter: unmanaging fires while B still has focus.
    ctx.display.get_focus_window.mockReturnValue(winB);
    winB.emit("unmanaging", winB);
    expect(activateC).toHaveBeenCalled();
    expect(activateA).not.toHaveBeenCalled();

    // The close animation ends later; focus has moved by then and nothing re-runs.
    activateC.mockClear();
    ctx.display.get_focus_window.mockReturnValue(winC);
    vi.spyOn(ctx.tree, "findNodeByActor").mockReturnValue(nodes[1]);
    ctx.windowManager.windowDestroy(winB.get_compositor_private());
    expect(activateC).not.toHaveBeenCalled();
    expect(activateA).not.toHaveBeenCalled();
  });
});
