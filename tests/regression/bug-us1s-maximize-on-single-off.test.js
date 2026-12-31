import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createHorizontalLayout,
} from "../mocks/helpers/index.js";
import { peekWindowState } from "../../lib/extension/utils.js";

/**
 * forge-us1s: turning window-maximize-on-single off left the lone window it had
 * maximized maximized, because the render (tree.apply) skips a maximized sole
 * tile. The render now tiles a window the setting maximized; one the user
 * maximized stays.
 */
describe("Bug forge-us1s: window-maximize-on-single off", () => {
  let ctx;
  const wm = () => ctx.windowManager;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
  });

  afterEach(() => ctx.cleanup());

  it("unmaximizes the lone window the setting maximized", () => {
    ctx.settings.set_boolean("window-maximize-on-single", true);
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const [only] = createHorizontalLayout(ctx.tree, monitor, 1);
    wm().handleMaximizeOnSingle();
    expect(only.metaWindow.is_maximized()).toBe(true);

    ctx.settings.set_boolean("window-maximize-on-single", false);
    ctx.tree.render();

    expect(only.metaWindow.is_maximized()).toBe(false);
    expect(peekWindowState(only.metaWindow).maximizedOnSingle).toBe(false);
    const { x, y, width, height } = only.metaWindow.get_frame_rect();
    expect({ x, y, width, height }).toEqual(only.nodeWindow.renderRect);
  });

  it("leaves a window the user maximized next to neighbours after Forge's maximize", () => {
    ctx.settings.set_boolean("window-maximize-on-single", true);
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const [first] = createHorizontalLayout(ctx.tree, monitor, 1);
    wm().handleMaximizeOnSingle();
    first.metaWindow.unmaximize(3);
    createHorizontalLayout(ctx.tree, monitor, 1);
    first.metaWindow.maximize(3);

    ctx.settings.set_boolean("window-maximize-on-single", false);
    ctx.tree.render();

    expect(first.metaWindow.is_maximized()).toBe(true);
  });

  it("leaves a window the user maximized", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const [only] = createHorizontalLayout(ctx.tree, monitor, 1);
    only.metaWindow.maximize(3);
    ctx.settings.set_boolean("window-maximize-on-single", true);
    wm().handleMaximizeOnSingle();

    ctx.settings.set_boolean("window-maximize-on-single", false);
    ctx.tree.render();

    expect(only.metaWindow.is_maximized()).toBe(true);
  });
});
