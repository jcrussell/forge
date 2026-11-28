import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * forge-bmmt: closing a focused dialog focused the first window of its
 * container (tile A) instead of the dialog's parent (tile B), overriding
 * Mutter, which focuses the parent.
 */
describe("closing a dialog focuses its parent (forge-bmmt)", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true },
      globals: { workspaceManager: { workspaceCount: 2 } },
    });
    vi.spyOn(ctx.windowManager, "renderTree").mockImplementation(() => {});
    vi.spyOn(ctx.windowManager, "queueEvent").mockImplementation(() => {});
    vi.spyOn(ctx.windowManager, "removeWindowOverrides").mockImplementation(() => {});
  });

  afterEach(() => {
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  function tile(monitor, id) {
    const metaWindow = createMockWindow({ id, title: id });
    metaWindow.change_workspace(ctx.workspaces[0]);
    const node = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, metaWindow);
    node.mode = WINDOW_MODES.TILE;
    return metaWindow;
  }

  function closeFocused(metaWindow) {
    const node = ctx.tree.findNode(metaWindow);
    vi.spyOn(ctx.tree, "findNodeByActor").mockReturnValue(node);
    ctx.display.get_focus_window.mockReturnValue(metaWindow);
    ctx.windowManager.windowDestroy(metaWindow.get_compositor_private());
  }

  it("activates the dialog's parent, not the first tile", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const a = tile(monitor, "A");
    const b = tile(monitor, "B");
    tile(monitor, "C");
    const dialog = createMockWindow({ id: "B (dialog)", title: "B (dialog)", transient_for: b });
    const nodeDialog = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, dialog);
    nodeDialog.mode = WINDOW_MODES.FLOAT;
    const activateA = vi.spyOn(a, "activate");
    const activateB = vi.spyOn(b, "activate");

    closeFocused(dialog);

    expect(activateB).toHaveBeenCalled();
    expect(activateA).not.toHaveBeenCalled();
  });

  it("activates the parent's own parent when the parent can't take focus", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const a = tile(monitor, "A");
    const b = tile(monitor, "B");
    const settings = createMockWindow({ id: "B settings", transient_for: b });
    settings.change_workspace(ctx.workspaces[0]);
    // Unmanaged with its own dialog still closing: no actor.
    settings.get_compositor_private = () => null;
    const dialog = createMockWindow({ id: "confirm", transient_for: settings });
    ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, dialog).mode = WINDOW_MODES.FLOAT;
    const activateA = vi.spyOn(a, "activate");
    const activateB = vi.spyOn(b, "activate");

    closeFocused(dialog);

    expect(activateB).toHaveBeenCalled();
    expect(activateA).not.toHaveBeenCalled();
  });

  it("does not switch workspace to a parent on another workspace", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const a = tile(monitor, "A");
    const elsewhere = createMockWindow({ id: "E" });
    elsewhere.change_workspace(ctx.workspaces[1]);
    const dialog = createMockWindow({ id: "E (dialog)", transient_for: elsewhere });
    ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, dialog).mode = WINDOW_MODES.FLOAT;
    const activateA = vi.spyOn(a, "activate");
    const activateE = vi.spyOn(elsewhere, "activate");

    closeFocused(dialog);

    expect(activateE).not.toHaveBeenCalled();
    expect(activateA).toHaveBeenCalled();
  });

  it("falls back to a sibling when the parent is minimized", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const a = tile(monitor, "A");
    const b = tile(monitor, "B");
    b.minimized = true;
    const dialog = createMockWindow({ id: "B (dialog)", title: "B (dialog)", transient_for: b });
    ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, dialog).mode = WINDOW_MODES.FLOAT;
    const activateA = vi.spyOn(a, "activate");

    closeFocused(dialog);

    expect(activateA).toHaveBeenCalled();
  });
});
