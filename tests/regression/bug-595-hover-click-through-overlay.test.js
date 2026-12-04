import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";
import { Rectangle } from "../mocks/gnome/Meta.js";

/**
 * forge-ext/forge#595: with focus on hover, a click-through override-redirect window, such as
 * the full-screen overlay Gromit-MPX keeps while it runs, stopped hover focus everywhere it
 * covered. Its frame rect contains the pointer, so it was taken for a menu under the pointer
 * and the focus was left alone, although the pointer goes through it to the window below.
 */
describe("Bug #595: focus on hover looks through a click-through overlay", () => {
  let ctx;
  const POINTER = [100, 100];
  const covering = () => new Rectangle({ x: 0, y: 0, width: 400, height: 400 });

  beforeEach(() => {
    ctx = createWindowManagerFixture();
  });

  afterEach(() => ctx.cleanup());

  // A window actor at the top of the stage's window group
  const windowActor = (metaWindow) => ({ meta_window: metaWindow, get_parent: () => null });

  const appAndOverlay = () => {
    const app = createMockWindow({ id: 1, rect: covering(), workspace: ctx.workspaces[0] });
    const overlay = createMockWindow({
      id: 2,
      rect: covering(),
      workspace: ctx.workspaces[0],
      override_redirect: true,
    });
    const appActor = windowActor(app);
    global.get_window_actors.mockReturnValue([appActor, windowActor(overlay)]);
    return { app, appActor };
  };

  it("finds the window under an overlay that lets the pointer through", () => {
    const { app, appActor } = appAndOverlay();
    // The overlay has no input region: the pick lands on the app's surface, a child of its
    // window actor
    global.stage.get_actor_at_pos.mockReturnValue({ get_parent: () => appActor });

    expect(ctx.windowManager._getMetaWindowAtPointer(POINTER)).toBe(app);
  });

  it("finds no window to focus when the overlay takes the pointer", () => {
    // Gromit-MPX while drawing: the overlay receives the pointer, like a menu (#454)
    appAndOverlay();

    expect(ctx.windowManager._getMetaWindowAtPointer(POINTER)).toBe(null);
  });
});
