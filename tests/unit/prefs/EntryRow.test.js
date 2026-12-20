import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";

// Just enough of a GTK widget for EntryRow: signals, text that emits "changed",
// and the calls its constructor and save() make.
const { Widget } = vi.hoisted(() => {
  class Widget {
    _handlers = new Map();
    _text = "";
    connect(name, handler) {
      this._handlers.set(name, handler);
      return this._handlers.size;
    }
    emit(name) {
      this._handlers.get(name)?.();
    }
    get_text() {
      return this._text;
    }
    set_text(text) {
      this._text = text;
      this.emit("changed");
    }
    get_root() {
      return null;
    }
    add_suffix() {}
    add_css_class() {}
    remove_css_class() {}
    set_tooltip_text() {}
    vfunc_unroot() {}
  }
  return { Widget };
});

vi.mock("gi://Adw", () => ({
  default: { EntryRow: Widget, ActionRow: Widget, PreferencesPage: Widget },
}));
vi.mock("gi://Gtk", () => ({
  default: { Button: Widget, Align: { CENTER: 3 }, Orientation: { HORIZONTAL: 0 } },
}));
vi.mock("gi://Gdk", () => ({ default: {} }));
vi.mock("resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js", () => ({
  gettext: (s) => s,
}));

const { EntryRow } = await import("../../../lib/prefs/widgets.js");

describe("EntryRow debounced save", () => {
  let settings;
  let pending;

  beforeEach(() => {
    settings = {
      values: { "some-key": "" },
      get_string(key) {
        return this.values[key];
      },
      set_string: vi.fn(function (key, value) {
        this.values[key] = value;
      }),
      connect: vi.fn(() => 1),
      disconnect: vi.fn(),
    };
    pending = [];
    vi.spyOn(GLib, "timeout_add").mockImplementation((_priority, _delay, callback) => {
      pending.push(callback);
      return 42;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("saves an edit once the debounce fires", () => {
    const row = new EntryRow({ title: "Key", settings, bind: "some-key" });

    row.set_text("value");
    pending.at(-1)();

    expect(settings.set_string).toHaveBeenCalledWith("some-key", "value");
  });

  // forge-3qj3: the save must not fire on a finalized widget after the prefs window closes
  it("removes a pending save when the row is unrooted", () => {
    const removeSpy = vi.spyOn(GLib.Source, "remove");
    const row = new EntryRow({ title: "Key", settings, bind: "some-key" });

    row.set_text("value");
    row.vfunc_unroot();

    expect(removeSpy).toHaveBeenCalledWith(42);
  });
});
