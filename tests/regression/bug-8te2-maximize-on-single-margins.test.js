import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createHorizontalLayout,
} from "../mocks/helpers/index.js";
import { peekWindowState } from "../../lib/extension/utils.js";

/**
 * forge-8te2: window-maximize-on-single maximized the lone window over the
 * screen-edge margins (window-margin-*), covering the panel or dock they reserve.
 * With any margin set the lone window now tiles inside the margins.
 */
describe("Bug forge-8te2: window-maximize-on-single with screen-edge margins", () => {
  let ctx;
  const wm = () => ctx.windowManager;
  const frame = (w) => {
    const { x, y, width, height } = w.metaWindow.get_frame_rect();
    return { x, y, width, height };
  };

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "tiling-mode-enabled": true, "window-maximize-on-single": true },
    });
  });

  afterEach(() => ctx.cleanup());

  it("tiles the lone window inside the margins instead of maximizing it", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const [only] = createHorizontalLayout(ctx.tree, monitor, 1);
    ctx.tree.render();
    const unmargined = frame(only);

    ctx.settings.set_uint("window-margin-top", 50);
    ctx.settings.set_uint("window-margin-bottom", 60);
    ctx.tree.render();
    wm().handleMaximizeOnSingle();

    expect(only.metaWindow.is_maximized()).toBe(false);
    expect(frame(only)).toEqual({
      x: unmargined.x,
      y: unmargined.y + 50,
      width: unmargined.width,
      height: unmargined.height - 110,
    });
  });

  it("maximizes the lone window with no margins set", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const [only] = createHorizontalLayout(ctx.tree, monitor, 1);
    ctx.tree.render();
    wm().handleMaximizeOnSingle();

    expect(only.metaWindow.is_maximized()).toBe(true);
  });

  it("releases the window it maximized once a margin is set", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const [only] = createHorizontalLayout(ctx.tree, monitor, 1);
    wm().handleMaximizeOnSingle();
    expect(only.metaWindow.is_maximized()).toBe(true);

    ctx.settings.set_uint("window-margin-left", 30);
    ctx.tree.render();
    wm().handleMaximizeOnSingle();

    expect(only.metaWindow.is_maximized()).toBe(false);
    expect(peekWindowState(only.metaWindow).maximizedOnSingle).toBe(false);
    expect(frame(only)).toEqual(only.nodeWindow.renderRect);
  });

  it("leaves a lone window the user maximized maximized with margins set", () => {
    ctx.settings.set_uint("window-margin-top", 50);
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const [only] = createHorizontalLayout(ctx.tree, monitor, 1);
    only.metaWindow.maximize(3);
    ctx.tree.render();

    expect(only.metaWindow.is_maximized()).toBe(true);
  });
});
