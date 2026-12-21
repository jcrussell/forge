import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createWindowManagerFixture, createMockWindow } from "../mocks/helpers/index.js";
import { Rectangle, WindowType } from "../mocks/gnome/Meta.js";

/**
 * forge-h34s: on Wayland a tile's frame changes when its app commits, after
 * the render that asked for it. The render's dialog placement read the frames,
 * so a dialog was centred over where its parent had been and tested against
 * where the other tiles had been.
 */
describe("a dialog whose parent the render has just moved", () => {
  let ctx, wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    wm = ctx.windowManager;
  });

  afterEach(() => ctx.cleanup());

  const track = (overrides) => {
    const metaWindow = createMockWindow({ workspace: ctx.workspaces[0], ...overrides });
    ctx.workspaces[0]._windows.push(metaWindow);
    wm.trackWindow(ctx.display, metaWindow);
    return metaWindow;
  };

  it("is centred over the rect the render asked for", () => {
    const parent = track({ id: "parent", title: "parent" });
    wm.renderTree("test");
    const whole = parent.get_frame_rect();
    const dialog = track({
      id: "dialog",
      title: "dialog",
      transient_for: parent,
      rect: new Rectangle({
        x: whole.x + whole.width / 2 - 50,
        y: whole.y + whole.height / 2 - 50,
        width: 100,
        height: 100,
      }),
    });
    expect(wm.findNodeWindow(dialog).isFloat()).toBe(true);
    const before = dialog.get_frame_rect().x;

    // From here the apps have not committed: a move leaves the frame as it is
    parent.move_resize_frame = () => {};
    const sibling = createMockWindow({ id: "sibling", workspace: ctx.workspaces[0] });
    sibling.move_resize_frame = () => {};
    ctx.workspaces[0]._windows.push(sibling);
    wm.trackWindow(ctx.display, sibling);
    wm.renderTree("test");

    // The parent has half the monitor now, and the dialog sat over the other half
    const slot = wm.findNodeWindow(parent).renderRect;
    expect(slot.width).toBeLessThan(whole.width);
    expect(parent.get_frame_rect().width).toBe(whole.width);
    const frame = dialog.get_frame_rect();
    expect(frame.x).not.toBe(before);
    expect(frame.x).toBe(slot.x + Math.floor((slot.width - 100) / 2));
    expect(frame.y).toBe(slot.y + Math.floor((slot.height - 100) / 2));
  });
  it("is centred over where this render placed its parent dialog", () => {
    const left = track({ id: "left", title: "left" });
    const right = track({ id: "right", title: "right" });
    wm.renderTree("test");
    const dialog = (id, transientFor) =>
      track({
        id,
        title: id,
        window_type: WindowType.DIALOG,
        transient_for: transientFor,
        rect: new Rectangle({ x: 300, y: 500, width: 200, height: 100 }),
      });
    const parent = dialog("parent", left);
    const child = dialog("child", parent);
    wm.renderTree("test");

    // The parent dialog now belongs to the right tile, and its app has not
    // committed the move this render asks for
    parent.set_transient_for(right);
    let asked;
    parent.move_resize_frame = (_user, x, y) => (asked = { x, y });
    wm.renderTree("test");

    expect(asked.x).toBeGreaterThan(right.get_frame_rect().x);
    // Both are 200 by 100: centred over the parent is where it was asked to go
    expect(child.get_frame_rect()).toMatchObject(asked);
  });
});
