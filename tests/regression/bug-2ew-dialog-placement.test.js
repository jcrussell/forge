import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import { GrabOp, Rectangle, WindowType } from "../mocks/gnome/Meta.js";
import * as Utils from "../../lib/extension/utils.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { windowState } from "../../lib/extension/utils.js";

/**
 * Bug forge-2ew: a transient dialog opened from a tiled window can inherit
 * Mutter placement that lands it BEHIND the tiled neighbor to its parent's
 * right, instead of clearly over its parent. Z-order is already handled
 * (dialog-z-order.test.js); this covers PLACEMENT.
 *
 * Fix: in the render's dialog pass (_placeDialogs), when a transient dialog
 * overlaps a tiled window other than its parent, recenter it over its parent
 * (clamped to the work area).
 */
describe("Bug forge-2ew: dialog not occluded by tiled neighbor", () => {
  let ctx;
  let parent;
  let neighbor;
  let nodeParent;
  let nodeNeighbor;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    // Two tiled windows splitting a 1920-wide work area: parent left, neighbor right.
    parent = createMockWindow({
      id: 3001,
      title: "Editor",
      rect: { x: 0, y: 0, width: 960, height: 1080 },
    });
    neighbor = createMockWindow({
      id: 3002,
      title: "Browser",
      rect: { x: 960, y: 0, width: 960, height: 1080 },
    });
    const { monitor } = getWorkspaceAndMonitor(ctx);
    nodeParent = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, parent);
    nodeNeighbor = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, neighbor);
    nodeParent.mode = WINDOW_MODES.TILE;
    nodeNeighbor.mode = WINDOW_MODES.TILE;
  });

  afterEach(() => {
    ctx.cleanup();
  });

  // What a render does with the windows' modes and the dialogs
  function place() {
    ctx.windowManager.processFloats();
    ctx.windowManager._placeDialogs();
  }

  it("recenters a dialog that lands over the tiled neighbor", () => {
    // Dialog from `parent` but Mutter placed it overlapping the right neighbor.
    const dialog = createMockWindow({
      id: 3003,
      title: "Open File",
      window_type: WindowType.DIALOG,
      transient_for: parent,
      rect: { x: 1000, y: 400, width: 400, height: 300 },
    });
    ctx.tree.createNode(
      ctx.tree.getNodeByType(NODE_TYPES.MONITOR)[0].nodeValue,
      NODE_TYPES.WINDOW,
      dialog
    );

    // Pre-condition: it overlaps the neighbor.
    expect(Utils.rectsOverlap(dialog.get_frame_rect(), neighbor.get_frame_rect())).toBe(true);

    place();

    const dRect = dialog.get_frame_rect();
    // It is centered over the parent and no longer occluded by the neighbor.
    expect(Utils.rectsOverlap(dRect, neighbor.get_frame_rect())).toBe(false);
    expect(dRect.x).toBe(280); // 0 + (960 - 400)/2
    expect(dRect.y).toBe(390); // 0 + (1080 - 300)/2
  });

  it("leaves a dialog that is already over its parent untouched", () => {
    const dialog = createMockWindow({
      id: 3004,
      title: "Find",
      window_type: WindowType.DIALOG,
      transient_for: parent,
      rect: { x: 300, y: 300, width: 200, height: 150 },
    });
    ctx.tree.createNode(
      ctx.tree.getNodeByType(NODE_TYPES.MONITOR)[0].nodeValue,
      NODE_TYPES.WINDOW,
      dialog
    );

    place();

    const dRect = dialog.get_frame_rect();
    expect(dRect.x).toBe(300);
    expect(dRect.y).toBe(300);
  });

  // forge-spjt: _placeDialogs runs on every render, so without a guard a dialog
  // the user drags over the neighbour is snapped back over its parent.
  it("leaves a dialog where the user dragged it", () => {
    const dialog = createMockWindow({
      id: 3006,
      title: "Open File",
      window_type: WindowType.DIALOG,
      transient_for: parent,
      rect: { x: 1000, y: 400, width: 400, height: 300 },
    });
    ctx.tree.createNode(
      ctx.tree.getNodeByType(NODE_TYPES.MONITOR)[0].nodeValue,
      NODE_TYPES.WINDOW,
      dialog
    );
    place();
    expect(dialog.get_frame_rect().x).toBe(280);

    ctx.display.get_focus_window.mockReturnValue(dialog);
    ctx.windowManager._handleGrabOpBegin(ctx.display, dialog, GrabOp.KEYBOARD_MOVING);
    dialog.move_frame(true, 1100, 200);
    ctx.windowManager._handleGrabOpEnd(ctx.display, dialog, GrabOp.KEYBOARD_MOVING);
    // The grab-op-end and later renders.
    place();
    place();

    const dRect = dialog.get_frame_rect();
    expect(dRect.x).toBe(1100);
    expect(dRect.y).toBe(200);
  });

  // forge-sl7b: Escape puts the dialog back, so the user has not placed it.
  it("a cancelled drag leaves the dialog to Forge, and Forge leaves it alone meanwhile", () => {
    const dialog = dialogOf(parent, 3010, { x: 280, y: 390, width: 400, height: 300 });
    place();

    ctx.windowManager._handleGrabOpBegin(ctx.display, dialog, GrabOp.MOVING);
    dialog.move_frame(true, 1100, 200);
    place();
    expect(dialog.get_frame_rect().x).toBe(1100);
    dialog.move_frame(true, 280, 390);
    ctx.windowManager._handleGrabOpEnd(ctx.display, dialog, GrabOp.MOVING);

    // The tiles trade places: the dialog follows its parent
    parent.move_frame(true, 960, 0);
    neighbor.move_frame(true, 0, 0);
    place();
    expect(dialog.get_frame_rect().x).toBe(1240);
  });

  it("a dialog resized by key is placed, another key resize right after or not", () => {
    const dialog = dialogOf(parent, 3011, { x: 280, y: 390, width: 400, height: 300 });
    const { grab, tree } = ctx.windowManager;
    grab.keyResize(dialog, GrabOp.KEYBOARD_RESIZING_E, 20);
    grab.keyResize(neighbor, GrabOp.KEYBOARD_RESIZING_E, 20);

    expect(tree.findNode(dialog).userPlaced).toBe(true);
  });

  // forge-wnjh: Mutter cascades a normal-typed transient on X11 (a GTK4 window
  // with a transient parent) to the work area's corner. That overlaps only the
  // leftmost tile, its own parent, so it was never centred.
  function dialogOf(owner, id, rect) {
    const dialog = createMockWindow({ id, title: `${id}`, transient_for: owner, rect });
    ctx.tree.createNode(
      ctx.tree.getNodeByType(NODE_TYPES.MONITOR)[0].nodeValue,
      NODE_TYPES.WINDOW,
      dialog
    );
    return dialog;
  }

  it("centres a new dialog over its parent when Mutter did not", () => {
    // Where Mutter cascades it on X11: it overlaps only its own parent.
    const dialog = dialogOf(parent, 3007, { x: 0, y: 32, width: 400, height: 300 });
    windowState(dialog).newDialog = true;

    place();

    expect(dialog.get_frame_rect().x).toBe(280);
    expect(dialog.get_frame_rect().y).toBe(390);

    // Once placed, the app or user may move it over its parent.
    dialog.move_frame(true, 10, 10);
    place();
    expect(dialog.get_frame_rect().x).toBe(10);
  });

  it("leaves a new dialog Mutter centred over its parent where Mutter put it", () => {
    // Mutter's placement: centred across, a third of the way down.
    const dialog = dialogOf(parent, 3008, { x: 280, y: 260, width: 400, height: 300 });
    windowState(dialog).newDialog = true;

    place();

    expect(dialog.get_frame_rect().y).toBe(260);
  });

  it("does not move a dialog tracked again on a tree reload", () => {
    // Not created while Forge ran: the user may have put it here.
    const dialog = dialogOf(parent, 3009, { x: 10, y: 10, width: 400, height: 300 });
    dialog.firstRender = true;

    place();

    expect(dialog.get_frame_rect().x).toBe(10);
  });

  // forge-itla: only that placement cleared the mark, so a window Forge let go
  // of (disable(), a type change) before it was placed kept it, and was centred
  // as new when tracked again with a parent.
  it("does not place a dialog as new once Forge has let go of it", () => {
    // Created while Forge ran, with no parent yet: nothing to centre it over.
    const dialog = createMockWindow({
      id: 3012,
      window_type: WindowType.DIALOG,
      workspace: ctx.workspaces[0],
      rect: { x: 10, y: 10, width: 400, height: 300 },
    });
    ctx.windowManager._bindSignals();
    ctx.display.emit("window-created", ctx.display, dialog);
    dialog.get_compositor_private().emit("first-frame");
    place();
    ctx.windowManager._releaseWindow(dialog);

    // Given a parent, then tracked again (a re-enable)
    vi.spyOn(dialog, "get_transient_for").mockReturnValue(parent);
    place();

    expect(dialog.get_frame_rect().x).toBe(10);
  });

  // forge-phg2: a window is new to the placement only at its first dialog
  // pass. Only a placed float with a parent cleared the mark, so a window that
  // first tiled, or first had no parent, was centred as new later.
  /** A window created while Forge runs, tracked once it has drawn */
  function created(id, props) {
    const metaWindow = createMockWindow({
      id,
      workspace: ctx.workspaces[0],
      rect: { x: 0, y: 32, width: 400, height: 300 },
      ...props,
    });
    ctx.windowManager._bindSignals();
    ctx.display.emit("window-created", ctx.display, metaWindow);
    metaWindow.get_compositor_private().emit("first-frame");
    return metaWindow;
  }

  it("does not centre a transient that tiled at first when it floats later", () => {
    const exempt = vi.spyOn(ctx.windowManager, "isFloatingExempt").mockReturnValue(false);
    const dialog = created(3013, { transient_for: parent });
    place();
    expect(ctx.windowManager.findNodeWindow(dialog).isTile()).toBe(true);

    // Floated over its parent alone, where the overlap rule leaves it
    exempt.mockRestore();
    dialog.move_resize_frame(true, 0, 32, 400, 300);
    place();

    expect(ctx.windowManager.findNodeWindow(dialog).isFloat()).toBe(true);
    expect(dialog.get_frame_rect().x).toBe(0);
  });

  it("does not centre a float that gains a parent after its first placement", () => {
    const dialog = created(3014, { window_type: WindowType.DIALOG });
    place();

    vi.spyOn(dialog, "get_transient_for").mockReturnValue(parent);
    place();

    expect(dialog.get_frame_rect().x).toBe(0);
  });

  it("waits for the first frame, where Mutter has placed the dialog", () => {
    const dialog = dialogOf(parent, 3010, { x: 0, y: 32, width: 400, height: 300 });
    windowState(dialog).newDialog = true;
    windowState(dialog).awaitingFirstFrame = true;
    place();
    expect(dialog.get_frame_rect().x).toBe(0);

    windowState(dialog).awaitingFirstFrame = false;
    place();
    expect(dialog.get_frame_rect().x).toBe(280);
  });

  it("keeps the dialog in its parent's work area", () => {
    // The parent's monitor has a 100 px top bar; the dialog's does not.
    parent.get_work_area_current_monitor = () =>
      new Rectangle({ x: 0, y: 100, width: 1920, height: 980 });
    parent.move_resize_frame(false, 0, 100, 960, 200);
    const dialog = dialogOf(parent, 3011, { x: 1000, y: 0, width: 400, height: 300 });
    windowState(dialog).newDialog = true;

    place();

    // Centred over the parent would start at y 50, above its work area.
    expect(dialog.get_frame_rect().y).toBe(100);
  });

  it("does not move a non-transient float even if it overlaps a tiled window", () => {
    // A free-floating window (no transient parent) the user positioned themselves.
    const floatWin = createMockWindow({
      id: 3005,
      title: "Picture-in-Picture",
      rect: { x: 1000, y: 400, width: 400, height: 300 },
    });
    const nodeFloat = ctx.tree.createNode(
      ctx.tree.getNodeByType(NODE_TYPES.MONITOR)[0].nodeValue,
      NODE_TYPES.WINDOW,
      floatWin
    );
    nodeFloat.mode = WINDOW_MODES.FLOAT;
    // Float it via an explicit override so processFloats keeps it floating.
    ctx.configMgr.windowProps.overrides = [{ wmId: 3005, wmClass: "TestApp", mode: "float" }];

    place();

    const fRect = floatWin.get_frame_rect();
    expect(fRect.x).toBe(1000);
    expect(fRect.y).toBe(400);
  });
});
