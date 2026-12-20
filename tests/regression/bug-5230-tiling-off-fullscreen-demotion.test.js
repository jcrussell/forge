import { describe, it, expect, afterEach } from "vitest";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";
import { WindowManager } from "../../lib/extension/window.js";
import { windowState } from "../../lib/extension/utils.js";
import { PIN } from "../../lib/extension/pin.js";

/**
 * forge-5230: the fullscreen float demotion (forge-zo4) ran only from renders,
 * and no render runs while tiling is off, so Forge's pinned floats stayed above
 * a fullscreen window. A suppressed renderTree, restoreAlwaysFloat and the
 * tiling-off pin now run the reconcile themselves.
 */
describe("forge-5230: with tiling off, floats drop below a fullscreen window", () => {
  let ctx;
  let wm;

  const setup = (settings = {}) => {
    ctx = createWindowManagerFixture({
      settings: {
        "float-always-on-top-enabled": true,
        "tiling-mode-enabled": false,
        ...settings,
      },
    });
    wm = ctx.windowManager;
    wm._bindSignals();
  };

  afterEach(() => {
    if (wm && !wm.disabled) wm.disable();
    ctx.cleanup();
  });

  const track = (overrides) => {
    const win = createMockWindow({ workspace: ctx.workspaces[0], ...overrides });
    wm.trackWindow(ctx.display, win);
    return win;
  };

  const setFullscreen = (win, on) => {
    if (on) win.make_fullscreen();
    else win.unmake_fullscreen();
    global.display.emit("in-fullscreen-changed");
  };

  it("demotes a pinned float when another window goes fullscreen, and restores it", () => {
    setup();
    const float = track({ id: "F", title: "F", allows_resize: false });
    const other = track({ id: "O", title: "O" });
    expect(float.is_above()).toBe(true);

    setFullscreen(other, true);
    expect(float.is_above()).toBe(false);
    expect(windowState(float).pin).toBe(PIN.DEMOTED);

    setFullscreen(other, false);
    expect(float.is_above()).toBe(true);
  });

  it("does not pin a float above a fullscreen window when Forge is enabled again", () => {
    setup();
    const float = track({ id: "F", title: "F", allows_resize: false });
    const other = track({ id: "O", title: "O" });
    setFullscreen(other, true);

    // The lock's disable and enable: a new window manager tracks the windows.
    wm.disable();
    wm = new WindowManager(ctx.extension);
    [float, other].forEach((w) => wm.trackWindow(ctx.display, w));

    expect(float.is_above()).toBe(false);
    expect(windowState(float).pin).toBe(PIN.DEMOTED);
  });

  it("does not pin a float above a fullscreen window when the setting turns on", () => {
    setup({ "float-always-on-top-enabled": false });
    const float = track({ id: "F", title: "F", allows_resize: false });
    const other = track({ id: "O", title: "O" });
    other.make_fullscreen();

    ctx.settings.set_boolean("float-always-on-top-enabled", true);
    wm._onSettingsChanged("float-always-on-top-enabled");

    expect(float.is_above()).toBe(false);
    expect(windowState(float).pin).toBe(PIN.DEMOTED);
  });

  // A class rule floats it (a fixed-size window tiles while fullscreen).
  const floatByRule = () => {
    ctx.configMgr.windowProps.overrides = [{ wmClass: "Float", mode: "float" }];
  };

  it("pins a float that was fullscreen when it was tracked once it leaves fullscreen", () => {
    setup();
    floatByRule();
    const float = createMockWindow({
      workspace: ctx.workspaces[0],
      id: "F",
      title: "F",
      wm_class: "Float",
    });
    float.make_fullscreen();
    wm.trackWindow(ctx.display, float);
    expect(float.is_above()).toBe(false);

    setFullscreen(float, false);
    expect(float.is_above()).toBe(true);
  });

  it("pins a float that was fullscreen when the setting turned on once it leaves fullscreen", () => {
    setup({ "float-always-on-top-enabled": false });
    floatByRule();
    const float = track({ id: "F", title: "F", wm_class: "Float" });
    float.make_fullscreen();

    ctx.settings.set_boolean("float-always-on-top-enabled", true);
    wm._onSettingsChanged("float-always-on-top-enabled");
    expect(float.is_above()).toBe(false);

    setFullscreen(float, false);
    expect(float.is_above()).toBe(true);
  });
});
