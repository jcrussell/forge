import { describe, it, expect, afterEach } from "vitest";
import {
  createMockWindow,
  createWindowManagerFixture,
  finalizeWindow,
} from "../mocks/helpers/index.js";
import { WindowManager } from "../../lib/extension/window.js";
import { windowState } from "../../lib/extension/utils.js";
import { PIN } from "../../lib/extension/pin.js";

/**
 * forge-74yh: disabling Forge left the floats it pinned always-on-top
 * (float-always-on-top-enabled). Disable lifts every pin Forge holds; a pin
 * the user set stays. A screen lock can disable and enable Forge (gnome-shell
 * disables the extensions after one it disables and enables them again): with
 * tiling off no render pins the floats, so the enable pins in trackWindow.
 */
describe("forge-74yh: disable lifts Forge's always-on-top pins", () => {
  let ctx;
  let wm;

  const setup = (settings = {}) => {
    ctx = createWindowManagerFixture({
      settings: { "float-always-on-top-enabled": true, ...settings },
    });
    wm = ctx.windowManager;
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

  const setTiling = (on) => {
    ctx.settings.set_boolean("tiling-mode-enabled", on);
    wm._onSettingsChanged("tiling-mode-enabled");
  };

  /** The lock's disable and enable: a new window manager tracks the windows. */
  const reenable = (windows) => {
    // As enable() binds them: disable() lets go of the windows' signals
    wm._signalsBound = true;
    wm.disable();
    wm = new WindowManager(ctx.extension);
    windows.forEach((w) => wm.trackWindow(ctx.display, w));
  };

  it("unpins Forge's floats and keeps the user's pin", () => {
    setup();
    const forgeFloat = track({ id: "F", title: "F", allows_resize: false });
    const userFloat = track({ id: "U", title: "U" });
    userFloat.make_above();
    wm.processFloats();
    expect(forgeFloat.is_above()).toBe(true);

    wm.disable();

    expect(forgeFloat.is_above()).toBe(false);
    expect(windowState(forgeFloat).pin).toBe(PIN.NONE);
    expect(userFloat.is_above()).toBe(true);
  });

  it("skips a finalized window and lifts the others' pins", () => {
    setup();
    const dead = track({ id: "D", title: "D", allows_resize: false });
    const forgeFloat = track({ id: "F", title: "F", allows_resize: false });
    wm.processFloats();
    finalizeWindow(dead);

    expect(() => wm.disable()).not.toThrow();

    expect(forgeFloat.is_above()).toBe(false);
    expect(wm.disabled).toBe(true);
  });

  it("pins the floats again when Forge is enabled with tiling off", () => {
    setup();
    const forgeFloat = track({ id: "F", title: "F", allows_resize: false });
    const userFloat = track({ id: "U", title: "U" });
    userFloat.make_above();
    const tile = track({ id: "T", title: "T" });
    wm.processFloats();
    setTiling(false);

    reenable([forgeFloat, userFloat, tile]);

    expect(forgeFloat.is_above()).toBe(true);
    expect(windowState(forgeFloat).pin).toBe(PIN.FORGE);
    expect(userFloat.is_above()).toBe(true);
    expect(windowState(userFloat).pin).toBe(PIN.NONE);
    // A window that floats only because tiling is off gets no pin
    expect(tile.is_above()).toBe(false);
  });

  it("pins a window floated by a skipped workspace again with tiling off", () => {
    setup();
    ctx.settings.set_string("workspace-skip-tile", "0");
    const skipped = track({ id: "S", title: "S" });
    wm.processFloats();
    expect(skipped.is_above()).toBe(true);
    setTiling(false);

    reenable([skipped]);

    expect(skipped.is_above()).toBe(true);
  });

  it("pins the floats again when Forge is enabled with tiling on", () => {
    setup();
    const forgeFloat = track({ id: "F", title: "F", allows_resize: false });
    const tile = track({ id: "T", title: "T" });
    wm.processFloats();

    reenable([forgeFloat, tile]);
    wm.processFloats();

    expect(forgeFloat.is_above()).toBe(true);
    expect(windowState(forgeFloat).pin).toBe(PIN.FORGE);
    expect(tile.is_above()).toBe(false);
  });

  it("pins only the windows that float for their own reason when the setting turns on with tiling off", () => {
    setup({ "float-always-on-top-enabled": false });
    const ownFloat = track({ id: "F", title: "F", allows_resize: false });
    const tile = track({ id: "T", title: "T" });
    wm.processFloats();
    setTiling(false);

    ctx.settings.set_boolean("float-always-on-top-enabled", true);
    wm._onSettingsChanged("float-always-on-top-enabled");

    expect(ownFloat.is_above()).toBe(true);
    expect(windowState(ownFloat).pin).toBe(PIN.FORGE);
    expect(tile.is_above()).toBe(false);
  });

  it("lifts the pin of a window whose class lands late with tiling off", () => {
    setup({ "tiling-mode-enabled": false });
    const late = track({ id: "L", title: "L", wm_class: null });
    expect(late.is_above()).toBe(true);

    late.set_wm_class("Late");

    expect(late.is_above()).toBe(false);
    expect(windowState(late).pin).toBe(PIN.NONE);
  });

  it("lifts the pin of a window whose title lands late with tiling off, and pins it again", () => {
    setup({ "tiling-mode-enabled": false });
    const late = track({ id: "L", title: "" });
    expect(late.is_above()).toBe(true);

    late.set_title("Late");
    expect(late.is_above()).toBe(false);

    late.set_title("");
    expect(late.is_above()).toBe(true);
  });
});
