import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Meta from "gi://Meta";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { MotionDirection } from "../mocks/gnome/Meta.js";
import { windowState } from "../../lib/extension/utils.js";
import { PIN } from "../../lib/extension/pin.js";

/**
 * forge-jnfk, forge-ph7f: keyboard focus on Wayland used to pin the focused
 * window always-on-top for a moment. A pin that outlived its timer read as the
 * user's "Always on Top", so the window left the grid and overlapped the
 * others. Focus raises the window and leaves its always-on-top state alone;
 * tests/e2e/tests/test_focus_stacking.py checks where it ends in the stack.
 */
describe("forge-jnfk: focus on Wayland leaves always-on-top alone", () => {
  let ctx;
  let nodeA, nodeB;
  let winA, winB;

  beforeEach(() => {
    Meta.__setWayland(true);
    ctx = createWindowManagerFixture();

    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    winA = createMockWindow({ wm_class: "AppA" });
    winB = createMockWindow({ wm_class: "AppB" });
    nodeA = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, winA);
    nodeB = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, winB);
    nodeA.mode = WINDOW_MODES.TILE;
    nodeB.mode = WINDOW_MODES.TILE;
  });

  afterEach(() => {
    Meta.__setWayland(false);
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  it("raises the focused window without making it always-on-top", () => {
    const raise = vi.spyOn(winB, "raise");
    const makeAbove = vi.spyOn(winB, "make_above");

    expect(ctx.tree.focus(nodeA, MotionDirection.RIGHT)).toBe(nodeB);

    expect(raise).toHaveBeenCalled();
    expect(makeAbove).not.toHaveBeenCalled();
    expect(windowState(winB).pin).toBe(PIN.NONE);
    expect(ctx.windowManager.isFloatingExempt(winB)).toBe(false);
  });

  it("does not unpin a window the user already had above", () => {
    winB.make_above();

    ctx.tree.focus(nodeA, MotionDirection.RIGHT);

    expect(winB.is_above()).toBe(true);
  });

  // forge-dq9b: focus pinned a float demoted under a fullscreen window
  // (forge-zo4), which stayed above the fullscreen window.
  it("does not pin a float demoted under a fullscreen window", () => {
    ctx.settings.set_boolean("float-always-on-top-enabled", true);
    nodeB.mode = WINDOW_MODES.FLOAT;
    winB.make_above();
    windowState(winB).pin = PIN.FORGE;
    winA.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    expect(windowState(nodeB.nodeValue).pin).toBe(PIN.DEMOTED);

    ctx.tree._activateWindowNode(nodeB);

    expect(winB.is_above()).toBe(false);
    expect(windowState(nodeB.nodeValue).pin).toBe(PIN.DEMOTED);
  });

  it("leaves a demoted float that tiles without a pin", () => {
    ctx.settings.set_boolean("float-always-on-top-enabled", true);
    nodeB.mode = WINDOW_MODES.FLOAT;
    winB.make_above();
    windowState(winB).pin = PIN.FORGE;
    winA.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    expect(windowState(nodeB.nodeValue).pin).toBe(PIN.DEMOTED);

    nodeB.float = false;
    expect(windowState(nodeB.nodeValue).pin).toBe(PIN.NONE);

    ctx.tree._activateWindowNode(nodeB);
    expect(winB.is_above()).toBe(false);
  });
});
