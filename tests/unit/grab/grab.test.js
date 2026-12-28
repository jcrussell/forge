import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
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

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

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

  it("the end drops the grabbed window, not the one focus moved to (forge-l9xe)", () => {
    dragAOverB();
    ctx.display.get_focus_window.mockReturnValue(b.nodeValue);
    const drop = vi.spyOn(wm, "moveWindowToPointer");

    wm._handleGrabOpEnd(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);

    expect(drop).toHaveBeenCalledWith(a);
    expect(wm.grab.state).toBe(GRAB_STATES.IDLE);
  });

  it("a grab that begins on a window without focus holds that window (forge-1kwe)", () => {
    ctx.display.get_focus_window.mockReturnValue(b.nodeValue);
    setPointer(100, 100);

    wm._handleGrabOpBegin(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);

    expect(wm.grab.window).toBe(a.nodeValue);
    expect(wm.grab.holds(a)).toBe(true);
    expect(ctx.tree.dragged).toBe(a);
  });

  it("the end updates the group focus of the focused window, not the grabbed one", () => {
    dragAOverB();
    ctx.display.get_focus_window.mockReturnValue(b.nodeValue);
    const groupFocus = vi.spyOn(wm, "updateGroupFocus");

    wm._handleGrabOpEnd(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);

    expect(groupFocus).toHaveBeenCalledWith(b);
    expect(groupFocus).not.toHaveBeenCalledWith(a);
  });

  it("the end of a drag with no window focused renders what the drag froze (forge-kg0g)", () => {
    dragAOverB();
    ctx.display.get_focus_window.mockReturnValue(null);
    const render = vi.spyOn(wm, "renderTree");

    wm._handleGrabOpEnd(ctx.display, a.nodeValue, GrabOp.MOVING_UNCONSTRAINED);

    expect(wm.grab.state).toBe(GRAB_STATES.IDLE);
    expect(ctx.tree.dragged).toBeNull();
    expect(render).toHaveBeenCalledWith("grab-op-end");
  });

  it("a window Mutter unmanages mid-drag is let go of, not dropped at the grab end", () => {
    // Mutter ends a drag from its own unmanaged handler (on_grab_window_unmanaged),
    // after Forge's: the end must find nothing to drop for a closing window.
    const closing = createMockWindow({
      workspace: ctx.workspaces[0],
      rect: { x: 0, y: 0, width: 960, height: 1080 },
    });
    wm.trackWindow(ctx.display, closing);
    const node = wm.findNodeWindow(closing);
    node.mode = WINDOW_MODES.TILE;
    wm.renderTree("test");
    ctx.display.get_focus_window.mockReturnValue(closing);
    setPointer(100, 100);
    wm._handleGrabOpBegin(ctx.display, closing, GrabOp.MOVING_UNCONSTRAINED);
    vi.spyOn(wm, "findNodeWindowAtPointer").mockReturnValue(b);
    setPointer(1400, 540);
    closing.move_frame(true, 1200, 300);
    wm.grab.motion("test");
    expect(wm.grab.state).toBe(GRAB_STATES.MOVE_TILE);
    const drop = vi.spyOn(wm, "moveWindowToPointer");

    closing.emit("unmanaging", closing);
    closing.emit("unmanaged", closing);
    ctx.display.get_focus_window.mockReturnValue(b.nodeValue);
    wm._handleGrabOpEnd(ctx.display, closing, GrabOp.MOVING_UNCONSTRAINED);

    expect(drop).not.toHaveBeenCalled();
    expect(wm.grab.state).toBe(GRAB_STATES.IDLE);
    expect(ctx.tree.dragged).toBeNull();
  });

  // The events a grab sees, each as the window manager receives it. `a` is the
  // window the grab holds; `b` is another tile.
  const EVENTS = {
    begin: () => {
      ctx.display.get_focus_window.mockReturnValue(b.nodeValue);
      wm._handleGrabOpBegin(ctx.display, b.nodeValue, GrabOp.MOVING);
    },
    end: () => wm._handleGrabOpEnd(ctx.display, a.nodeValue, wm.grab.op),
    motion: () => {
      a.nodeValue.move_frame(true, 40, 40);
      wm.updateMetaPositionSize(a.nodeValue, "test");
    },
    keyResize: () => wm.resize(GrabOp.KEYBOARD_RESIZING_E, 10),
    keyTimeout: () => fireTimeouts(),
    maximized: () => {
      a.nodeValue.maximize();
      wm.updateMetaPositionSize(a.nodeValue, "test");
    },
    gone: () => wm.windowDestroy(a.nodeValue.get_compositor_private()),
    tilingOff: () => {
      ctx.settings.set_boolean("tiling-mode-enabled", false);
      wm._onSettingsChanged("tiling-mode-enabled");
    },
    minimized: () => {
      a.nodeValue.minimized = true;
      wm._onMinimizeChange("minimize", { hideBorders: true, metaWindow: a.nodeValue });
    },
    reload: () => wm.reloadTree("test"),
    disable: () => wm.disable(),
  };

  // How each state is entered, holding `a`.
  const ENTER = {
    IDLE: () => {},
    MOVE_TILE: () => wm._handleGrabOpBegin(ctx.display, a.nodeValue, GrabOp.MOVING),
    MOVE_FLOAT: () => {
      a.mode = WINDOW_MODES.FLOAT;
      wm._handleGrabOpBegin(ctx.display, a.nodeValue, GrabOp.MOVING);
    },
    RESIZE: () => wm._handleGrabOpBegin(ctx.display, a.nodeValue, GrabOp.RESIZING_E),
    KEY_RESIZE: () => wm.resize(GrabOp.KEYBOARD_RESIZING_E, 10),
  };

  // The state each event leads to, from each state. A maximize ends a resize
  // because Forge keeps or rejects it; a float's maximize is the user's, and a
  // dragged tile is no tile while dragged. Tiling off, a minimize and a reload end
  // a tile drag's part in the layout: it goes on as a plain move.
  const { IDLE, MOVE_TILE, MOVE_FLOAT, RESIZE, KEY_RESIZE } = GRAB_STATES;
  const TABLE = {
    IDLE: {
      begin: MOVE_TILE,
      end: IDLE,
      motion: IDLE,
      keyResize: KEY_RESIZE,
      keyTimeout: IDLE,
      maximized: IDLE,
      gone: IDLE,
      tilingOff: IDLE,
      minimized: IDLE,
      reload: IDLE,
      disable: IDLE,
    },
    MOVE_TILE: {
      begin: MOVE_TILE,
      end: IDLE,
      motion: MOVE_TILE,
      keyResize: KEY_RESIZE,
      keyTimeout: MOVE_TILE,
      maximized: MOVE_TILE,
      gone: IDLE,
      tilingOff: MOVE_FLOAT,
      minimized: MOVE_FLOAT,
      reload: MOVE_FLOAT,
      disable: IDLE,
    },
    MOVE_FLOAT: {
      begin: MOVE_TILE,
      end: IDLE,
      motion: MOVE_FLOAT,
      keyResize: KEY_RESIZE,
      keyTimeout: MOVE_FLOAT,
      maximized: MOVE_FLOAT,
      gone: IDLE,
      tilingOff: MOVE_FLOAT,
      minimized: MOVE_FLOAT,
      reload: MOVE_FLOAT,
      disable: IDLE,
    },
    RESIZE: {
      begin: MOVE_TILE,
      end: IDLE,
      motion: RESIZE,
      keyResize: KEY_RESIZE,
      keyTimeout: RESIZE,
      maximized: IDLE,
      gone: IDLE,
      tilingOff: RESIZE,
      minimized: RESIZE,
      reload: RESIZE,
      disable: IDLE,
    },
    KEY_RESIZE: {
      begin: MOVE_TILE,
      end: IDLE,
      motion: KEY_RESIZE,
      keyResize: KEY_RESIZE,
      keyTimeout: IDLE,
      maximized: IDLE,
      gone: IDLE,
      tilingOff: KEY_RESIZE,
      minimized: KEY_RESIZE,
      reload: KEY_RESIZE,
      disable: IDLE,
    },
  };

  let pending;
  function fireTimeouts() {
    for (const [id, run] of [...pending]) {
      pending.delete(id);
      run();
    }
  }

  describe("every state has a row for every event", () => {
    it("covers every state and event", () => {
      expect(Object.keys(TABLE).sort()).toEqual(Object.values(GRAB_STATES).sort());
      for (const row of Object.values(TABLE)) {
        expect(Object.keys(row).sort()).toEqual(Object.keys(EVENTS).sort());
      }
    });

    for (const [state, row] of Object.entries(TABLE)) {
      for (const [event, next] of Object.entries(row)) {
        it(`${state} --${event}--> ${next}`, () => {
          pending = new Map();
          let nextId = 1;
          vi.spyOn(GLib, "timeout_add").mockImplementation((_p, _ms, run) => {
            pending.set(nextId, run);
            return nextId++;
          });
          vi.spyOn(GLib.Source, "remove").mockImplementation((id) => pending.delete(id));
          ctx.display.get_tab_list.mockImplementation(() => [a.nodeValue, b.nodeValue]);
          ctx.display.get_focus_window.mockReturnValue(a.nodeValue);

          ENTER[state]();
          expect(wm.grab.state).toBe(state);
          EVENTS[event]();

          expect(wm.grab.state).toBe(next);
          // Only a tile drag freezes the render and holds a node out of the layout
          expect(wm.renderFrozen).toBe(next === MOVE_TILE);
          if (next !== MOVE_TILE && wm._tree) expect(wm._tree.dragged).toBeNull();
          if (next === IDLE) expect(wm.grab.node).toBeNull();
        });
      }
    }
  });
});
