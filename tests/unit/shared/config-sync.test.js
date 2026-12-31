import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import GLib from "gi://GLib";
import { ConfigSync } from "../../../lib/shared/config-sync.js";
import { userValueApi } from "../../mocks/helpers/settingsUserValues.js";

/**
 * ConfigSync behavioral tests
 *
 * Tests that settings round-trip correctly between GSettings and JSON config,
 * internal keys are excluded from exports, debounce batches rapid changes,
 * and destroy properly cleans up.
 */
describe("ConfigSync", () => {
  let configSync;
  let settings;
  let kbdSettings;
  let configMgr;

  /**
   * Creates a mock GSettings object that tracks GVariant types alongside values.
   * Each value is stored as { type, value } so get_value().get_type_string() works.
   * `defaults` are the schema defaults: what a getter returns for an unset key.
   */
  function createTypedSettings(defaults = {}, ranges = {}) {
    const store = new Map();
    const signals = {};

    const obj = {
      get_value: (key) => {
        const entry = store.get(key);
        if (!entry) {
          return { get_type_string: () => "s" };
        }
        return { get_type_string: () => entry.type };
      },
      get_boolean: (key) => store.get(key)?.value ?? defaults[key] ?? false,
      set_boolean: (key, value) => {
        store.set(key, { type: "b", value });
      },
      get_uint: (key) => store.get(key)?.value ?? defaults[key] ?? 0,
      set_uint: (key, value) => {
        const [min, max] = ranges[key] ?? [0, Infinity];
        if (value >= min && value <= max) store.set(key, { type: "u", value });
      },
      get_uint64: (key) => store.get(key)?.value ?? defaults[key] ?? 0,
      set_uint64: (key, value) => {
        store.set(key, { type: "u", value });
      },
      get_int: (key) => store.get(key)?.value ?? defaults[key] ?? 0,
      set_int: (key, value) => {
        store.set(key, { type: "i", value });
      },
      get_string: (key) => store.get(key)?.value ?? defaults[key] ?? "",
      set_string: (key, value) => {
        store.set(key, { type: "s", value });
      },
      get_double: (key) => store.get(key)?.value ?? defaults[key] ?? 0.0,
      set_double: (key, value) => {
        store.set(key, { type: "d", value });
      },
      get_strv: (key) => store.get(key)?.value ?? defaults[key] ?? [],
      set_strv: (key, value) => {
        store.set(key, { type: "as", value });
      },
      connect: (signal, callback) => {
        if (!signals[signal]) signals[signal] = [];
        const id = Math.floor(Math.random() * 100000) + 1;
        signals[signal].push({ id, callback });
        return id;
      },
      disconnect: (id) => {
        for (const signal in signals) {
          signals[signal] = signals[signal].filter((s) => s.id !== id);
        }
      },
      _emit: (signal, ...args) => {
        if (signals[signal]) {
          signals[signal].forEach((s) => s.callback(obj, ...args));
        }
      },
      ...userValueApi({
        read: (k) => store.get(k)?.value,
        remove: (k) => store.delete(k),
        defaults,
        ranges,
      }),
      _store: store,
      _signals: signals,
    };

    return obj;
  }

  /**
   * Creates a mock ConfigManager that stores settings/keybindings props in memory.
   */
  function createMockConfigMgr() {
    return {
      extensionPath: "/mock/extension/path",
      hasPortableConfig: () => false,
      _settingsProps: null,
      _keybindingsProps: null,
      // Simulated on-disk mtimes (forge-nn0m). Our writes bump them; a test can
      // bump them directly to simulate an out-of-band writer (prefs / hand edit).
      _mtimes: { settings: 0, keybindings: 0 },
      getConfigMtime(name) {
        return this._mtimes[name];
      },
      get settingsProps() {
        return this._settingsProps;
      },
      set settingsProps(props) {
        this._settingsProps = props;
        this._mtimes.settings += 1;
      },
      get keybindingsProps() {
        return this._keybindingsProps;
      },
      set keybindingsProps(props) {
        this._keybindingsProps = props;
        this._mtimes.keybindings += 1;
      },
      // forge-1n2v: method form returns the write result (real ConfigManager does
      // too). Defaults to success; a test can override to simulate a failed write.
      saveSettingsProps(props) {
        this.settingsProps = props;
        return true;
      },
      saveKeybindingsProps(props) {
        this.keybindingsProps = props;
        return true;
      },
    };
  }

  /**
   * Wraps createTypedSettings so that set_* DEFERS its "changed" emission until
   * _drain() is called — faithful to real dconf, which delivers "changed" on a
   * later main-loop turn rather than synchronously inside set_*. A synchronous
   * stub would mask the forge-3t3a timing bug.
   */
  function createEmittingSettings() {
    const obj = createTypedSettings();
    const pending = [];
    for (const name of [
      "set_boolean",
      "set_uint",
      "set_uint64",
      "set_int",
      "set_string",
      "set_double",
      "set_strv",
    ]) {
      const orig = obj[name];
      obj[name] = (key, value) => {
        orig(key, value);
        pending.push(key);
      };
    }
    obj._drain = () => {
      const queued = pending.splice(0);
      for (const key of queued) obj._emit("changed", key);
    };
    return obj;
  }

  beforeEach(() => {
    settings = createTypedSettings();
    kbdSettings = createTypedSettings();
    configMgr = createMockConfigMgr();

    configSync = new ConfigSync({
      configMgr,
      settings,
      kbdSettings,
    });
  });

  afterEach(() => {
    configSync.destroy();
  });

  describe("settings round-trip by type", () => {
    it("should round-trip boolean, uint, int, string, and strv settings", () => {
      // Set values of each GVariant type
      settings.set_boolean("tiling-mode-enabled", true);
      settings.set_uint("window-gap-size", 8);
      settings.set_int("window-margin-top", 5);
      settings.set_string("default-window-layout", "stacked");
      settings.set_uint("focus-border-radius", 12);
      settings.set_strv("workspace-skip-tile", ["1", "3"]);

      // Export to config manager
      configSync.exportSettings();
      expect(configMgr.settingsProps).not.toBeNull();
      expect(configMgr.settingsProps.$comment).toContain("docs/user/config.md");

      // Modify all settings to different values
      settings.set_boolean("tiling-mode-enabled", false);
      settings.set_uint("window-gap-size", 0);
      settings.set_int("window-margin-top", 0);
      settings.set_string("default-window-layout", "split");
      settings.set_uint("focus-border-radius", 0);
      settings.set_strv("workspace-skip-tile", []);

      // Import from exported config
      configSync.importSettings();

      // Verify all values round-tripped correctly
      expect(settings.get_boolean("tiling-mode-enabled")).toBe(true);
      expect(settings.get_uint("window-gap-size")).toBe(8);
      expect(settings.get_int("window-margin-top")).toBe(5);
      expect(settings.get_string("default-window-layout")).toBe("stacked");
      expect(settings.get_uint("focus-border-radius")).toBe(12);
      expect(settings.get_strv("workspace-skip-tile")).toEqual(["1", "3"]);
    });
  });

  describe("internal keys are not exported", () => {
    it("should not include internal tracking keys in exported settings", () => {
      // Set some internal keys that ConfigSync should never export
      settings.set_boolean("config-file-sync-enabled", true);
      settings.set_uint("config-last-import", 123);
      settings.set_uint("config-last-export", 456);
      settings.set_boolean("css-updated", true);
      settings.set_string("css-last-update", "2024-01-01");
      settings.set_string("window-overrides-reload-trigger", "trigger");
      settings.set_string("gnome-overrides-snapshot", '{"org.gnome.mutter::edge-tiling":true}');

      configSync.exportSettings();

      const exported = configMgr.settingsProps;
      // Gather all exported keys across all categories
      const allExportedKeys = [];
      for (const category of ["behavior", "appearance", "workspaces", "development", "other"]) {
        if (exported[category]) {
          allExportedKeys.push(...Object.keys(exported[category]));
        }
      }

      expect(allExportedKeys).not.toContain("config-last-import");
      expect(allExportedKeys).not.toContain("config-last-export");
      expect(allExportedKeys).not.toContain("config-file-sync-enabled");
      expect(allExportedKeys).not.toContain("css-updated");
      expect(allExportedKeys).not.toContain("css-last-update");
      expect(allExportedKeys).not.toContain("window-overrides-reload-trigger");
      expect(allExportedKeys).not.toContain("gnome-overrides-snapshot");
    });

    // forge-7t96: enable()/disable() write the GNOME overrides snapshot; that
    // must not schedule an auto-export of the portable config.
    it("a gnome-overrides-snapshot change does not schedule an export", () => {
      configMgr.hasPortableConfig = () => true;
      configSync.configFilesLoaded = true;
      configSync._connectSettingsSignals();
      const timeoutSpy = vi.spyOn(GLib, "timeout_add").mockImplementation(() => 42);

      settings._emit("changed", "gnome-overrides-snapshot");

      expect(timeoutSpy).not.toHaveBeenCalled();
      timeoutSpy.mockRestore();
    });
  });

  describe("rapid changes produce one export", () => {
    it("should debounce rapid settings changes into a single export", () => {
      configMgr.hasPortableConfig = () => true; // files exist, so export is allowed
      configSync.configFilesLoaded = true;
      configSync._connectSettingsSignals();

      // Capture the last timeout callback
      let lastCallback = null;
      const timeoutSpy = vi.spyOn(GLib, "timeout_add").mockImplementation((priority, delay, cb) => {
        lastCallback = cb;
        return 42;
      });

      // Trigger multiple rapid changes via settings signals
      settings._emit("changed", "tiling-mode-enabled");
      settings._emit("changed", "window-gap-size");
      settings._emit("changed", "focus-border-toggle");

      // No export should have occurred yet (debounced)
      expect(configMgr.settingsProps).toBeNull();

      // Fire the debounced callback
      lastCallback();

      // Now exactly one export should have happened
      expect(configMgr.settingsProps).not.toBeNull();
      expect(configMgr.keybindingsProps).not.toBeNull();

      timeoutSpy.mockRestore();
    });
  });

  describe("auto-export skips out-of-band writes (forge-nn0m, forge-f17f)", () => {
    // Spy on the per-file exporters to see which files a debounced auto-export
    // actually wrote.
    function captureDebounce() {
      let cb = null;
      vi.spyOn(GLib, "timeout_add").mockImplementation((priority, delay, fn) => {
        cb = fn;
        return 123;
      });
      return () => cb && cb();
    }

    function autoExportAfterChange(key = "tiling-mode-enabled") {
      const settingsSpy = vi.spyOn(configSync, "exportSettings");
      const keybindingsSpy = vi.spyOn(configSync, "exportKeybindings");
      const fire = captureDebounce();
      settings._emit("changed", key);
      fire();
      const written = {
        settings: settingsSpy.mock.calls.length,
        keybindings: keybindingsSpy.mock.calls.length,
      };
      settingsSpy.mockRestore();
      keybindingsSpy.mockRestore();
      return written;
    }

    beforeEach(() => {
      configMgr.hasPortableConfig = () => true;
      configSync.configFilesLoaded = true;
      configSync._connectSettingsSignals();
      // Establish our baseline with one (user-initiated) export.
      configSync.exportAll();
    });

    it("skips settings.json when it was written out of band", () => {
      // Another writer (prefs Export or a hand edit) touched settings.json after
      // our export — its mtime now differs from our last-written baseline.
      configMgr._mtimes.settings += 100;

      expect(autoExportAfterChange().settings).toBe(0);
    });

    it("exports both files when neither changed since our last write", () => {
      expect(autoExportAfterChange()).toEqual({ settings: 1, keybindings: 1 });
    });

    it("skips keybindings.json when it was written out of band", () => {
      configMgr._mtimes.keybindings += 100;

      expect(autoExportAfterChange().keybindings).toBe(0);
    });

    it("still exports settings.json when only keybindings.json was hand-edited (forge-f17f)", () => {
      configMgr._mtimes.keybindings += 100;

      expect(autoExportAfterChange()).toEqual({ settings: 1, keybindings: 0 });
    });

    it("persists only the written file as synced, so startup imports the skipped one (forge-89yf)", () => {
      configMgr._mtimes.settings += 100;

      autoExportAfterChange();

      const synced = JSON.parse(settings.get_string("config-sync-mtimes"));
      expect(synced.settings).not.toBe(configMgr._mtimes.settings);
      expect(synced.keybindings).toBe(configMgr._mtimes.keybindings);
    });

    it("does not persist a file as synced when its export fails (forge-89yf)", () => {
      // A hand edit is skipped once, then the next export of that file fails:
      // startup must still import the hand edit.
      configMgr._mtimes.keybindings += 100;
      autoExportAfterChange();
      configMgr.saveKeybindingsProps = () => false;

      autoExportAfterChange("window-gap-size");

      expect(configSync._fileChangedSinceSync("keybindings")).toBe(true);
    });

    it("resumes auto-export on the NEXT change after a skip (no permanent latch)", () => {
      // External write → first debounced export skips it (and adopts the new baseline).
      configMgr._mtimes.settings += 100;
      autoExportAfterChange();

      // A later genuine change, with no further out-of-band write, must export.
      expect(autoExportAfterChange("window-gap-size")).toEqual({ settings: 1, keybindings: 1 });
    });
  });

  describe("a file Forge refuses to import is not written over (forge-sxir)", () => {
    const BROKEN = { appearance: [] };

    beforeEach(() => {
      configMgr.hasPortableConfig = () => true;
      settings.set_boolean("config-file-sync-enabled", true);
      settings.set_uint("window-gap-size", 12);
      configMgr._keybindingsProps = { bindings: {} };
      configMgr._settingsProps = BROKEN;
      configMgr._mtimes = { settings: 3000000, keybindings: 3000000 };
    });

    const start = () => {
      configSync = new ConfigSync({ configMgr, settings, kbdSettings });
      configSync.init();
      configSync._importing = false; // the import-done idle
    };

    it.each([
      ["of the wrong shape", BROKEN],
      ["that does not parse", null],
    ])("one %s survives changes and restarts", (_what, props) => {
      configMgr._settingsProps = props;
      for (let session = 0; session < 2; session++) {
        start();
        for (let change = 0; change < 2; change++) configSync._autoExport();
        expect(configMgr._settingsProps).toBe(props);
        configSync.destroy();
      }
      expect(configMgr._keybindingsProps.version).toBe(2);
    });

    it("one whose import throws partway survives", () => {
      configMgr._settingsProps = { appearance: { "window-gap-size": 4 } };
      const setUint = settings.set_uint;
      settings.set_uint = () => {
        throw new Error("read-only");
      };
      start();
      settings.set_uint = setUint;
      configSync._autoExport();
      expect(configMgr._settingsProps.version).toBeUndefined();
    });

    it("is imported once it is repaired, and then follows the settings", () => {
      start();
      configMgr._settingsProps = { version: 2, appearance: { "window-gap-size": 4 } };
      configMgr._mtimes.settings += 1;
      configSync.importAll();
      expect(settings.get_uint("window-gap-size")).toBe(4);

      settings.set_uint("window-gap-size", 9);
      configSync._autoExport();
      expect(configMgr._settingsProps.appearance["window-gap-size"]).toBe(9);
    });

    it("gives way to an export by hand, but not to one that fails", () => {
      start();
      const save = configMgr.saveSettingsProps;
      configMgr.saveSettingsProps = () => false;
      configSync.exportAll();
      configMgr.saveSettingsProps = save;
      configSync._autoExport();
      expect(configMgr._settingsProps).toBe(BROKEN);

      configSync.exportAll();
      expect(configMgr._settingsProps.version).toBe(2);
      settings.set_uint("window-gap-size", 9);
      configSync._autoExport();
      expect(configMgr._settingsProps.appearance["window-gap-size"]).toBe(9);
    });

    it("an old file dropped in while Forge runs is not written over either", () => {
      configMgr._mtimes.settings = null;
      settings.set_uint64("config-last-export", 5000);
      start();
      configMgr._mtimes.settings = 1000000;
      configSync._autoExport();
      expect(configMgr._settingsProps).toBe(BROKEN);
    });
  });

  describe("an export keeps what Forge can't use in the file (forge-w0r6)", () => {
    beforeEach(() => {
      configMgr.hasPortableConfig = () => true;
      settings = createTypedSettings({}, { "window-gap-size": [0, 32] });
      settings.set_uint("window-gap-size", 4);
      configSync = new ConfigSync({ configMgr, settings, kbdSettings });
    });

    const importThenExport = (settingsProps, keybindingsProps) => {
      configMgr._settingsProps = settingsProps;
      configMgr._keybindingsProps = keybindingsProps;
      configSync.importAll();
      configSync._autoExport();
      configSync._autoExport();
    };

    it("names and sections it doesn't know, and values a setting can't hold", () => {
      importThenExport(
        {
          version: 2,
          behavior: { "auto-split-enable": true },
          appearence: { "window-gap-size": 11 },
        },
        {
          version: 2,
          "mod-mask-mouse-tyle": "Alt",
          "mod-mask-mouse-tile": 1,
          bindings: { "window-swap-lefft": ["<Super>y"], "window-swap-left": "<Super>h" },
        }
      );
      const { behavior, appearence } = configMgr._settingsProps;
      expect(behavior["auto-split-enable"]).toBe(true);
      expect(appearence).toEqual({ "window-gap-size": 11 });
      expect(configMgr._keybindingsProps).toMatchObject({
        "mod-mask-mouse-tyle": "Alt",
        "mod-mask-mouse-tile": 1,
        bindings: { "window-swap-lefft": ["<Super>y"], "window-swap-left": "<Super>h" },
      });
    });

    it("a bad value only until there is one to write in its place", () => {
      settings.reset("window-gap-size");
      settings.get_value = () => ({ get_type_string: () => "u" });
      importThenExport({ version: 2, appearance: { "window-gap-size": 40 } }, null);
      expect(configMgr._settingsProps.appearance["window-gap-size"]).toBe(40);

      settings.set_uint("window-gap-size", 9);
      configSync._autoExport();
      expect(configMgr._settingsProps.appearance["window-gap-size"]).toBe(9);
    });

    it("but not settings an older Forge had, nor its own header", () => {
      importThenExport(
        { version: 1, $schema: "old", appearance: { "focus-border-color": "red" } },
        null
      );
      expect(configMgr._settingsProps.version).toBe(2);
      expect(configMgr._settingsProps.$schema).not.toBe("old");
      expect(configMgr._settingsProps.appearance).not.toHaveProperty("focus-border-color");
      // Written by hand in a file of this format, it is a name like any other
      importThenExport({ version: 2, appearance: { "focus-border-color": "red" } }, null);
      expect(configMgr._settingsProps.appearance["focus-border-color"]).toBe("red");
    });
  });

  it("lists what it can't use, by file, until the file is right (forge-43j7)", () => {
    const imported = (settingsProps, keybindingsProps, mtimes) => {
      configMgr._settingsProps = settingsProps;
      configMgr._keybindingsProps = keybindingsProps;
      Object.assign(configMgr._mtimes, mtimes);
      configSync.importAll();
      return configSync.problems;
    };
    expect(
      imported(
        { behavior: { "auto-split-enable": true }, appearence: {} },
        { bindings: { "window-swap-left": "<Super>h" } }
      )
    ).toEqual([
      { file: "settings.json", ignored: ["behavior.auto-split-enable", "appearence"] },
      { file: "keybindings.json", ignored: ["bindings.window-swap-left"] },
    ]);
    // Also at the next login, which has nothing to import
    configSync.destroy();
    configSync = new ConfigSync({ configMgr, settings, kbdSettings });
    configSync.init();
    expect(configSync.problems).toHaveLength(2);
    expect(imported({ version: "2" }, { version: 2 })).toEqual([
      { file: "settings.json", ignored: ["version"] },
    ]);
    // Not imported at all; and no file, which is no problem
    expect(imported({ behavior: [] }, null, { keybindings: null })).toEqual([
      { file: "settings.json", ignored: [] },
    ]);
    expect(imported({ version: 2 }, { version: 2 }, { keybindings: 1 })).toEqual([]);
  });

  it("writes the first change after a reload to the file (forge-zdzt)", () => {
    configMgr.hasPortableConfig = () => true;
    settings.set_uint("window-gap-size", 12);
    configSync.exportAll();
    configMgr._settingsProps = { version: 2, appearance: { "window-gap-size": 14 } };
    configMgr._mtimes.settings += 100;
    configSync.importAll();

    settings.set_uint("window-gap-size", 2);
    configSync._autoExport();

    expect(configMgr._settingsProps.appearance["window-gap-size"]).toBe(2);
  });

  describe("no export when config not loaded", () => {
    it("should not auto-export when configFilesLoaded is false", () => {
      // configFilesLoaded defaults to false
      expect(configSync.configFilesLoaded).toBe(false);

      // Manually connect signals (normally init() guards this, but testing the safety check)
      configSync._connectSettingsSignals();

      // Trigger a settings change
      settings._emit("changed", "tiling-mode-enabled");

      // No export should have occurred
      expect(configMgr.settingsProps).toBeNull();
      expect(configMgr.keybindingsProps).toBeNull();
    });
  });

  describe("keybinding round-trip", () => {
    it("should round-trip keybindings including string and strv types", () => {
      // Set up keybinding values
      kbdSettings.set_string("mod-mask-mouse-tile", "Super");
      kbdSettings.set_strv("focus-border-toggle", ["<Super>b"]);
      kbdSettings.set_strv("window-swap-left", ["<Super>Left", "<Super>h"]);
      kbdSettings.set_strv("con-split-layout-toggle", ["<Super>e"]);

      // Export keybindings
      configSync.exportKeybindings();
      expect(configMgr.keybindingsProps).not.toBeNull();
      expect(configMgr.keybindingsProps.$comment).toContain("docs/user/keybindings.md");
      expect(configMgr.keybindingsProps["mod-mask-mouse-tile"]).toBe("Super");
      expect(configMgr.keybindingsProps.bindings["focus-border-toggle"]).toEqual(["<Super>b"]);

      // Reset keybinding settings to different values
      kbdSettings.set_string("mod-mask-mouse-tile", "");
      kbdSettings.set_strv("focus-border-toggle", []);
      kbdSettings.set_strv("window-swap-left", []);
      kbdSettings.set_strv("con-split-layout-toggle", []);

      // Import from exported config
      configSync.importKeybindings();

      // Verify all keybindings round-tripped correctly
      expect(kbdSettings.get_string("mod-mask-mouse-tile")).toBe("Super");
      expect(kbdSettings.get_strv("focus-border-toggle")).toEqual(["<Super>b"]);
      expect(kbdSettings.get_strv("window-swap-left")).toEqual(["<Super>Left", "<Super>h"]);
      expect(kbdSettings.get_strv("con-split-layout-toggle")).toEqual(["<Super>e"]);
    });
  });

  // forge-exgz: the files hold only what the user changed, and import resets the
  // rest, so a later release's defaults still reach a sync user.
  describe("portable files hold only changed keys (forge-exgz)", () => {
    const defaults = {
      "tiling-mode-enabled": true,
      "window-gap-size": 4,
      "focus-border-toggle": ["<Super>x"],
      "mod-mask-mouse-tile": "None",
    };

    beforeEach(() => {
      configSync.destroy();
      settings = createTypedSettings(defaults);
      kbdSettings = createTypedSettings(defaults);
      configSync = new ConfigSync({ configMgr, settings, kbdSettings });
    });

    it("exports only keys that differ from their default", () => {
      settings.set_uint("window-gap-size", 8);
      settings.set_boolean("tiling-mode-enabled", true); // stored, but at its default
      kbdSettings.set_strv("focus-border-toggle", ["<Super>b"]);
      kbdSettings.set_string("mod-mask-mouse-tile", "None");

      configSync.exportSettings();
      configSync.exportKeybindings();

      const exported = Object.assign({}, ...Object.values(configMgr.settingsProps));
      expect(exported["window-gap-size"]).toBe(8);
      expect(exported).not.toHaveProperty("tiling-mode-enabled");
      expect(configMgr.keybindingsProps.bindings).toEqual({ "focus-border-toggle": ["<Super>b"] });
      expect(configMgr.keybindingsProps).not.toHaveProperty("mod-mask-mouse-tile");
      expect(configMgr.settingsProps.version).toBe(2);
      expect(configMgr.keybindingsProps.version).toBe(2);
    });

    it("resets keys the file lacks or holds at their default instead of storing them", () => {
      settings.set_uint("window-gap-size", 12);
      settings.set_boolean("tiling-mode-enabled", false);
      configMgr._settingsProps = { version: 2, appearance: { "window-gap-size": 4 } };

      configSync.importSettings();

      expect(settings.get_user_value("window-gap-size")).toBeNull();
      expect(settings.get_user_value("tiling-mode-enabled")).toBeNull();
      expect(settings.get_boolean("tiling-mode-enabled")).toBe(true);
    });

    // A file from before v2026.12, or written by hand for it: import never reset
    // what such a file didn't list, and the settings are only in dconf.
    it.each([[1], [undefined]])(
      "leaves keys alone that a version %s file doesn't list",
      (version) => {
        settings.set_uint("window-gap-size", 12);
        settings.set_boolean("tiling-mode-enabled", false);
        kbdSettings.set_string("mod-mask-mouse-tile", "Alt");
        kbdSettings.set_strv("window-swap-left", ["<Super>h"]);
        configMgr._settingsProps = { version, appearance: { "window-gap-size": 4 } };
        configMgr._keybindingsProps = {
          version,
          bindings: { "focus-border-toggle": ["<Super>b"] },
        };

        configSync.importSettings();
        configSync.importKeybindings();

        // Listed at its default: reset, not stored.
        expect(settings.get_user_value("window-gap-size")).toBeNull();
        expect(settings.get_boolean("tiling-mode-enabled")).toBe(false);
        expect(kbdSettings.get_strv("focus-border-toggle")).toEqual(["<Super>b"]);
        expect(kbdSettings.get_string("mod-mask-mouse-tile")).toBe("Alt");
        expect(kbdSettings.get_strv("window-swap-left")).toEqual(["<Super>h"]);
      }
    );

    // An import before v2026.12 stored every key; exporting clears those.
    it("export clears values stored at their default and keeps real changes", () => {
      settings.set_uint("window-gap-size", 4); // the default, stored
      settings.set_boolean("tiling-mode-enabled", false); // a change
      kbdSettings.set_strv("focus-border-toggle", ["<Super>x"]); // the default, stored

      configSync.exportAll();

      expect(settings.get_user_value("window-gap-size")).toBeNull();
      expect(kbdSettings.get_user_value("focus-border-toggle")).toBeNull();
      expect(settings.get_boolean("tiling-mode-enabled")).toBe(false);
    });

    // GJS throws on a uint out of range (dropping every key after it) and coerces
    // null/true/[2]/"" to a number or boolean; each is skipped, the rest apply.
    it.each([[-1], [4294967296], [null], [true], [[2]], [""], ["9"], [5.5]])(
      "skips a window-gap-size of %j and still imports the keys after it",
      (bad) => {
        settings.set_uint("window-gap-size", 12);
        settings.set_uint("window-margin-top", 7);
        settings.set_boolean("focus-border-toggle", true);
        configMgr._settingsProps = {
          version: 2,
          appearance: {
            "window-gap-size": bad,
            "window-margin-top": 3,
            "focus-border-toggle": null,
          },
        };

        expect(configSync.importSettings()).toBe(true);

        expect(settings.get_uint("window-gap-size")).toBe(12);
        expect(settings.get_uint("window-margin-top")).toBe(3);
        expect(settings.get_boolean("focus-border-toggle")).toBe(true);
      }
    );

    // The diagnostics snapshot reads these; reading must not touch dconf or disk.
    it("settingsProps and keybindingsProps return the changes without clearing or writing", () => {
      settings.set_uint("window-gap-size", 4); // the default, stored
      settings.set_boolean("tiling-mode-enabled", false); // a change
      kbdSettings.set_strv("focus-border-toggle", ["<Super>b"]); // a change

      const props = configSync.settingsProps();
      const kbd = configSync.keybindingsProps();

      expect(Object.assign({}, ...Object.values(props))).toEqual({ "tiling-mode-enabled": false });
      expect(kbd.bindings).toEqual({ "focus-border-toggle": ["<Super>b"] });
      expect(settings.get_user_value("window-gap-size")).not.toBeNull();
      expect(configMgr.settingsProps).toBeNull();
      expect(configMgr.keybindingsProps).toBeNull();
    });

    // A file that isn't the shape Forge writes (a bad merge) must change nothing.
    it.each([[[]], ["not json"], [{ version: 2, behavior: [] }], [{ version: 2, behavior: "x" }]])(
      "refuses to import a settings.json shaped like %j",
      (props) => {
        settings.set_uint("window-gap-size", 12);
        configMgr._settingsProps = props;

        expect(configSync.importSettings()).toBe(false);
        expect(settings.get_uint("window-gap-size")).toBe(12);
      }
    );

    it("refuses to import keybindings whose bindings aren't an object", () => {
      kbdSettings.set_strv("focus-border-toggle", ["<Super>b"]);
      configMgr._keybindingsProps = { version: 1, bindings: ["<Super>b"] };

      expect(configSync.importKeybindings()).toBe(false);
      expect(kbdSettings.get_strv("focus-border-toggle")).toEqual(["<Super>b"]);
    });

    it("sets a changed keybinding and resets the ones the file lacks", () => {
      kbdSettings.set_string("mod-mask-mouse-tile", "Alt");
      configMgr._keybindingsProps = {
        version: 2,
        bindings: { "focus-border-toggle": ["<Super>b"], "window-swap-left": "garbage" },
      };
      kbdSettings.set_strv("window-swap-left", ["<Super>h"]);

      configSync.importKeybindings();

      expect(kbdSettings.get_strv("focus-border-toggle")).toEqual(["<Super>b"]);
      expect(kbdSettings.get_user_value("mod-mask-mouse-tile")).toBeNull();
      // A malformed entry leaves that binding as it is.
      expect(kbdSettings.get_strv("window-swap-left")).toEqual(["<Super>h"]);
    });

    // GJS throws on a non-string in a strv (dropping every binding after it) and
    // coerces a non-string for mod-mask-mouse-tile; each is skipped, the rest apply.
    it.each([[[1]], [[null]], [["<Super>h", 2]]])(
      "skips a binding of %j and still imports the bindings after it",
      (bad) => {
        kbdSettings.set_string("mod-mask-mouse-tile", "Alt");
        kbdSettings.set_strv("window-swap-left", ["<Super>h"]);
        configMgr._keybindingsProps = {
          version: 2,
          "mod-mask-mouse-tile": 1,
          bindings: { "window-swap-left": bad, "window-swap-right": ["<Super>l"] },
        };

        expect(configSync.importKeybindings()).toBe(true);

        expect(kbdSettings.get_string("mod-mask-mouse-tile")).toBe("Alt");
        expect(kbdSettings.get_strv("window-swap-left")).toEqual(["<Super>h"]);
        expect(kbdSettings.get_strv("window-swap-right")).toEqual(["<Super>l"]);
      }
    );
  });

  describe("respects a disabled auto-sync toggle on startup (forge-orrf)", () => {
    it("does not force config-file-sync-enabled true when portable files exist", () => {
      configMgr.hasPortableConfig = () => true;
      configMgr.settingsProps = null; // import no-ops
      configMgr.keybindingsProps = null;
      settings.set_boolean("config-file-sync-enabled", false); // user previously disabled

      configSync.init();

      // The stored choice must be respected, not overwritten back to true.
      expect(settings.get_boolean("config-file-sync-enabled")).toBe(false);
      expect(configSync.configFilesLoaded).toBe(false);

      // ...and no auto-export should fire on a subsequent change.
      const timeoutSpy = vi.spyOn(GLib, "timeout_add").mockImplementation(() => 42);
      settings._emit("changed", "window-gap-size");
      expect(timeoutSpy).not.toHaveBeenCalled();
      timeoutSpy.mockRestore();
    });
  });

  describe("startup imports only files changed outside Forge (forge-89yf)", () => {
    const SEC = 1000000; // getConfigMtime is in microseconds; the stamps are seconds

    beforeEach(() => {
      configMgr.hasPortableConfig = () => true;
      configMgr._settingsProps = { version: 1, appearance: { "window-gap-size": 4 } };
      configMgr._keybindingsProps = { bindings: {} };
      settings.set_uint("window-gap-size", 12);
    });

    it("keeps GSettings when the file is older than the last export", () => {
      settings.set_uint64("config-last-export", 2000);
      configMgr._mtimes.settings = 1000 * SEC;

      configSync.init();

      expect(settings.get_uint("window-gap-size")).toBe(12);
    });

    it("imports a file written after the last export", () => {
      settings.set_uint64("config-last-export", 2000);
      configMgr._mtimes.settings = 3000 * SEC;

      configSync.init();

      expect(settings.get_uint("window-gap-size")).toBe(4);
    });

    it("imports on a machine that has never synced", () => {
      configMgr._mtimes.settings = 1000 * SEC;

      configSync.init();

      expect(settings.get_uint("window-gap-size")).toBe(4);
    });

    it("keeps GSettings for a file unchanged since Forge wrote it, whatever the stamps", () => {
      configMgr._mtimes.settings = 3000 * SEC;
      settings.set_string("config-sync-mtimes", JSON.stringify({ settings: 3000 * SEC }));

      configSync.init();

      expect(settings.get_uint("window-gap-size")).toBe(12);
    });

    it("imports a file written since Forge last wrote it, even with an older mtime", () => {
      settings.set_uint64("config-last-export", 2000);
      configMgr._mtimes.settings = 1000 * SEC;
      settings.set_string("config-sync-mtimes", JSON.stringify({ settings: 1500 * SEC }));

      configSync.init();

      expect(settings.get_uint("window-gap-size")).toBe(4);
    });
  });

  describe("auto-sync toggle reacts at runtime (forge-el01)", () => {
    it("enables and disables auto-export when config-file-sync-enabled changes", () => {
      // Files exist on disk; this test exercises the runtime toggle, not the
      // deleted-files guard (forge-qj5n), so portable config is present.
      configMgr.hasPortableConfig = () => true;
      settings.set_boolean("config-file-sync-enabled", false);
      configSync.init();
      expect(configSync.configFilesLoaded).toBe(false);

      const timeoutSpy = vi.spyOn(GLib, "timeout_add").mockImplementation(() => 42);

      // A normal change while sync is off -> no export.
      settings._emit("changed", "window-gap-size");
      expect(timeoutSpy).not.toHaveBeenCalled();

      // User flips the toggle ON at runtime.
      settings.set_boolean("config-file-sync-enabled", true);
      settings._emit("changed", "config-file-sync-enabled");
      expect(configSync.configFilesLoaded).toBe(true);

      // Now a normal change DOES schedule an export.
      settings._emit("changed", "window-gap-size");
      expect(timeoutSpy).toHaveBeenCalledTimes(1);

      // User flips the toggle OFF again -> exports stop without a restart.
      settings.set_boolean("config-file-sync-enabled", false);
      settings._emit("changed", "config-file-sync-enabled");
      expect(configSync.configFilesLoaded).toBe(false);

      timeoutSpy.mockClear();
      settings._emit("changed", "window-gap-size");
      expect(timeoutSpy).not.toHaveBeenCalled();

      timeoutSpy.mockRestore();
    });
  });

  describe("import does not trigger re-export (forge-3t3a)", () => {
    it("keeps the in-flight guard up while import-triggered 'changed' signals drain", () => {
      const emitting = createEmittingSettings();
      const emittingKbd = createEmittingSettings();
      const mgr = createMockConfigMgr();
      const sync = new ConfigSync({
        configMgr: mgr,
        settings: emitting,
        kbdSettings: emittingKbd,
      });

      // Pre-store a typed key so _setSettingValue dispatches set_boolean (type 'b').
      emitting.set_boolean("tiling-mode-enabled", false);
      sync.configFilesLoaded = true;
      sync._connectSettingsSignals();

      // Capture (do NOT run) the deferred idle that clears the guard, and observe
      // whether an export debounce gets scheduled.
      const idleSpy = vi.spyOn(GLib, "idle_add").mockImplementation(() => 7);
      let exportScheduled = false;
      const timeoutSpy = vi.spyOn(GLib, "timeout_add").mockImplementation(() => {
        exportScheduled = true;
        return 42;
      });

      // A file the user just hand-edited and reloaded.
      mgr.settingsProps = { behavior: { "tiling-mode-enabled": true } };
      mgr.keybindingsProps = null;

      sync.importAll();
      // dconf delivers the 'changed' notifications on a LATER turn — simulate that
      // now, before the deferred idle (still captured) clears the guard.
      emitting._drain();

      expect(exportScheduled).toBe(false);

      idleSpy.mockRestore();
      timeoutSpy.mockRestore();
      sync.destroy();
    });
  });

  describe("deleted portable files are not resurrected (forge-qj5n)", () => {
    it("does not auto-export when the portable files were deleted", () => {
      // User deleted settings.json/keybindings.json but left the toggle on, so
      // init() leaves configFilesLoaded true while hasPortableConfig() is false.
      configMgr.hasPortableConfig = () => false;
      configSync.configFilesLoaded = true;
      settings.set_boolean("config-file-sync-enabled", true);
      configSync._connectSettingsSignals();

      const timeoutSpy = vi.spyOn(GLib, "timeout_add").mockImplementation(() => 42);

      // A normal (non-internal) settings change must NOT resurrect the files.
      settings._emit("changed", "tiling-mode-enabled");

      expect(timeoutSpy).not.toHaveBeenCalled();
      expect(configMgr.settingsProps).toBeNull();
      expect(configMgr.keybindingsProps).toBeNull();

      timeoutSpy.mockRestore();
    });

    it("still auto-exports when portable files exist (guard is not over-broad)", () => {
      configMgr.hasPortableConfig = () => true;
      configSync.configFilesLoaded = true;
      settings.set_boolean("config-file-sync-enabled", true);
      configSync._connectSettingsSignals();

      const timeoutSpy = vi.spyOn(GLib, "timeout_add").mockImplementation(() => 42);

      settings._emit("changed", "tiling-mode-enabled");

      expect(timeoutSpy).toHaveBeenCalledTimes(1);

      timeoutSpy.mockRestore();
    });
  });

  describe("destroy cleans up", () => {
    it("should not trigger exports after destroy", () => {
      configSync.configFilesLoaded = true;
      configSync._connectSettingsSignals();

      // Destroy cleans up signals
      configSync.destroy();

      // Trigger a settings change — handler should be disconnected
      settings._emit("changed", "tiling-mode-enabled");

      // No export should occur
      expect(configMgr.settingsProps).toBeNull();
      expect(configMgr.keybindingsProps).toBeNull();
    });

    it("flushes a pending auto-export instead of dropping it", () => {
      configMgr.hasPortableConfig = () => true;
      configMgr.settingsConfigFile = {};
      configMgr.keybindingsConfigFile = {};
      configSync.configFilesLoaded = true;
      configSync._connectSettingsSignals();
      const timeoutSpy = vi.spyOn(GLib, "timeout_add").mockImplementation(() => 42);
      settings._emit("changed", "window-gap-size");
      timeoutSpy.mockRestore();

      configSync.destroy();

      expect(configMgr.settingsProps).not.toBeNull();
    });

    it("removes its pending export and import-done sources", () => {
      configMgr.hasPortableConfig = () => true;
      configSync.configFilesLoaded = true;
      configSync._connectSettingsSignals();
      vi.spyOn(GLib, "timeout_add").mockReturnValue(42);
      vi.spyOn(GLib, "idle_add").mockReturnValue(7);
      const removeSpy = vi.spyOn(GLib.Source, "remove");
      settings._emit("changed", "window-gap-size");
      configSync.importAll();

      configSync.destroy();

      // Neither may fire into a destroyed ConfigSync
      expect(removeSpy).toHaveBeenCalledWith(42);
      expect(removeSpy).toHaveBeenCalledWith(7);
      vi.restoreAllMocks();
    });
  });
});
