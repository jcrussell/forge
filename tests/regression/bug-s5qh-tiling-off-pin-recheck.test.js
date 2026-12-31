import { describe, it, expect, afterEach } from "vitest";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { WindowType } from "../mocks/gnome/Meta.js";
import { windowState } from "../../lib/extension/utils.js";
import { PIN } from "../../lib/extension/pin.js";

/**
 * forge-s5qh: with tiling off and float-always-on-top on, Forge pins only the
 * windows that float for their own reason (a rule, their role or size, a
 * skipped workspace or monitor). No render runs with tiling off, so a change to
 * a skip list, a move to another workspace, a rules reload or a new window type
 * re-decides the pins itself.
 *
 * forge-19f3: unfloatAllWindows tiles through the float setter, which lifts
 * Forge's pin.
 */
describe("forge-s5qh: with tiling off, the pins follow skip lists, moves and rules", () => {
  let ctx;
  let wm;

  const setup = (settings = {}) => {
    ctx = createWindowManagerFixture({
      globals: { workspaceManager: { workspaceCount: 2 } },
      settings: {
        "float-always-on-top-enabled": true,
        "tiling-mode-enabled": false,
        ...settings,
      },
    });
    wm = ctx.windowManager;
  };

  afterEach(() => ctx.cleanup());

  const track = (overrides) => {
    const win = createMockWindow({ workspace: ctx.workspaces[0], ...overrides });
    wm.trackWindow(ctx.display, win);
    return win;
  };

  const setSetting = (key, value) => {
    ctx.settings.set_string(key, value);
    wm._onSettingsChanged(key);
  };

  it("lifts the pins when a skipped workspace tiles again", () => {
    setup({ "workspace-skip-tile": "0" });
    const win = track({ id: "W", title: "W" });
    expect(win.is_above()).toBe(true);

    setSetting("workspace-skip-tile", "");

    expect(win.is_above()).toBe(false);
    expect(windowState(win).pin).toBe(PIN.NONE);
  });

  it("pins the windows of a workspace that stops tiling", () => {
    setup();
    const win = track({ id: "W", title: "W" });
    expect(win.is_above()).toBe(false);

    setSetting("workspace-skip-tile", "0");

    expect(win.is_above()).toBe(true);
    expect(windowState(win).pin).toBe(PIN.FORGE);
  });

  it("pins the windows of a monitor that stops tiling", () => {
    setup();
    const win = track({ id: "W", title: "W" });

    setSetting("monitor-skip-tile", "0");

    expect(win.is_above()).toBe(true);
  });

  it("pins a window moved to a skipped workspace, and lifts it when it moves back", () => {
    setup({ "workspace-skip-tile": "1" });
    const win = track({ id: "W", title: "W" });
    expect(win.is_above()).toBe(false);

    win.change_workspace(ctx.workspaces[1]);
    wm.updateMetaWorkspaceMonitor("workspace-changed", 0, win);
    expect(win.is_above()).toBe(true);

    win.change_workspace(ctx.workspaces[0]);
    wm.updateMetaWorkspaceMonitor("workspace-changed", 0, win);
    expect(win.is_above()).toBe(false);
  });

  it("pins a window a reloaded rule floats", () => {
    setup();
    const win = track({ id: "W", title: "W", wm_class: "App1" });
    expect(win.is_above()).toBe(false);

    ctx.configMgr.windowProps.overrides = [{ wmClass: "App1", mode: "float" }];
    wm.reloadWindowOverrides(false);

    expect(win.is_above()).toBe(true);
  });

  it("pins a window that turns into a dialog", () => {
    setup();
    const win = track({ id: "W", title: "W" });
    expect(win.is_above()).toBe(false);

    win.set_window_type(WindowType.DIALOG);

    expect(win.is_above()).toBe(true);
  });

  it.each([
    ["stays lowered under a fullscreen window there", true, PIN.DEMOTED],
    ["comes back where no fullscreen window covers it", false, PIN.FORGE],
  ])("a lowered pin on a float that moves %s", (_name, fullscreenThere, pin) => {
    setup({ "workspace-skip-tile": "0,1" });
    const win = track({ id: "W", title: "W" });
    track({ id: "FS", title: "FS", fullscreen: true });
    if (fullscreenThere) {
      track({ id: "FS2", title: "FS2", fullscreen: true, workspace: ctx.workspaces[1] });
    }
    wm._reconcileFullscreenFloatDemotion();
    expect(win.is_above()).toBe(false);

    win.change_workspace(ctx.workspaces[1]);
    wm.updateMetaWorkspaceMonitor("workspace-changed", 0, win);

    expect(windowState(win).pin).toBe(pin);
    expect(win.is_above()).toBe(pin === PIN.FORGE);
  });
});

describe("forge-19f3: unfloatAllWindows lifts Forge's float pin", () => {
  let ctx;

  afterEach(() => ctx.cleanup());

  it("unpins a window it tiles, before any render", () => {
    ctx = createWindowManagerFixture({
      settings: { "float-always-on-top-enabled": true, "tiling-mode-enabled": false },
    });
    const wm = ctx.windowManager;
    // A window with no title floats by role, so tracking it pins it
    const win = createMockWindow({ id: "W", title: "", workspace: ctx.workspaces[0] });
    wm.trackWindow(ctx.display, win);
    expect(win.is_above()).toBe(true);

    wm.unfloatAllWindows();

    expect(wm.tree.findNode(win).mode).toBe(WINDOW_MODES.TILE);
    expect(win.is_above()).toBe(false);
    expect(windowState(win).pin).toBe(PIN.NONE);
  });
});
