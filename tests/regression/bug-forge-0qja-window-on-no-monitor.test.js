import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createTreeFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { MotionDirection } from "../mocks/gnome/Meta.js";

/**
 * forge-0qja: Mutter's get_monitor_neighbor_index() does not check the monitor it is
 * given: with -1, the monitor of a window that is on none, it crashes the shell.
 */
describe("forge-0qja: a directional command on a window on no monitor", () => {
  let ctx, node;

  beforeEach(() => {
    ctx = createTreeFixture({ fullExtWm: true });
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const metaWindow = createMockWindow({ id: "w", workspace: ctx.workspaces[0] });
    node = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, metaWindow);
    node.mode = WINDOW_MODES.TILE;
    vi.spyOn(metaWindow, "get_monitor").mockReturnValue(-1);
    ctx.display.get_monitor_neighbor_index.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  it.each(["focus", "swap", "move"])("%s asks Mutter for no neighbour", (command) => {
    expect(() => ctx.tree[command](node, MotionDirection.UP)).not.toThrow();
    expect(ctx.display.get_monitor_neighbor_index).not.toHaveBeenCalled();
  });
});
