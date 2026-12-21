import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { takeLoggedErrors } from "../mocks/helpers/logError.js";

/**
 * forge-jl8w: trackWindow asks for the auto split of the focused window before
 * it creates the new window's node. A Split that threw left trackWindow there,
 * so the new window was never tracked.
 */
describe("a throwing auto-split", () => {
  let ctx;
  const wm = () => ctx.windowManager;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "auto-split-enabled": true } });
    wm().renderTree = vi.fn();
    wm().queueEvent = vi.fn();
    wm().postProcessWindow = vi.fn();
  });

  afterEach(() => ctx.cleanup());

  it("is logged by name and the new window is still tracked", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    const focused = createMockWindow({ wm_class: "A", id: 1, allows_resize: true });
    ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, focused).mode = WINDOW_MODES.TILE;
    ctx.display.get_focus_window.mockReturnValue(focused);
    vi.spyOn(wm()._commandHandler, "execute").mockImplementation(() => {
      throw new Error("boom");
    });
    const added = createMockWindow({ wm_class: "B", id: 2, allows_resize: true });

    wm().trackWindow(ctx.display, added);

    expect(ctx.tree.findNode(added)).toBeTruthy();
    expect(takeLoggedErrors().map(({ message }) => message)).toEqual(["Forge: command Split"]);
  });
});
