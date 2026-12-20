import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { MotionDirection, Rectangle } from "../mocks/gnome/Meta.js";
import { Bin } from "../mocks/gnome/St.js";

/**
 * forge-8d3p: swapPairs moved both windows with move(), which unmaximizes, so a
 * swap or move of the focused maximized tile dropped the maximize that
 * _keepsMaximizedTile keeps everywhere else (the render skips it).
 */
describe("forge-8d3p: swapPairs keeps a kept maximize", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true, "window-maximize-on-single": false },
    });
  });

  afterEach(() => ctx.cleanup());

  function tile(monitor, id, x) {
    const metaWindow = createMockWindow({
      id,
      rect: new Rectangle({ x, y: 0, width: 640, height: 1080 }),
      workspace: ctx.workspaces[0],
    });
    const node = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, metaWindow);
    node.mode = WINDOW_MODES.TILE;
    node.renderRect = { x, y: 0, width: 640, height: 1080 };
    return { metaWindow, node };
  }

  it("leaves the focused maximized window maximized across a swap", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    monitor.rect = { x: 0, y: 0, width: 1920, height: 1080 };
    const a = tile(monitor, 8101, 0);
    const b = tile(monitor, 8102, 640);

    b.metaWindow.maximize();
    b.metaWindow.move_resize_frame(false, 0, 0, 1920, 1080);
    global.display.get_focus_window.mockReturnValue(b.metaWindow);
    expect(ctx.windowManager._keepsMaximizedTile(b.node)).toBe(true);

    ctx.tree.swapPairs(b.node, a.node);

    expect(b.metaWindow.is_maximized()).toBe(true);
    expect(monitor.childNodes.indexOf(b.node)).toBe(0);
    // The partner takes the maximized window's slot, not its whole-monitor frame.
    const rect = a.metaWindow.get_frame_rect();
    expect(rect.width).not.toBe(1920);
    expect({ x: rect.x, width: rect.width }).toEqual({ x: 640, width: 640 });
  });

  it("moves a kept window swapped onto another monitor (swap with last active)", () => {
    const { workspace, monitor } = getWorkspaceAndMonitor(ctx);
    monitor.rect = { x: 0, y: 0, width: 1920, height: 1080 };
    const other = ctx.tree.createNode(workspace.nodeValue, NODE_TYPES.MONITOR, new Bin());
    other.monitorIndex = 1;
    other.rect = { x: 1920, y: 0, width: 1920, height: 1080 };
    const focused = tile(monitor, 8201, 0);
    const lastActive = tile(other, 8202, 1920);

    // Each is the lone tile on its monitor, so the swap leaves lastActive alone on
    // the focused window's monitor, where it would count as kept.
    lastActive.metaWindow.maximize();
    lastActive.metaWindow.move_resize_frame(false, 1920, 0, 1920, 1080);
    global.display.get_focus_window.mockReturnValue(focused.metaWindow);

    ctx.tree.swapPairs(lastActive.node, focused.node);

    expect(monitor.childNodes).toContain(lastActive.node);
    expect(lastActive.metaWindow.is_maximized()).toBe(false);
    expect(lastActive.metaWindow.get_frame_rect().x).toBe(0);
  });

  it("keeps it across a directional move past a sibling", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    monitor.rect = { x: 0, y: 0, width: 1920, height: 1080 };
    const a = tile(monitor, 8301, 0);
    const b = tile(monitor, 8302, 640);

    b.metaWindow.maximize();
    global.display.get_focus_window.mockReturnValue(b.metaWindow);

    ctx.tree.move(b.node, MotionDirection.LEFT);

    expect(monitor.childNodes.indexOf(b.node)).toBeLessThan(monitor.childNodes.indexOf(a.node));
    expect(b.metaWindow.is_maximized()).toBe(true);
  });
});
