import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import { WindowType } from "../mocks/gnome/Meta.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { windowState } from "../../lib/extension/utils.js";
import { PIN } from "../../lib/extension/pin.js";

/**
 * forge-zo4 (#460): always-on-top floats render over a fullscreen window.
 *
 * When a window goes fullscreen, Forge-pinned always-on-top FLOAT windows on
 * the SAME monitor used to keep rendering above the fullscreen surface. The
 * in-fullscreen-changed signal only re-rendered; nothing demoted the floats.
 *
 * Fix: _reconcileFullscreenFloatDemotion() unmake_above()'s Forge-pinned floats
 * on a monitor that has a (non-dialog) fullscreen window, tagging them with a
 * DEMOTED pin state (pin.js), and re-pins them once that monitor
 * has no fullscreen window left. Dialogs/transients and user-pinned floats are
 * never touched.
 */
describe("forge-zo4: demote always-on-top floats under a fullscreen window", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      globals: { display: { monitorCount: 2 } },
      settings: { "float-always-on-top-enabled": true },
    });
  });

  afterEach(() => {
    ctx.cleanup();
  });

  // Create a window node under the given monitor with an explicit mode.
  function addWindow(monitor, { mode = WINDOW_MODES.TILE, forgeAbove = false, ...overrides } = {}) {
    const win = createMockWindow({ wm_class: "App", ...overrides });
    const node = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, win);
    node.mode = mode;
    if (forgeAbove) {
      win.make_above();
      windowState(win).pin = PIN.FORGE;
    }
    return { win, node };
  }

  it("demotes a Forge-pinned float when another window goes fullscreen", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    const float = addWindow(monitor, { mode: WINDOW_MODES.FLOAT, forgeAbove: true });
    const { win: other } = addWindow(monitor);

    other.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();

    expect(float.win.is_above()).toBe(false);
    expect(windowState(float.node.nodeValue).pin).toBe(PIN.DEMOTED);
    // The pin intent is preserved so the float can be restored.
    expect(windowState(float.win).pin).toBe(PIN.DEMOTED);
  });

  it("lowers the demoted float so it drops below the fullscreen window", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    const float = addWindow(monitor, { mode: WINDOW_MODES.FLOAT, forgeAbove: true });
    const { win: other } = addWindow(monitor);
    const lowerSpy = vi.spyOn(float.win, "lower");

    other.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();

    // unmake_above() alone does not restack below fullscreen (see e2e); lower() does.
    expect(lowerSpy).toHaveBeenCalled();
  });

  it("restores the float when the fullscreen window exits fullscreen", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    const float = addWindow(monitor, { mode: WINDOW_MODES.FLOAT, forgeAbove: true });
    const { win: other } = addWindow(monitor);

    other.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    other.unmake_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();

    expect(float.win.is_above()).toBe(true);
    expect(windowState(float.node.nodeValue).pin).not.toBe(PIN.DEMOTED);
  });

  it("keeps the float demoted until the LAST fullscreen window exits (refcount)", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    const float = addWindow(monitor, { mode: WINDOW_MODES.FLOAT, forgeAbove: true });
    const { win: fsA } = addWindow(monitor);
    const { win: fsB } = addWindow(monitor);

    fsA.make_fullscreen();
    fsB.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    expect(float.win.is_above()).toBe(false);

    fsA.unmake_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    expect(float.win.is_above()).toBe(false); // still one fullscreen window

    fsB.unmake_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    expect(float.win.is_above()).toBe(true);
  });

  it("never demotes a dialog/transient float", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    const dialog = addWindow(monitor, {
      mode: WINDOW_MODES.FLOAT,
      forgeAbove: true,
      window_type: WindowType.DIALOG,
    });
    const { win: other } = addWindow(monitor);

    other.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();

    expect(dialog.win.is_above()).toBe(true);
    expect(windowState(dialog.node.nodeValue).pin).not.toBe(PIN.DEMOTED);
  });

  it("does not clobber a user-pinned float (Forge holds no pin)", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    const userFloat = addWindow(monitor, { mode: WINDOW_MODES.FLOAT });
    userFloat.win.make_above(); // user pin, Forge did not set it
    const { win: other } = addWindow(monitor);

    other.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();

    expect(userFloat.win.is_above()).toBe(true);
    expect(windowState(userFloat.node.nodeValue).pin).not.toBe(PIN.DEMOTED);
  });

  it("only demotes floats on the monitor with the fullscreen window", () => {
    const { monitor: mon0 } = getWorkspaceAndMonitor(ctx, 0, 0);
    const { monitor: mon1 } = getWorkspaceAndMonitor(ctx, 0, 1);
    const float0 = addWindow(mon0, { mode: WINDOW_MODES.FLOAT, forgeAbove: true });
    const { win: fsOnMon1 } = addWindow(mon1);

    fsOnMon1.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();

    // Float on monitor 0 is untouched; the fullscreen is on monitor 1.
    expect(float0.win.is_above()).toBe(true);
    expect(windowState(float0.node.nodeValue).pin).not.toBe(PIN.DEMOTED);
  });

  it("unpins a float that itself goes fullscreen, without lowering it (forge-bidd)", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    const float = addWindow(monitor, { mode: WINDOW_MODES.FLOAT, forgeAbove: true });
    const lowerSpy = vi.spyOn(float.win, "lower");

    float.win.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();

    expect(float.win.is_above()).toBe(false);
    expect(windowState(float.node.nodeValue).pin).toBe(PIN.DEMOTED);
    expect(lowerSpy).not.toHaveBeenCalled();
  });

  it("keeps a float that leaves fullscreen unpinned while another window is fullscreen", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    const float = addWindow(monitor, { mode: WINDOW_MODES.FLOAT, forgeAbove: true });
    const { win: other } = addWindow(monitor);

    float.win.make_fullscreen();
    other.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    float.win.unmake_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    expect(float.win.is_above()).toBe(false);

    other.unmake_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    expect(float.win.is_above()).toBe(true);
  });

  it("restores demoted floats when the fullscreen window is destroyed", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    // windowDestroy re-renders, so the float needs a reason to stay floating
    // (Forge's own pin is not one, forge-5k24).
    ctx.configMgr.windowProps.overrides = [{ wmClass: "Float", mode: "float" }];
    const float = addWindow(monitor, {
      mode: WINDOW_MODES.FLOAT,
      forgeAbove: true,
      wm_class: "Float",
    });
    const fs = addWindow(monitor);

    fs.win.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    expect(float.win.is_above()).toBe(false);

    ctx.windowManager.windowDestroy(fs.node.actor);

    expect(float.win.is_above()).toBe(true);
    expect(windowState(float.node.nodeValue).pin).not.toBe(PIN.DEMOTED);
  });

  it("leaves a demoted float unpinned on disable() (forge-74yh)", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    const float = addWindow(monitor, { mode: WINDOW_MODES.FLOAT, forgeAbove: true });
    const { win: other } = addWindow(monitor);

    other.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();
    expect(float.win.is_above()).toBe(false);

    ctx.windowManager.disable();

    expect(float.win.is_above()).toBe(false);
    expect(windowState(float.win).pin).toBe(PIN.NONE);
    expect(windowState(float.node.nodeValue).pin).not.toBe(PIN.DEMOTED);
  });

  it("suppresses _handleUserAboveChange while it toggles above itself", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    const float = addWindow(monitor, { mode: WINDOW_MODES.FLOAT, forgeAbove: true });
    const { win: other } = addWindow(monitor);
    // Wire the per-window signal exactly as trackWindow does.
    float.win.connect("notify::above", (w) => ctx.windowManager._handleUserAboveChange(w));
    const renderSpy = vi.spyOn(ctx.windowManager, "renderTree");

    other.make_fullscreen();
    ctx.windowManager._reconcileFullscreenFloatDemotion();

    // Forge's own unmake_above must not be mistaken for a user toggle.
    expect(renderSpy).not.toHaveBeenCalledWith("notify-above");
  });

  // forge-mbsq: any fullscreen window of the monitor counted, on any workspace and
  // minimized or not
  describe("only a fullscreen window that covers it", () => {
    const pinned = (win) => win.is_above() && windowState(win).pin === PIN.FORGE;
    let float, other;

    beforeEach(() => {
      ctx.cleanup();
      ctx = createWindowManagerFixture({
        globals: { workspaceManager: { workspaceCount: 2 } },
        settings: { "float-always-on-top-enabled": true },
      });
      const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
      const workspace = ctx.workspaces[0];
      float = addWindow(monitor, { mode: WINDOW_MODES.FLOAT, forgeAbove: true, workspace }).win;
      other = addWindow(monitor, { workspace }).win;
      other.make_fullscreen();
      ctx.windowManager._reconcileFullscreenFloatDemotion();
      expect(pinned(float)).toBe(false);
    });

    it("not a minimized one", () => {
      other.minimized = true;
      ctx.windowManager._reconcileFullscreenFloatDemotion();
      expect(pinned(float)).toBe(true);
      other.minimized = false;
      ctx.windowManager._reconcileFullscreenFloatDemotion();
      expect(pinned(float)).toBe(false);
    });

    it.each(["fullscreen window", "float"])("not when the %s is on another workspace", (moved) => {
      (moved === "float" ? float : other).change_workspace(ctx.workspaces[1]);
      ctx.windowManager._reconcileFullscreenFloatDemotion();
      expect(pinned(float)).toBe(true);
    });

    it("one on every workspace does", () => {
      other._on_all_workspaces = true;
      float.change_workspace(ctx.workspaces[1]);
      ctx.windowManager._reconcileFullscreenFloatDemotion();
      expect(pinned(float)).toBe(false);
    });

    // forge-q4q8: the pin was taken for Forge's and lowered again
    it("a pin the user gives a lowered float is the user's", () => {
      ctx.windowManager.renderTree = vi.fn();
      float.make_above();
      ctx.windowManager._handleUserAboveChange(float);
      ctx.windowManager._reconcileFullscreenFloatDemotion();
      expect(float.is_above()).toBe(true);

      other.unmake_fullscreen();
      ctx.windowManager._reconcileFullscreenFloatDemotion();
      ctx.settings.set_boolean("float-always-on-top-enabled", false);
      ctx.windowManager._onSettingsChanged("float-always-on-top-enabled");
      expect(float.is_above()).toBe(true);
      expect(windowState(float).pin).toBe(PIN.NONE);
    });
  });
});
