// Register global mocks before tests run
import { vi } from "vitest";
import * as GnomeMocks from "./mocks/gnome/index.js";

// Mock the gi:// import scheme used by GNOME Shell ESM
// The extension uses: import Meta from "gi://Meta"
vi.mock("gi://Meta", () => GnomeMocks.Meta);
vi.mock("gi://Gio", () => GnomeMocks.Gio);
vi.mock("gi://GLib", () => GnomeMocks.GLib);
vi.mock("gi://Shell", () => GnomeMocks.Shell);
vi.mock("gi://St", () => GnomeMocks.St);
vi.mock("gi://Clutter", () => GnomeMocks.Clutter);
vi.mock("gi://GObject", () => GnomeMocks.GObject);
vi.mock("gi://Mtk", () => GnomeMocks.Mtk);

// Create shared mock objects that tests can modify
// Using vi.hoisted() ensures these are created before mocks and are mutable.
// Main.overview, Main.layoutManager and Main.sessionMode are JS EventEmitters in
// the shell, so they get connect/emit and connectObject/disconnectObject.
const { mockOverview, mockLayoutManager, mockSessionMode, mockWm, mockPanel } = await vi.hoisted(
  async () => {
    const { addSignalSupport, JS_EMITTER } = await import("./mocks/helpers/signalMixin.js");
    return {
      mockOverview: addSignalSupport({ visible: false }, JS_EMITTER),
      mockLayoutManager: addSignalSupport({}, "LayoutManager"),
      mockSessionMode: addSignalSupport({ isLocked: false }, JS_EMITTER),
      mockWm: {
        addKeybinding: () => {},
        removeKeybinding: () => {},
        allowKeybinding: () => {},
      },
      mockPanel: {
        statusArea: {
          quickSettings: {
            addExternalIndicator: () => {},
          },
        },
      },
    };
  }
);

// Mock GNOME Shell resources
vi.mock("resource:///org/gnome/shell/misc/config.js", () => ({
  PACKAGE_VERSION: "47.0",
}));

vi.mock("resource:///org/gnome/shell/extensions/extension.js", () => ({
  Extension: class Extension {
    constructor() {
      this.metadata = {};
      this.dir = { get_path: () => "/mock/path" };
    }
    getSettings() {
      return GnomeMocks.Gio.Settings.new();
    }
  },
  gettext: (str) => str,
}));

vi.mock("resource:///org/gnome/shell/ui/main.js", () => ({
  overview: mockOverview,
  layoutManager: mockLayoutManager,
  wm: mockWm,
  panel: mockPanel,
  notify: vi.fn(),
  modalCount: 0,
  sessionMode: mockSessionMode,
}));

// Also set global.Main to use the same overview object reference
global.Main = {
  overview: mockOverview,
  wm: mockWm,
  panel: mockPanel,
  notify: () => {},
};

// Mock Extension class for extension.js
global.Extension = class Extension {
  constructor() {
    this.metadata = {};
    this.dir = { get_path: () => "/mock/path" };
  }
  getSettings() {
    return GnomeMocks.Gio.Settings.new();
  }
};

// Mock global.window_group for GNOME Shell
global.window_group = {
  _children: [],
  contains: function (child) {
    return this._children.includes(child);
  },
  add_child: function (child) {
    if (!this._children.includes(child)) {
      this._children.push(child);
    }
  },
  remove_child: function (child) {
    const index = this._children.indexOf(child);
    if (index !== -1) {
      this._children.splice(index, 1);
    }
  },
};

// Mock global.stage for GNOME Shell
global.stage = {
  get_width: () => 1920,
  get_height: () => 1080,
};
