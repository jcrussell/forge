import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { GRAB_STATES } from "../../../lib/extension/grab.js";
import { NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  setPointer,
} from "../../mocks/helpers/index.js";
import { GrabOp } from "../../mocks/gnome/Meta.js";

/** The window manager's grab (grab.js), driven through its events. */
describe("Grab", () => {
  let ctx;
  let wm;
  let a;
  let b;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "preview-hint-enabled": true } });
    wm = ctx.windowManager;
    ctx.extension.keybindings = { allowDragDropTile: () => true };
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    [a, b] = [0, 960].map((x) => {
      const metaWindow = createMockWindow({
        workspace: ctx.workspaces[0],
        rect: { x, y: 0, width: 960, height: 1080 },
      });
      const node = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, metaWindow);
      node.mode = WINDOW_MODES.TILE;
      return node;
    });
    wm.renderTree("test");
  });

  afterEach(() => ctx.cleanup());

  /** A tile drag of `a` whose pointer is over `b`, with the preview up */
  function dragAOverB() {
    ctx.display.get_focus_window.mockReturnValue(a.nodeValue);
    setPointer(100, 100);
    wm._handleGrabOpBegin(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);
    vi.spyOn(wm, "findNodeWindowAtPointer").mockReturnValue(b);
    setPointer(1400, 540);
    a.nodeValue.move_frame(true, 1200, 300);
    wm.grab.motion("test");
    expect(wm.grab.state).toBe(GRAB_STATES.MOVE_TILE);
    expect(wm.grab.preview).toBeTruthy();
  }

  it("tiling turned off mid-drag takes the drop preview down and drags on as a plain move", () => {
    dragAOverB();
    const preview = wm.grab.preview;

    ctx.settings.set_boolean("tiling-mode-enabled", false);
    wm._onSettingsChanged("tiling-mode-enabled");

    expect(wm.grab.state).toBe(GRAB_STATES.MOVE_FLOAT);
    expect(wm.grab.preview).toBeNull();
    expect(global.window_group.contains(preview)).toBe(false);
    expect(ctx.tree.dragged).toBeNull();

    const drop = vi.spyOn(wm, "moveWindowToPointer");
    wm._handleGrabOpEnd(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);
    expect(drop).not.toHaveBeenCalled();
    expect(wm.grab.state).toBe(GRAB_STATES.IDLE);
  });
});
