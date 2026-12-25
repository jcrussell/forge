import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import { Timers } from "../../../lib/shared/timers.js";

describe("Timers", () => {
  /** @type {Map<number, () => boolean>} the sources GLib holds, by id */
  let sources;
  let timers;

  beforeEach(() => {
    sources = new Map();
    let nextId = 1;
    const add = (callback) => {
      sources.set(nextId, callback);
      return nextId++;
    };
    vi.spyOn(GLib, "timeout_add").mockImplementation((_priority, _delay, callback) =>
      add(callback)
    );
    vi.spyOn(GLib, "idle_add").mockImplementation((_priority, callback) => add(callback));
    vi.spyOn(GLib.Source, "remove").mockImplementation((id) => sources.delete(id));
    timers = new Timers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Dispatch every source once the way the main loop does: a throw or a falsy return removes it. */
  function dispatch() {
    for (const [id, callback] of [...sources]) {
      if (!sources.has(id)) continue;
      let again = false;
      try {
        again = callback();
      } catch {
        // GJS logs the error and removes the source
      }
      if (!again) sources.delete(id);
    }
  }

  it("runs a timeout once and forgets its key", () => {
    const callback = vi.fn();
    timers.timeout("work", 100, callback);
    expect(timers.has("work")).toBe(true);
    expect(GLib.timeout_add).toHaveBeenCalledWith(GLib.PRIORITY_DEFAULT, 100, expect.any(Function));

    dispatch();
    dispatch();

    expect(callback).toHaveBeenCalledTimes(1);
    expect(timers.has("work")).toBe(false);
    expect(sources.size).toBe(0);
  });

  it("schedules an idle at the priority it is given", () => {
    const callback = vi.fn();
    timers.idle("work", GLib.PRIORITY_LOW, callback);
    expect(GLib.idle_add).toHaveBeenCalledWith(GLib.PRIORITY_LOW, expect.any(Function));

    dispatch();

    expect(callback).toHaveBeenCalledTimes(1);
    expect(timers.has("work")).toBe(false);
  });

  it("keeps a source that returns SOURCE_CONTINUE until it stops", () => {
    let runs = 0;
    timers.timeout("poll", 16, () => (++runs < 3 ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE));

    dispatch();
    dispatch();
    expect(timers.has("poll")).toBe(true);
    dispatch();

    expect(runs).toBe(3);
    expect(timers.has("poll")).toBe(false);
    expect(sources.size).toBe(0);
  });

  it("forgets a key whose callback throws", () => {
    timers.idle("work", GLib.PRIORITY_DEFAULT, () => {
      throw new Error("boom");
    });

    dispatch();

    expect(timers.has("work")).toBe(false);
  });

  it("counts a key as scheduled while its callback runs", () => {
    let during;
    timers.idle("work", GLib.PRIORITY_DEFAULT, () => {
      during = timers.has("work");
    });

    dispatch();

    expect(during).toBe(true);
  });

  it("keeps no key when scheduling it throws", () => {
    GLib.timeout_add.mockImplementationOnce(() => {
      throw new Error("bad interval");
    });

    expect(() => timers.timeout("work", 100, vi.fn())).toThrow();

    expect(timers.has("work")).toBe(false);
    timers.clear("work");
    expect(GLib.Source.remove).not.toHaveBeenCalled();
  });

  it("replaces a key that is scheduled again", () => {
    const first = vi.fn();
    const second = vi.fn();
    timers.timeout("work", 100, first);
    timers.timeout("work", 100, second);
    expect(sources.size).toBe(1);

    dispatch();

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("clear removes the source and is safe for an unknown key", () => {
    const callback = vi.fn();
    timers.timeout("work", 100, callback);

    timers.clear("work");
    timers.clear("never-scheduled");
    dispatch();

    expect(callback).not.toHaveBeenCalled();
    expect(timers.has("work")).toBe(false);
    expect(sources.size).toBe(0);
  });

  it("lets a repeating callback clear its own key", () => {
    let runs = 0;
    timers.timeout("poll", 16, () => {
      runs++;
      timers.clear("poll");
      return GLib.SOURCE_CONTINUE;
    });

    dispatch();
    dispatch();

    expect(runs).toBe(1);
    expect(timers.has("poll")).toBe(false);
  });

  it("keeps the new source when a callback schedules its own key again", () => {
    const second = vi.fn();
    timers.timeout("work", 100, () => {
      timers.timeout("work", 100, second);
    });

    dispatch();
    expect(timers.has("work")).toBe(true);
    dispatch();

    expect(second).toHaveBeenCalledTimes(1);
    expect(timers.has("work")).toBe(false);
  });

  it("keys per object, so one window's timer leaves another's alone", () => {
    const a = {};
    const b = {};
    const onA = vi.fn();
    const onB = vi.fn();
    timers.timeout(a, 50, onA);
    timers.timeout(b, 50, onB);

    timers.clear(a);
    dispatch();

    expect(onA).not.toHaveBeenCalled();
    expect(onB).toHaveBeenCalledTimes(1);
  });

  it("clearAll removes every source", () => {
    const callback = vi.fn();
    timers.timeout("a", 100, callback);
    timers.idle("b", GLib.PRIORITY_DEFAULT, callback);
    expect(timers.keys()).toEqual(["a", "b"]);

    timers.clearAll();
    dispatch();

    expect(callback).not.toHaveBeenCalled();
    expect(timers.keys()).toEqual([]);
    expect(sources.size).toBe(0);
  });
});
