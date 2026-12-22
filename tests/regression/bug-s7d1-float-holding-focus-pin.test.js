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
 * forge-s7d1: the float setter pinned a float (float-always-on-top-enabled)
 * only when it was not above. A window Forge has just focused on Wayland holds
 * Forge's 50 ms focus pin (TRANSIENT), so it is above: floated then, it was
 * left TRANSIENT, and the focus pin's timeout took it to NONE and unmade above.
 * Only a user's own pin is left alone now; the pin table takes TRANSIENT to
 * FORGE.
 */
describe("forge-s7d1: a float that holds the focus pin gets Forge's float pin", () => {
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

  it("is pinned by Forge and stays above after the focus pin's timeout", () => {
    const winB = nodeB.nodeValue;
    ctx.tree.focus(nodeA, MotionDirection.RIGHT);
    expect(peekWindowState(winB).pin).toBe(PIN.TRANSIENT);
    expect(winB.is_above()).toBe(true);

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
