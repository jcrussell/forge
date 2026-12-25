import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  captureTimeouts,
  createMockWindow,
  createWindowManagerFixture,
} from "../mocks/helpers/index.js";

/**
 * Bug forge-2hbi: a burst of focus changes (held Super+J/K autorepeats ~30/s)
 * replayed every "focus-update", and a new window's "window-first-frame" waited
 * behind the whole backlog.
 *
 * focus-update and raise-float read live state, so the one scheduled covers the
 * repeats, and window-first-frame renders straight away.
 */
describe("Bug forge-2hbi: a burst of focus changes runs focus-update once", () => {
  let ctx, wm;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    wm = ctx.windowManager;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.cleanup();
  });

  /** Track a window; returns it with its actor's "first-frame" handler. */
  function trackWindow(wm_class) {
    const metaWindow = createMockWindow({ wm_class, workspace: ctx.workspaces[0] });
    let firstFrame;
    vi.spyOn(metaWindow.get_compositor_private(), "connect").mockImplementation((signal, cb) => {
      if (signal === "first-frame") firstFrame = cb;
      return 1;
    });
    // The window-created path: track, holding move() back until the first frame.
    wm._awaitFirstFrame(metaWindow, () => wm.trackWindow(null, metaWindow));
    return { metaWindow, firstFrame };
  }

  it("the one scheduled covers the repeats, and does not wait for them to stop", () => {
    const { metaWindow: a } = trackWindow("A");
    const timeout = vi.spyOn(wm.timers, "timeout");

    for (let i = 0; i < 30; i++) a.emit("focus", a);

    expect(timeout.mock.calls.filter(([key]) => key === "focus-update")).toHaveLength(1);
  });

  it("a focus change caused by focus-update schedules another", () => {
    const { metaWindow: a } = trackWindow("A");
    const timeout = vi.spyOn(wm.timers, "timeout");
    a.emit("focus", a);
    const [, , focusUpdate] = timeout.mock.calls.find(([key]) => key === "focus-update");
    vi.spyOn(wm, "movePointerWith").mockImplementationOnce(() => a.emit("focus", a));

    focusUpdate();

    expect(wm.timers.has("focus-update")).toBe(true);
    expect(timeout.mock.calls.filter(([key]) => key === "focus-update")).toHaveLength(2);
  });

  it("renders each window's first frame without waiting behind the burst", () => {
    const { metaWindow: a, firstFrame: aFirstFrame } = trackWindow("A");
    const { firstFrame: bFirstFrame } = trackWindow("B");
    captureTimeouts(wm);
    const renders = vi.spyOn(wm, "renderTree");

    for (let i = 0; i < 30; i++) a.emit("focus", a);
    aFirstFrame();
    bFirstFrame();

    const fromFirstFrame = renders.mock.calls.filter(([from]) => from === "window-first-frame");
    expect(fromFirstFrame).toHaveLength(2);
  });
});
