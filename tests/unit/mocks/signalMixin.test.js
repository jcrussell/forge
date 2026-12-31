import { describe, it, expect, vi } from "vitest";
import Gio from "gi://Gio";
import St from "gi://St";
import Clutter from "gi://Clutter";
import GObject from "gi://GObject";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { addSignalSupport, withSignals, JS_EMITTER } from "../../mocks/helpers/signalMixin.js";
import { installGnomeGlobals } from "../../mocks/helpers/globalSetup.js";
import { createMockWindow } from "../../mocks/helpers/mockWindow.js";
import { finalizeWindow, FINALIZED_WINDOW_ERROR } from "../../mocks/helpers/finalizeWindow.js";

/**
 * The mock connectObject/disconnectObject must behave like gnome-shell's
 * misc/signalTracker.js, or a test of production cleanup proves nothing.
 */
describe("signalMixin connectObject/disconnectObject", () => {
  it("tracks every signal/handler pair under the owner", () => {
    const settings = new Gio.Settings("x");
    const owner = {};
    const a = vi.fn();
    const b = vi.fn();
    settings.connectObject("changed::a", a, "changed::b", b, owner);

    settings.emit("changed::a");
    settings.emit("changed::b");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    settings.disconnectObject(owner);
    expect(settings.getHandlerCount("changed::a")).toBe(0);
    expect(settings.getHandlerCount("changed::b")).toBe(0);
  });

  it("disconnects only the given owner's handlers", () => {
    const settings = new Gio.Settings("x");
    const mine = {};
    const theirs = {};
    settings.connectObject("changed", () => {}, mine);
    settings.connectObject("changed", () => {}, theirs);

    settings.disconnectObject(mine);
    expect(settings.getHandlerCount("changed")).toBe(1);
  });

  it("skips a numeric flags argument after a handler", () => {
    const settings = new Gio.Settings("x");
    const owner = {};
    settings.connectObject(
      "changed::a",
      () => {},
      1,
      "changed::b",
      () => {},
      owner
    );
    expect(settings.getHandlerCount("changed::a")).toBe(1);
    expect(settings.getHandlerCount("changed::b")).toBe(1);

    settings.disconnectObject(owner);
    expect(settings.getHandlerCount("changed::a")).toBe(0);
    expect(settings.getHandlerCount("changed::b")).toBe(0);
  });

  it("tracks a call without an owner under globalThis", () => {
    const settings = new Gio.Settings("x");
    settings.connectObject("changed", () => {});
    settings.disconnectObject({});
    expect(settings.getHandlerCount("changed")).toBe(1);

    settings.disconnectObject(globalThis);
    expect(settings.getHandlerCount("changed")).toBe(0);
  });

  it("untracks when an actor owner is destroyed", () => {
    const settings = new Gio.Settings("x");
    const owner = new St.Widget();
    settings.connectObject("changed", () => {}, owner);
    expect(owner.getHandlerCount("destroy")).toBe(1);

    owner.destroy();
    expect(settings.getHandlerCount("changed")).toBe(0);
    expect(owner.getHandlerCount("destroy")).toBe(0);
  });

  it("untracks every owner when an actor emitter is destroyed", () => {
    const emitter = new St.Widget();
    emitter.connectObject("key-press-event", () => {}, {});
    emitter.connectObject("key-press-event", () => {}, {});
    expect(emitter.getHandlerCount("destroy")).toBe(1);

    emitter.destroy();
    expect(emitter.getHandlerCount("key-press-event")).toBe(0);
    expect(emitter.getHandlerCount("destroy")).toBe(0);
  });

  it("never untracks a non-actor owner or emitter on its own", () => {
    const win = createMockWindow();
    const owner = { destroy() {} };
    win.connectObject("unmanaged", () => {}, owner);
    owner.destroy();
    expect(win.getHandlerCount("unmanaged")).toBe(1);
  });

  it("calls the emitter's disconnect, so a finalized window still throws", () => {
    const win = createMockWindow();
    const owner = new St.Widget();
    win.connectObject("unmanaged", () => {}, owner);
    finalizeWindow(win);
    expect(() => owner.destroy()).toThrow(FINALIZED_WINDOW_ERROR);
  });

  it("is grafted onto plain mocks and the Main objects", () => {
    const display = addSignalSupport({}, "Meta.Display");
    const owner = {};
    display.connectObject("window-created", () => {}, owner);
    display.disconnectObject(owner);
    expect(display.getHandlerCount("window-created")).toBe(0);

    for (const [emitter, signal] of [
      [Main.overview, "showing"],
      [Main.layoutManager, "monitors-changed"],
      [Main.sessionMode, "updated"],
    ]) {
      emitter.connectObject(signal, () => {}, owner);
      expect(emitter.getHandlerCount(signal)).toBe(1);
      emitter.disconnectObject(owner);
      expect(emitter.getHandlerCount(signal)).toBe(0);
    }
  });
});

