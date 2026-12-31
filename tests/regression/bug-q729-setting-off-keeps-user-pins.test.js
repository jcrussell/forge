import { describe, it, expect } from "vitest";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";
import { windowState } from "../../lib/extension/utils.js";
import { PIN } from "../../lib/extension/pin.js";

/**
 * forge-q729: turning float-always-on-top-enabled off unpinned every float
 * that was above, the ones the user pinned ("Always on Top") too; a window
 * that floated only for that pin then tiled. Only Forge's pins are lifted.
 */
describe("forge-q729: turning float-always-on-top off lifts only Forge's pins", () => {
  it("keeps the user's pin, and the float it makes", () => {
    const ctx = createWindowManagerFixture({ settings: { "float-always-on-top-enabled": true } });
    const wm = ctx.windowManager;
    const track = (overrides) => {
      const win = createMockWindow({ workspace: ctx.workspaces[0], ...overrides });
      wm.trackWindow(ctx.display, win);
      return win;
    };
    const forgeFloat = track({ id: "F", title: "F", allows_resize: false });
    const userFloat = track({ id: "U", title: "U" });
    userFloat.make_above();
    wm.processFloats();
    expect(wm.findNodeWindow(userFloat).isFloat()).toBe(true);
    expect(forgeFloat.is_above()).toBe(true);
    expect(windowState(forgeFloat).pin).toBe(PIN.FORGE);

    ctx.settings.set_boolean("float-always-on-top-enabled", false);
    wm._onSettingsChanged("float-always-on-top-enabled");
    // The render that follows re-decides each window's mode.
    wm.processFloats();

    expect(forgeFloat.is_above()).toBe(false);
    expect(windowState(forgeFloat).pin).toBe(PIN.NONE);
    expect(wm.findNodeWindow(forgeFloat).isFloat()).toBe(true);
    expect(userFloat.is_above()).toBe(true);
    expect(wm.findNodeWindow(userFloat).isFloat()).toBe(true);
    ctx.cleanup();
  });

  it("clears a Forge pin lowered for a fullscreen window", () => {
    const ctx = createWindowManagerFixture({ settings: { "float-always-on-top-enabled": true } });
    const wm = ctx.windowManager;
    const win = createMockWindow({
      workspace: ctx.workspaces[0],
      id: "F",
      title: "F",
      allows_resize: false,
    });
    wm.trackWindow(ctx.display, win);
    wm.processFloats();
    const node = wm.findNodeWindow(win);
    expect(windowState(win).pin).toBe(PIN.FORGE);
    // As _reconcileFullscreenFloatDemotion leaves it: Forge's pin, lowered.
    wm._withSuppressedAboveHandler(() => win.unmake_above());
    windowState(node.nodeValue).pin = PIN.DEMOTED;

    ctx.settings.set_boolean("float-always-on-top-enabled", false);
    wm._onSettingsChanged("float-always-on-top-enabled");

    expect(windowState(win).pin).toBe(PIN.NONE);
    expect(windowState(node.nodeValue).pin).not.toBe(PIN.DEMOTED);
    ctx.cleanup();
  });
});
