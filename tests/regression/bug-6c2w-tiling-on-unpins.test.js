import { describe, it, expect, afterEach } from "vitest";
import * as Utils from "../../lib/extension/utils.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-6c2w: while tiling is off every window floats, and Forge pinned such a
 * float when float-always-on-top-enabled was turned on or the window left
 * fullscreen. Turning tiling on tiled it with Forge's pin still on: a tile
 * stayed always-on-top. With tiling off Forge now pins only a window that
 * floats for a reason of its own, and a window that tiles again loses Forge's
 * pin through the float setter (Utils.setPin "tile"), however the pin got there.
 */
describe("forge-6c2w: turning tiling on leaves no tile with Forge's pin", () => {
  let ctx;

  const setup = (alwaysOnTop) => {
    ctx = createWindowManagerFixture({
      settings: { "float-always-on-top-enabled": alwaysOnTop },
    });
    const wm = ctx.windowManager;
    const win = createMockWindow({ id: "W", title: "W", workspace: ctx.workspaces[0] });
    wm.trackWindow(ctx.display, win);
    const set = (key, value) => {
      ctx.settings.set_boolean(key, value);
      wm._onSettingsChanged(key);
    };
    set("tiling-mode-enabled", false);
    return { wm, win, set };
  };

  /** Tiling on: the window tiles, unpinned, and the pin agrees with the mode */
  const expectUnpinnedTile = (wm, win) => {
    expect(wm.findNodeWindow(win).isTile()).toBe(true);
    expect(win.is_above()).toBe(false);
    expect(wm.tree.verifyIntegrity().map((v) => v.rule)).not.toContain("pin-mode");
  };

  afterEach(() => ctx.cleanup());

  it("after float-always-on-top is turned on while tiling is off", () => {
    const { wm, win, set } = setup(false);
    set("float-always-on-top-enabled", true);

    set("tiling-mode-enabled", true);
    expectUnpinnedTile(wm, win);
  });

  it("a window holding Forge's pin when tiling turns on loses it as it tiles", () => {
    const { wm, win, set } = setup(true);
    Utils.setPin(win, "float");
    expect(win.is_above()).toBe(true);

    set("tiling-mode-enabled", true);
    expectUnpinnedTile(wm, win);
  });
});
