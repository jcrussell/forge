import { describe, it, expect, beforeEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../../mocks/helpers/index.js";
import { Rectangle } from "../../mocks/gnome/Meta.js";
import { Bin } from "../../mocks/gnome/St.js";
import { WINDOW_MODES } from "../../../lib/extension/window.js";

/**
 * forge-4yl: the minimize and unminimize signal handlers share _onMinimizeChange
 * (reason, opts). These tests pin what it does:
 *  - minimize gives up the window's share (dropShare), hides borders and renders
 *  - unminimize renders, borders left alone; the render's processFloats gives
 *    the window a share back (forge-dm2a)
 *  - a float neither gives up nor takes a share
 */
describe("WindowManager - minimize/unminimize (_onMinimizeChange)", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
  });

  const wm = () => ctx.windowManager;

  // monitor (grandparent) -> CON parent (HSPLIT) -> windows
  function buildParentWithWindows(count) {
    const { monitor: grandparent } = getWorkspaceAndMonitor(ctx);
    const parent = ctx.tree.createNode(grandparent.nodeValue, NODE_TYPES.CON, new Bin());
    parent.layout = LAYOUT_TYPES.HSPLIT;
    const windows = [];
    for (let i = 0; i < count; i++) {
      const meta = createMockWindow({
        rect: new Rectangle({ x: 0, y: 0, width: 960, height: 1080 }),
        workspace: ctx.workspaces[0],
      });
      const node = ctx.tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, meta);
      windows.push(node);
    }
    return { grandparent, parent, windows };
  }

  function focusOn(metaWindow) {
    global.display.get_focus_window.mockReturnValue(metaWindow);
  }

  it("minimize gives up the window's share, hides borders, and renders with 'minimize'", () => {
    const { windows } = buildParentWithWindows(2);
    windows[0].percent = 0.7;
    windows[1].percent = 0.3;
    // Minimize the focused window; a tiled sibling remains under the parent.
    windows[0].nodeValue.minimized = true;
    focusOn(windows[0].nodeValue);

    const dropSpy = vi.spyOn(ctx.tree, "dropShare");
    const hideSpy = vi.spyOn(wm(), "hideWindowBorders");
    const renderSpy = vi.spyOn(wm(), "renderTree").mockImplementation(() => {});

    wm()._onMinimizeChange("minimize", { hideBorders: true });

    expect(hideSpy).toHaveBeenCalled();
    expect(dropSpy).toHaveBeenCalledWith(windows[0]);
    expect(windows[0].percent).toBe(0);
    expect(windows[1].percent).toBeCloseTo(1);
    expect(renderSpy).toHaveBeenCalledWith("minimize", true);
  });

  it("minimize of a container's last tile gives the container's share up too", () => {
    const { grandparent, parent, windows } = buildParentWithWindows(1);
    // An outer container holds the parent (0.6) beside a window (0.4)
    const outer = ctx.tree.createNode(grandparent.nodeValue, NODE_TYPES.CON, new Bin());
    outer.layout = LAYOUT_TYPES.HSPLIT;
    parent.parentNode.removeChild(parent);
    outer.appendChild(parent);
    const sibling = ctx.tree.createNode(outer.nodeValue, NODE_TYPES.WINDOW, createMockWindow());
    parent.percent = 0.6;
    sibling.percent = 0.4;
    // The only window is now minimized -> getTiledChildren(parent) is empty.
    windows[0].nodeValue.minimized = true;
    vi.spyOn(wm(), "renderTree").mockImplementation(() => {});

    wm()._onMinimizeChange("minimize", { metaWindow: windows[0].nodeValue });

    expect(sibling.percent).toBeCloseTo(1);
  });

  it("unminimize renders without hiding borders, and the render gives the share back", () => {
    const { windows } = buildParentWithWindows(2);
    windows[0].percent = 0.7;
    windows[1].percent = 0.3;
    focusOn(windows[0].nodeValue);
    const renderSpy = vi.spyOn(wm(), "renderTree").mockImplementation(() => {});
    windows[0].nodeValue.minimized = true;
    wm()._onMinimizeChange("minimize", { hideBorders: true });

    const hideSpy = vi.spyOn(wm(), "hideWindowBorders");
    windows[0].nodeValue.minimized = false;
    wm()._onMinimizeChange("unminimize");

    expect(hideSpy).not.toHaveBeenCalled();
    expect(renderSpy).toHaveBeenCalledWith("unminimize", true);
    expect(windows[0].sharePending).toBe(true);
    wm().processFloats();
    expect(windows[0].sharePending).toBe(false);
    expect(windows[0].percent).toBeCloseTo(0.5);
  });

  it("a float neither gives up nor takes a share", () => {
    const { windows } = buildParentWithWindows(2);
    windows[0].mode = WINDOW_MODES.FLOAT;
    const dropSpy = vi.spyOn(ctx.tree, "dropShare");
    const takeSpy = vi.spyOn(ctx.tree, "takeShare");
    vi.spyOn(wm(), "renderTree").mockImplementation(() => {});

    wm()._onMinimizeChange("minimize", { metaWindow: windows[0].nodeValue });
    wm()._onMinimizeChange("unminimize", { metaWindow: windows[0].nodeValue });

    expect(dropSpy).not.toHaveBeenCalled();
    expect(takeSpy).not.toHaveBeenCalled();
  });

  it("is a no-op (only renders) when there is no focused node", () => {
    focusOn(null);
    const dropSpy = vi.spyOn(ctx.tree, "dropShare");
    const renderSpy = vi.spyOn(wm(), "renderTree").mockImplementation(() => {});

    wm()._onMinimizeChange("minimize", { hideBorders: true });

    expect(dropSpy).not.toHaveBeenCalled();
    expect(renderSpy).toHaveBeenCalledWith("minimize", true);
  });
});
