import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * 200 ms after a window is tracked Forge unmaximizes it and its neighbours and
 * renders. Each window has its own timer: one window's work neither waits for
 * nor replaces another's, and it goes when Forge lets the window go.
 */
describe("the work that follows a window's creation", () => {
  let ctx, wm, pending;
  const realTimeoutAdd = GLib.timeout_add;
  const realRemove = GLib.Source.remove;

  beforeEach(() => {
    let id = 0;
    pending = new Map();
    GLib.timeout_add = (_priority, _interval, cb) => {
      pending.set(++id, cb);
      return id;
    };
    GLib.Source.remove = (source) => pending.delete(source);
    ctx = createWindowManagerFixture();
    wm = ctx.windowManager;
  });

  afterEach(() => {
    GLib.timeout_add = realTimeoutAdd;
    GLib.Source.remove = realRemove;
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  /** Run what is scheduled now, once. */
  const tick = () => {
    for (const [id, cb] of [...pending]) if (cb() !== true) pending.delete(id);
  };

  const track = (wm_class) => {
    const metaWindow = createMockWindow({ wm_class, workspace: ctx.workspaces[0] });
    wm.trackWindow(null, metaWindow);
    return metaWindow;
  };

  it("runs for every window of a burst on the same tick", () => {
    const windows = ["A", "B", "C"].map(track);
    const unmaximized = vi.spyOn(wm, "_unmaximizeOnceDrawn");
    tick();
    expect(unmaximized.mock.calls.map(([w]) => w)).toEqual(windows);
  });

  it("does not run for a window unmanaged first", () => {
    const [a, b] = ["A", "B"].map(track);
    const unmaximized = vi.spyOn(wm, "_unmaximizeOnceDrawn");
    a.emit("unmanaged", a);
    while (pending.size) tick();
    expect(unmaximized.mock.calls.map(([w]) => w)).toEqual([b]);
  });

  it("does not run for a window Forge untracks first", () => {
    const [a, b] = ["A", "B"].map(track);
    const unmaximized = vi.spyOn(wm, "_unmaximizeOnceDrawn");
    wm._untrackWindow(a);
    while (pending.size) tick();
    expect(unmaximized.mock.calls.map(([w]) => w)).toEqual([b]);
  });
});
