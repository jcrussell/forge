import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
  setPointer,
  holdFreeze,
} from "../../mocks/helpers/index.js";
import { NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import { Rectangle, WindowType } from "../../mocks/gnome/Meta.js";
import { mockSeat } from "../../mocks/gnome/Clutter.js";

/**
 * Dedicated unit suite for lib/extension/focus.js (FocusManager).
 *
 * FocusManager's methods are reached through WindowManager (which delegates to
 * the shared instance) using the same createWindowManagerFixture() helper that
 * WindowManager-focus.test.js uses. This suite targets the guard branches of
 * _focusWindowUnderPointer() that the existing happy-path-only test leaves
 * uncovered, plus the render-freeze no-op paths of the stacked/tabbed updaters.
 *
 * See forge-q7pa.
 */
describe("FocusManager", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    mockSeat.warp_pointer.mockClear();
    ctx.overview.visible = false;
    setPointer(480, 540);
  });

  const wm = () => ctx.windowManager;
  const workspace0 = () => ctx.workspaces[0];

  afterEach(() => {
    if (wm().timers.has("pointer-focus")) {
      vi.clearAllTimers();
    }
    ctx.cleanup();
  });

  /**
   * Place a focusable Meta window under the pointer so that, absent any guard,
   * _focusWindowUnderPointer() would call focus()+raise() on it. Returns spies
   * so guard tests can assert focus is NOT stolen.
   */
  const placeWindowUnderPointer = () => {
    const metaWindow = createMockWindow({
      rect: new Rectangle({ x: 0, y: 0, width: 960, height: 1080 }),
      workspace: workspace0(),
    });
    global.get_window_actors.mockReturnValue([{ meta_window: metaWindow }]);
    global.get_pointer.mockReturnValue([480, 540]);
    return {
      metaWindow,
      focusSpy: vi.spyOn(metaWindow, "focus"),
      raiseSpy: vi.spyOn(metaWindow, "raise"),
    };
  };

  describe("_focusWindowUnderPointer() - happy path", () => {
    it("focuses and raises the window under the pointer, returns true", () => {
      const { focusSpy, raiseSpy } = placeWindowUnderPointer();
      wm().shouldFocusOnHover = true;

      const result = wm()._focusWindowUnderPointer();

      expect(focusSpy).toHaveBeenCalledWith(12345);
      expect(raiseSpy).toHaveBeenCalled();
      expect(result).toBe(true);
    });
  });

  // forge-0wvx: the poll acts only when the window under the pointer changes,
  // so keyboard focus moved away from a window under a still pointer stays put.
  describe("_focusWindowUnderPointer() - acts only when the hovered window changes", () => {
    let left;
    let right;
    let other;

    beforeEach(() => {
      left = createMockWindow({
        rect: new Rectangle({ x: 0, y: 0, width: 960, height: 1080 }),
        workspace: workspace0(),
      });
      right = createMockWindow({
        rect: new Rectangle({ x: 960, y: 0, width: 960, height: 1080 }),
        workspace: workspace0(),
      });
      other = createMockWindow({ workspace: workspace0() });
      global.get_window_actors.mockReturnValue([{ meta_window: left }, { meta_window: right }]);
      global.get_pointer.mockReturnValue([480, 540]);
      ctx.display.focus_window = left;
      wm().shouldFocusOnHover = true;
    });

    it("keeps keyboard focus that moved away from the window under the pointer", () => {
      const focusSpy = vi.spyOn(left, "focus");
      wm()._focusWindowUnderPointer();

      ctx.display.focus_window = other; // e.g. Alt+Tab, pointer not moved
      wm()._focusWindowUnderPointer();
      wm()._focusWindowUnderPointer();

      expect(focusSpy).not.toHaveBeenCalled();
    });

    it("focuses the next window the pointer reaches", () => {
      wm()._focusWindowUnderPointer();
      ctx.display.focus_window = other;

      const focusSpy = vi.spyOn(right, "focus");
      global.get_pointer.mockReturnValue([1440, 540]);
      wm()._focusWindowUnderPointer();

      expect(focusSpy).toHaveBeenCalledWith(12345);
    });

    // forge-lcdu: a button held in a menu that lies over the next tile
    it.each([1, 2, 3, 4, 5])("leaves the focus while button %i is held", (button) => {
      const LOCK_AND_NUM_LOCK = 2 | 16;
      const poll = (x, buttons = 0) => {
        global.get_pointer.mockReturnValue([x, 540, LOCK_AND_NUM_LOCK | buttons]);
        wm()._focusWindowUnderPointer();
      };
      poll(480);
      const focusSpy = vi.spyOn(right, "focus");

      poll(1440, 1 << (7 + button));
      poll(1440); // released
      expect(focusSpy).not.toHaveBeenCalled();

      poll(480);
      poll(1440);
      expect(focusSpy).toHaveBeenCalledWith(12345);
    });

    it("keeps a new window's focus when the layout shifts under a still pointer", () => {
      wm()._focusWindowUnderPointer(); // pointer over left
      ctx.display.focus_window = other; // a new window opens and takes focus

      // The new tile shrinks left, so the still pointer is now over right.
      left.get_frame_rect = vi.fn(() => new Rectangle({ x: 0, y: 0, width: 400, height: 1080 }));
      right.get_frame_rect = vi.fn(() => new Rectangle({ x: 400, y: 0, width: 760, height: 1080 }));
      const focusSpy = vi.spyOn(right, "focus");
      wm()._focusWindowUnderPointer();
      global.get_pointer.mockReturnValue([481, 540]); // a small nudge within right
      wm()._focusWindowUnderPointer();

      expect(focusSpy).not.toHaveBeenCalled();
    });

    it("forgets the hovered window when the loop restarts", () => {
      wm()._focusWindowUnderPointer();
      ctx.display.focus_window = other;

      const focusSpy = vi.spyOn(left, "focus");
      wm().pointerLoopInit();
      wm()._focusWindowUnderPointer();

      expect(focusSpy).toHaveBeenCalledWith(12345);
    });
  });

  describe("_focusWindowUnderPointer() - disabling guards (return false)", () => {
    it("returns false when shouldFocusOnHover is false", () => {
      const { focusSpy, raiseSpy } = placeWindowUnderPointer();
      wm().shouldFocusOnHover = false;
      wm().disabled = false;

      const result = wm()._focusWindowUnderPointer();

      expect(result).toBe(false);
      expect(focusSpy).not.toHaveBeenCalled();
      expect(raiseSpy).not.toHaveBeenCalled();
    });

    it("returns false when disabled is true", () => {
      const { focusSpy, raiseSpy } = placeWindowUnderPointer();
      wm().shouldFocusOnHover = true;
      wm().disabled = true;

      const result = wm()._focusWindowUnderPointer();

      expect(result).toBe(false);
      expect(focusSpy).not.toHaveBeenCalled();
      expect(raiseSpy).not.toHaveBeenCalled();
    });
  });

  describe("_focusWindowUnderPointer() - continuing guards (return true, no focus)", () => {
    it("does not focus when tiling-only is set and tiling is disabled (#458)", () => {
      const { focusSpy, raiseSpy } = placeWindowUnderPointer();
      wm().shouldFocusOnHover = true;
      ctx.settings.get_boolean.mockImplementation((key) => {
        if (key === "focus-on-hover-tiling-only") return true;
        if (key === "tiling-mode-enabled") return false;
        return false;
      });

      const result = wm()._focusWindowUnderPointer();

      expect(result).toBe(true);
      expect(focusSpy).not.toHaveBeenCalled();
      expect(raiseSpy).not.toHaveBeenCalled();
    });

    it("does not focus when the overview is visible", () => {
      const { focusSpy, raiseSpy } = placeWindowUnderPointer();
      wm().shouldFocusOnHover = true;
      ctx.overview.visible = true;

      const result = wm()._focusWindowUnderPointer();

      expect(result).toBe(true);
      expect(focusSpy).not.toHaveBeenCalled();
      expect(raiseSpy).not.toHaveBeenCalled();
    });

    it("does not focus during a workspace transition (#374)", () => {
      const { focusSpy, raiseSpy } = placeWindowUnderPointer();
      wm().shouldFocusOnHover = true;
      wm()._workspaceChanging = true;

      const result = wm()._focusWindowUnderPointer();

      expect(result).toBe(true);
      expect(focusSpy).not.toHaveBeenCalled();
      expect(raiseSpy).not.toHaveBeenCalled();
    });

    it("does not steal focus from a MODAL_DIALOG (#483)", () => {
      const { focusSpy, raiseSpy } = placeWindowUnderPointer();
      wm().shouldFocusOnHover = true;
      ctx.display.focus_window = createMockWindow({ window_type: WindowType.MODAL_DIALOG });

      const result = wm()._focusWindowUnderPointer();

      expect(result).toBe(true);
      expect(focusSpy).not.toHaveBeenCalled();
      expect(raiseSpy).not.toHaveBeenCalled();
    });

    it("does not steal focus from a DIALOG (#483)", () => {
      const { focusSpy, raiseSpy } = placeWindowUnderPointer();
      wm().shouldFocusOnHover = true;
      ctx.display.focus_window = createMockWindow({ window_type: WindowType.DIALOG });

      const result = wm()._focusWindowUnderPointer();

      expect(result).toBe(true);
      expect(focusSpy).not.toHaveBeenCalled();
      expect(raiseSpy).not.toHaveBeenCalled();
    });

    it("still focuses when the focused window is a NORMAL window (#483 regression)", () => {
      const { focusSpy, raiseSpy } = placeWindowUnderPointer();
      wm().shouldFocusOnHover = true;
      ctx.display.focus_window = createMockWindow({ window_type: WindowType.NORMAL });

      const result = wm()._focusWindowUnderPointer();

      expect(result).toBe(true);
      expect(focusSpy).toHaveBeenCalled();
      expect(raiseSpy).toHaveBeenCalled();
    });
  });

  describe("updateGroupFocus() - render-freeze no-op", () => {
    const stackedNode = (layout) => {
      const { monitor } = getWorkspaceAndMonitor(ctx);
      const container = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.CON, null);
      container.layout = layout;
      container.rect = { x: 0, y: 0, width: 960, height: 1080 };
      const { nodeWindow } = createWindowNode(ctx.tree, container, {
        windowOverrides: {
          rect: new Rectangle({ x: 0, y: 0, width: 960, height: 1080 }),
          workspace: workspace0(),
        },
      });
      return nodeWindow;
    };

    it("is a no-op in a STACKED group when a tile drag freezes the render", () => {
      const nodeWindow = stackedNode(LAYOUT_TYPES.STACKED);
      const raiseSpy = vi.spyOn(nodeWindow.nodeValue, "raise");
      const queueSpy = vi.spyOn(wm().timers, "timeout");
      holdFreeze(wm());

      wm().updateGroupFocus(nodeWindow);

      expect(raiseSpy).not.toHaveBeenCalled();
      expect(queueSpy).not.toHaveBeenCalled();
    });

    it("is a no-op in a TABBED group when a tile drag freezes the render", () => {
      const nodeWindow = stackedNode(LAYOUT_TYPES.TABBED);
      const raiseSpy = vi.spyOn(nodeWindow.nodeValue, "raise");
      holdFreeze(wm());

      wm().updateGroupFocus(nodeWindow);

      expect(raiseSpy).not.toHaveBeenCalled();
    });
  });
});
