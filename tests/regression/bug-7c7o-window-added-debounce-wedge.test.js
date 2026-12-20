import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import { WorkspaceManager } from "../../lib/extension/workspace.js";
import { createMockWindow, installGnomeGlobals } from "../mocks/helpers/index.js";
import { Timers } from "../../lib/shared/timers.js";

/**
 * forge-7c7o: a window destroyed (and its GObject wrapper finalized) within the
 * window-added 200ms debounce throws on `metaWindow.get_monitor()`. The debounce
 * must still end, or its "already scheduled" guard suppresses every later
 * window-added reconcile for the session.
 *
 * Each queued window is isolated (forge-wqlx), so a finalized one is logged and
 * skipped instead of propagating out of the callback.
 */
describe("forge-7c7o: window-added debounce survives a finalized window", () => {
  let ctx;
  let workspaceManager;
  let extWm;
  let workspace;
  let timeouts;

  beforeEach(() => {
    ctx = installGnomeGlobals();
    workspace = ctx.workspaces[0];
    extWm = {
      updateMetaWorkspaceMonitor: vi.fn(),
      timers: new Timers(),
    };
    workspaceManager = new WorkspaceManager({}, extWm);

    timeouts = [];
    vi.spyOn(GLib, "timeout_add").mockImplementation((priority, interval, callback) => {
      timeouts.push(callback);
      return timeouts.length; // distinct non-zero IDs
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  it("ends the debounce even when the captured window throws", () => {
    workspaceManager.bindWorkspaceSignals(workspace);

    const deadWindow = createMockWindow({ wm_class: "ShortLived" });
    deadWindow.get_monitor = vi.fn(() => {
      throw new Error("Object 0xdead has been already deallocated");
    });

    workspace.emit("window-added", workspace, deadWindow);
    expect(extWm.timers.has("window-added")).toBe(true);

    // The debounce fires after the window was finalized: the per-window guard
    // swallows the throw (forge-wqlx) and the debounce still ends, so the path
    // can never wedge.
    expect(() => timeouts[0]()).not.toThrow();
    expect(extWm.timers.has("window-added")).toBe(false);

    // A later window-added must schedule a fresh debounce and reach the
    // reconcile — this is what the wedge silently suppressed.
    const liveWindow = createMockWindow({ wm_class: "App" });
    workspace.emit("window-added", workspace, liveWindow);
    expect(extWm.timers.has("window-added")).toBe(true);

    timeouts[1]();
    expect(extWm.updateMetaWorkspaceMonitor).toHaveBeenCalledWith(
      "window-added",
      liveWindow.get_monitor(),
      liveWindow
    );
    expect(extWm.timers.has("window-added")).toBe(false);
  });
});
