import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as Meta from "../mocks/gnome/Meta.js";
import * as St from "../mocks/gnome/St.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * forge-zi99: on Wayland at scale 3, a slot one pixel wider or taller than a
 * multiple of 3 is asked for one pixel smaller. The check for a window already
 * in place compared its frame with the size before that alignment, so every
 * render asked for the same rect again and cut the window's animations off.
 */
describe("forge-zi99: a window in its slot at scale 3 is left alone", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    Meta.__setWayland(true);
    St.__setScaleFactor(3);
  });

  afterEach(() => {
    Meta.__setWayland(false);
    St.__setScaleFactor(1);
    ctx.cleanup();
  });

  it.each([
    ["width", { x: 0, y: 0, width: 961, height: 600 }],
    ["height", { x: 0, y: 0, width: 960, height: 601 }],
  ])("asks for a slot of an uneven %s once", (_axis, rect) => {
    const metaWindow = createMockWindow({ workspace: ctx.workspaces[0] });
    const request = vi.spyOn(metaWindow, "move_resize_frame");

    ctx.windowManager.move(metaWindow, rect);
    ctx.windowManager.move(metaWindow, rect);

    expect(request.mock.calls).toEqual([[false, 0, 0, 960, 600]]);
  });
});
