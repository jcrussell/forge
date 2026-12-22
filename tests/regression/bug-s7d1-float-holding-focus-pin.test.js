import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import Meta from "gi://Meta";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { MotionDirection } from "../mocks/gnome/Meta.js";
import { peekWindowState } from "../../lib/extension/utils.js";
import { PIN } from "../../lib/extension/pin.js";

/**
 * forge-s7d1: with float-always-on-top-enabled, the float setter pins a window
 * unless the user already pinned it. A window that had just taken focus on
 * Wayland was above for a moment, read as pinned already, and ended up not on
 * top.
 */
describe("forge-s7d1: a window floated right after it takes focus gets Forge's pin", () => {
  let ctx;
  let nodeA, nodeB;
  let timeouts;

  beforeEach(() => {
    Meta.__setWayland(true);
    ctx = createWindowManagerFixture({ settings: { "float-always-on-top-enabled": true } });
    const { monitor } = getWorkspaceAndMonitor(ctx, 0, 0);
    [nodeA, nodeB] = ["AppA", "AppB"].map((wm_class) => {
      const node = ctx.tree.createNode(
        monitor.nodeValue,
        NODE_TYPES.WINDOW,
        createMockWindow({ wm_class })
      );
      node.mode = WINDOW_MODES.TILE;
      return node;
    });
    timeouts = [];
    vi.spyOn(GLib, "timeout_add").mockImplementation((_priority, _interval, callback) => {
      timeouts.push(callback);
      return 42;
    });
  });

  afterEach(() => {
    Meta.__setWayland(false);
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  it("is pinned by Forge and stays above", () => {
    const winB = nodeB.nodeValue;
    ctx.tree.focus(nodeA, MotionDirection.RIGHT);

    nodeB.float = true;
    timeouts.forEach((cb) => cb());

    expect(peekWindowState(winB).pin).toBe(PIN.FORGE);
    expect(winB.is_above()).toBe(true);
  });

  it("leaves a user's own pin alone", () => {
    const winB = nodeB.nodeValue;
    winB.make_above();

    nodeB.float = true;

    expect(peekWindowState(winB).pin).toBe(PIN.NONE);
    expect(winB.is_above()).toBe(true);
  });
});
