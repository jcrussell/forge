import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createWindowManagerFixture, createMockWindow } from "../mocks/helpers/index.js";
import { Rectangle, WindowType } from "../mocks/gnome/Meta.js";

/**
 * forge-cvqa: the render placed the dialogs before the layout, in tree order.
 * A dialog was tested against the tiles where they had been, and a dialog of a
 * dialog that comes first in the tree was centred over its parent's frame
 * before the same render moved that parent: the next render moved it again.
 */
describe("a dialog whose parent the render moves", () => {
  let ctx, wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    wm = ctx.windowManager;
  });

  afterEach(() => ctx.cleanup());

  const track = (id, overrides = {}) => {
    const metaWindow = createMockWindow({
      id,
      title: id,
      workspace: ctx.workspaces[0],
      ...overrides,
    });
    ctx.workspaces[0]._windows.push(metaWindow);
    wm.trackWindow(ctx.display, metaWindow);
    return metaWindow;
  };
  const dialog = (id, x, y) =>
    track(id, {
      window_type: WindowType.DIALOG,
      rect: new Rectangle({ x, y, width: 200, height: 100 }),
    });
  const centre = (metaWindow) => {
    const frame = metaWindow.get_frame_rect();
    return [frame.x + frame.width / 2, frame.y + frame.height / 2];
  };

  it("follows its parent in the same render", () => {
    const left = track("left");
    const right = track("right");
    wm.renderTree("test");
    // The child comes first in the tree; both sit over the left tile
    const child = dialog("child", 300, 500);
    const parent = dialog("parent", 300, 500);
    child.set_transient_for(parent);
    parent.set_transient_for(left);
    wm.renderTree("test");
    expect(centre(child)).toEqual(centre(parent));

    // The parent dialog now belongs to the right tile
    parent.set_transient_for(right);
    wm.renderTree("test");

    expect(centre(parent)).toEqual(centre(right));
    expect(centre(child)).toEqual(centre(parent));
  });

  it("is placed where this render put the tiles", () => {
    const parent = track("parent");
    wm.renderTree("test");
    const whole = parent.get_frame_rect();
    // Over the right half of its parent, which a new tile takes
    const child = dialog("child", whole.x + (whole.width * 3) / 4 - 100, 500);
    child.set_transient_for(parent);
    wm.renderTree("test");
    const before = child.get_frame_rect().x;

    track("sibling");
    wm.renderTree("test");

    expect(child.get_frame_rect().x).not.toBe(before);
    expect(centre(child)).toEqual(centre(parent));
  });
});
