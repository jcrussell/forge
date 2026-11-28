import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { createTiledWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * The quick-settings Tiling switch writes tiling-mode-enabled, as gsettings
 * does. Only the Super+w command floated or re-tiled the windows, so the switch
 * left every window tiled. The settings handler now does it for every writer.
 */
describe("tiling-mode-enabled floats and re-tiles the windows (forge-twym)", () => {
  let ctx;
  let wm;
  let renderTree;

  // GSettings emits changed for the key it wrote.
  function setTiling(value) {
    ctx.settings.set_boolean("tiling-mode-enabled", value);
    wm._onSettingsChanged("tiling-mode-enabled");
  }

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    wm = ctx.windowManager;
    wm._tilingModeEnabled = true;
    // The floats a render reconciles with the rules are not under test here.
    renderTree = vi.spyOn(wm, "renderTree").mockImplementation(() => {});
  });

  afterEach(() => ctx.cleanup());

  it("floats every window when the key turns off, and re-tiles them when it turns on", () => {
    const { nodeWindow: tiled } = createTiledWindow(ctx, { id: 1 });
    const { nodeWindow: floated } = createTiledWindow(ctx, { id: 2 });
    floated.mode = WINDOW_MODES.FLOAT;

    setTiling(false);
    expect(tiled.mode).toBe(WINDOW_MODES.FLOAT);
    expect(floated.mode).toBe(WINDOW_MODES.FLOAT);
    expect(renderTree).toHaveBeenCalledWith("tiling-mode-enabled");

    setTiling(true);
    expect(tiled.mode).toBe(WINDOW_MODES.TILE);
    // A window the user floated stays floating.
    expect(floated.mode).toBe(WINDOW_MODES.FLOAT);
  });

  it("acts once per change of value", () => {
    const { nodeWindow: tiled } = createTiledWindow(ctx, { id: 1 });

    setTiling(false);
    // A second changed for the same value must not record the window as
    // floated by the user.
    setTiling(false);
    setTiling(true);

    expect(tiled.mode).toBe(WINDOW_MODES.TILE);
  });

  it("is what Super+w does", () => {
    const { nodeWindow: tiled } = createTiledWindow(ctx, { id: 1 });
    const set = ctx.settings.set_boolean.getMockImplementation();
    ctx.settings.set_boolean.mockImplementation((key, value) => {
      set(key, value);
      wm._onSettingsChanged(key);
    });

    wm.command({ name: "TilingModeToggle" });
    expect(ctx.settings.get_boolean("tiling-mode-enabled")).toBe(false);
    expect(tiled.mode).toBe(WINDOW_MODES.FLOAT);

    wm.command({ name: "TilingModeToggle" });
    expect(tiled.mode).toBe(WINDOW_MODES.TILE);
  });
});
