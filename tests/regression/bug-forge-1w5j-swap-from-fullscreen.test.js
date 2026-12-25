import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { Rectangle } from "../mocks/gnome/Meta.js";

/**
 * forge-1w5j: swapPairs sent the partner of a fullscreen window to that window's
 * frame, the whole monitor. On GNOME 45-48 under Wayland a partner as wide as the
 * slot it then got kept the monitor's size.
 */
describe("forge-1w5j: a swap with a fullscreen window", () => {
  let ctx, monitor, fullscreen, partner;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    monitor = getWorkspaceAndMonitor(ctx).monitor;
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    monitor.rect = { x: 0, y: 0, width: 1920, height: 1080 };
    [fullscreen, partner] = [0, 960].map((x) => {
      const metaWindow = createMockWindow({
        rect: new Rectangle({ x, y: 0, width: 960, height: 1080 }),
        workspace: ctx.workspaces[0],
      });
      const node = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, metaWindow);
      node.mode = WINDOW_MODES.TILE;
      node.renderRect = { x, y: 0, width: 960, height: 1080 };
      return node;
    });
    fullscreen.nodeValue.is_fullscreen = () => true;
    fullscreen.nodeValue.get_frame_rect = () =>
      new Rectangle({ x: 0, y: 0, width: 1920, height: 1080 });
  });

  afterEach(() => ctx.cleanup());

  it.each([
    ["from it", () => [fullscreen, partner]],
    ["onto it", () => [partner, fullscreen]],
  ])("%s gives the other window its slot, not the monitor", (_name, pair) => {
    ctx.tree.swapPairs(...pair());

    expect(monitor.childNodes).toEqual([partner, fullscreen]);
    const { x, width } = partner.nodeValue.get_frame_rect();
    expect({ x, width }).toEqual({ x: 0, width: 960 });
  });
});
