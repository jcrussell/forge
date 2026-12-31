import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * Bug #531 hardening: a JS throw inside renderTree's idle callback (or a
 * deferred callback) left the source marked as scheduled after GJS removed the
 * throwing source. Every later renderTree() then no-oped
 * forever, so newly created windows stayed in their initial FLOAT mode —
 * "Forge can't tile".
 *
 * The default GLib mock runs idle_add synchronously (the throw would escape
 * before the source id is even assigned), so these tests swap in deferred
 * implementations and flush manually — mirroring real GJS, where the
 * callback runs after idle_add has returned.
 */
describe("Bug #531: render/timer wedge after a throwing callback", () => {
  let ctx;
  let wm;
  const realIdleAdd = GLib.idle_add;
  const realTimeoutAdd = GLib.timeout_add;
  let pending;

  beforeEach(() => {
    pending = [];
    GLib.idle_add = (priority, cb) => {
      pending.push(cb);
      return pending.length; // non-zero source id
    };
    GLib.timeout_add = (priority, interval, cb) => {
      pending.push(cb);
      return pending.length;
    };

    ctx = createWindowManagerFixture();
    wm = ctx.windowManager;
  });

  afterEach(() => {
    GLib.idle_add = realIdleAdd;
    GLib.timeout_add = realTimeoutAdd;
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  // Run all captured source callbacks like the GLib main loop would: a throw
  // removes the source (swallowed here, logged in GJS), repeat-requests requeue.
  function flush() {
    while (pending.length) {
      const cb = pending.shift();
      try {
        if (cb() === true) pending.push(cb);
      } catch (e) {
        // GJS logs and removes the source; the id is NOT reset by GLib.
      }
    }
  }

  it("a throwing render pass must not permanently disable renderTree", () => {
    vi.spyOn(wm, "processFloats").mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const renderSpy = vi.spyOn(wm.tree, "render");

    wm.renderTree("t1");
    expect(wm.timers.has("render")).toBe(true);
    flush();

    // The throwing pass must not stay scheduled, or the next render cannot schedule.
    expect(wm.timers.has("render")).toBe(false);

    wm.renderTree("t2");
    flush();
    expect(renderSpy).toHaveBeenCalled();
  });

  it("a throwing deferred callback leaves its key free and the others running", () => {
    const pointer = vi.spyOn(wm, "movePointerWith").mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const renders = vi.spyOn(wm, "renderTree");
    const a = createMockWindow({ wm_class: "A", workspace: ctx.workspaces[0] });
    wm.trackWindow(null, a);

    a.emit("focus", a);
    flush();

    expect(pointer).toHaveBeenCalledTimes(1);
    expect(renders).toHaveBeenCalledWith("window-create", true);
    expect(wm.timers.has("focus-update")).toBe(false);

    a.emit("focus", a);
    flush();
    expect(pointer).toHaveBeenCalledTimes(2);
  });
});
