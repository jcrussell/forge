import { describe, it, expect, afterEach, vi } from "vitest";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";
import { windowState } from "../../lib/extension/utils.js";
import { PIN } from "../../lib/extension/pin.js";

/**
 * forge-bidd (Bug #289): Forge does not pin a fullscreen window always-on-top;
 * Mutter stacks an above window that is not maximized in its top layer. A
 * float Forge pinned that then went fullscreen kept the pin, and turning the
 * setting on pinned a float that was already fullscreen. The fullscreen
 * reconcile now unpins a float of its own while it is fullscreen and pins it
 * again after, and the float setter holds a fullscreen float's pin lowered
 * until it leaves fullscreen.
 */
describe("forge-bidd: a fullscreen float does not hold Forge's pin", () => {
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

  it("unpins a pinned float while it is fullscreen and pins it again after", () => {
    setup();
    // A class rule floats it (a fixed-size window tiles while fullscreen).
    ctx.configMgr.windowProps.overrides = [{ wmClass: "Float", mode: "float" }];
    const float = track({ id: "F", title: "F", wm_class: "Float" });
    wm.processFloats();
    expect(float.is_above()).toBe(true);
    const lowerSpy = vi.spyOn(float, "lower");

    float.make_fullscreen();
    wm.processFloats();
    wm._reconcileFullscreenFloatDemotion();
    expect(float.is_above()).toBe(false);
    expect(windowState(float).pin).toBe(PIN.DEMOTED);
    // The fullscreen window is not sent below the others.
    expect(lowerSpy).not.toHaveBeenCalled();

    float.unmake_fullscreen();
    wm.processFloats();
    wm._reconcileFullscreenFloatDemotion();
    expect(float.is_above()).toBe(true);
  });

  it("does not pin a fullscreen float when the setting turns on, and pins it after", () => {
    setup({ "float-always-on-top-enabled": false });
    const float = track({ id: "F", title: "F", allows_resize: false });
    wm.processFloats();
    float.make_fullscreen();

    ctx.settings.set_boolean("float-always-on-top-enabled", true);
    wm._onSettingsChanged("float-always-on-top-enabled");
    expect(float.is_above()).toBe(false);

    float.unmake_fullscreen();
    wm._reconcileFullscreenFloatDemotion();
    expect(float.is_above()).toBe(true);
  });
});