/**
 * GObject throws for a signal the class does not have. A mock that takes any
 * name lets a handler connected to the wrong object pass every unit test and
 * throw (or never run) in the shell.
 */
describe("a mock has only its kind's signals", () => {
  it("throws on connect, connectObject and emit for a name the kind lacks", () => {
    const { display } = installGnomeGlobals();
    // monitors-changed is Main.layoutManager's, not Meta.Display's
    const error = "No signal 'monitors-changed' on object 'Meta.Display'";
    expect(() => display.connect("monitors-changed", () => {})).toThrow(error);
    expect(() => display.connectObject("monitors-changed", () => {}, {})).toThrow(error);
    expect(() => display.emit("monitors-changed", display)).toThrow(error);
    expect(() => Main.layoutManager.connect("monitors-changed", () => {})).not.toThrow();
  });

  it("covers the mock classes and the objects installGnomeGlobals builds", () => {
    const { workspaceManager, workspaces } = installGnomeGlobals();
    for (const emitter of [
      global.display,
      workspaceManager,
      workspaces[0],
      global.window_manager,
      createMockWindow(),
      new Gio.Settings("x"),
      new St.Widget(),
      new St.Button(),
      new Clutter.Actor(),
      Main.layoutManager,
    ]) {
      expect(() => emitter.connect("no-such-signal", () => {})).toThrow(/No signal/);
    }
  });

  it("takes a listed notify::<property> only", () => {
    const win = createMockWindow();
    expect(() => win.connect("notify::title", () => {})).not.toThrow();
    expect(() => win.connect("notify::titel", () => {})).toThrow(/No signal 'notify::titel'/);
  });

  it("takes any detail on a detailed signal", () => {
    const settings = new Gio.Settings("x");
    expect(() => settings.connect("changed", () => {})).not.toThrow();
    expect(() => settings.connect("changed::any-key", () => {})).not.toThrow();
    // clicked is not detailed
    expect(() => new St.Button().connect("clicked::left", () => {})).toThrow(/No signal/);
  });

  it("gives a subclass its parent's signals and those it is registered with", () => {
    class Switch extends St.Widget {
      static {
        GObject.registerClass({ Signals: { toggled: {} } }, this);
      }
    }
    const item = new Switch();
    expect(() => item.connect("toggled", () => {})).not.toThrow();
    expect(() => item.connect("destroy", () => {})).not.toThrow();
    expect(() => new St.Widget().connect("toggled", () => {})).toThrow(/No signal/);
  });

  it("takes any name on a JS EventEmitter", () => {
    expect(() => Main.overview.connect("anything", () => {})).not.toThrow();
    expect(() => addSignalSupport({}, JS_EMITTER).emit("anything")).not.toThrow();
  });

  it("refuses a mock with no kind or a kind that has no signal list", () => {
    expect(() => addSignalSupport({})).toThrow(/needs a kind/);
    expect(() => addSignalSupport({}, "Meta.Dispaly")).toThrow(/needs a kind/);
    expect(() => withSignals(class {}, {})).toThrow(/needs a kind/);
  });
});

describe("a GObject subclass written in JS has the signals it declares", () => {
  class Plain extends GObject.Object {
    static {
      GObject.registerClass(this);
    }
  }
  class Emitter extends GObject.Object {
    static {
      GObject.registerClass({ Signals: { "window-added": {} } }, this);
    }
  }
  class Child extends Emitter {
    static {
      GObject.registerClass({ Signals: { more: {} } }, this);
    }
  }

  it("throws on connect and emit for an undeclared signal", () => {
    for (const obj of [new Plain(), new Emitter()]) {
      expect(() => obj.connect("window-removed", () => {})).toThrow(
        `No signal 'window-removed' on object '${obj.constructor.name}'`
      );
      expect(() => obj.emit("window-removed")).toThrow(/No signal 'window-removed'/);
    }
  });

  it("connects and emits a declared signal, an inherited one and notify", () => {
    const child = new Child();
    const seen = [];
    for (const signal of ["window-added", "more", "notify::anything"]) {
      child.connect(signal, (arg) => seen.push([signal, arg]));
      child.emit(signal, 7);
    }
    expect(seen).toEqual([
      ["window-added", 7],
      ["more", 7],
      ["notify::anything", 7],
    ]);
  });
});
