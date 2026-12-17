import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ConfigManager } from "../../../lib/shared/settings.js";
import { File } from "../../mocks/gnome/Gio.js";

// Sample window config for testing
const sampleWindowConfig = {
  overrides: [{ wmClass: "Firefox", wmTitle: "Picture-in-Picture", mode: "float" }],
};

// Create a mock directory object
function createMockDir(path = "/mock/extension") {
  return {
    get_path: () => path,
  };
}

// Create a mock file with configurable behavior
function createMockFile(path, options = {}) {
  const file = new File(path);

  if (options.exists !== undefined) {
    file.query_exists = vi.fn(() => options.exists);
  }

  if (options.contents !== undefined) {
    const encoded = new TextEncoder().encode(options.contents);
    file.load_contents = vi.fn(() => [true, encoded, null]);
  }

  if (options.loadFails) {
    file.load_contents = vi.fn(() => [false, null, null]);
  }

  file.replace_contents = vi.fn(() => [true, null]);
  file.make_directory_with_parents = vi.fn(() => true);
  file.create = vi.fn(() => ({
    write_all: vi.fn(() => [true, 0]),
    close: vi.fn(() => true),
  }));

  return file;
}

describe("ConfigManager", () => {
  let configManager;
  let mockDir;

  beforeEach(() => {
    mockDir = createMockDir("/test/extension/path");
    configManager = new ConfigManager({ dir: mockDir });
  });

  describe("confDir", () => {
    it("should return forge config directory under user config", () => {
      const confDir = configManager.confDir;
      expect(confDir).toContain("forge");
      expect(confDir).toContain(".config");
    });

    it("should be consistent across calls", () => {
      const first = configManager.confDir;
      const second = configManager.confDir;
      expect(first).toBe(second);
    });
  });

  describe("defaultStylesheetFile", () => {
    it("should return file when stylesheet exists", () => {
      const file = configManager.defaultStylesheetFile;
      expect(file).not.toBeNull();
    });

    it("should look for stylesheet.css in extension path", () => {
      const file = configManager.defaultStylesheetFile;
      expect(file.get_path()).toContain("stylesheet.css");
      expect(file.get_path()).toContain(configManager.extensionPath);
    });
  });

  describe("user files", () => {
    it("are all directly in the config dir, for one dotfiles directory", () => {
      const dir = configManager.confDir;
      expect(configManager.overridesFile.get_path()).toBe(`${dir}/overrides.css`);
      expect(configManager.windowConfigPath.get_path()).toBe(`${dir}/rules.json`);
      expect(configManager.settingsConfigPath.get_path()).toBe(`${dir}/settings.json`);
      expect(configManager.keybindingsConfigPath.get_path()).toBe(`${dir}/keybindings.json`);
    });
  });

  describe("defaultWindowConfigFile", () => {
    it("should return file when config exists", () => {
      const file = configManager.defaultWindowConfigFile;
      expect(file).not.toBeNull();
    });

    it("should look for windows.json in config directory", () => {
      const file = configManager.defaultWindowConfigFile;
      expect(file.get_path()).toContain("windows.json");
      expect(file.get_path()).toContain("config");
    });
  });

  describe("windowConfigFile", () => {
    it("should attempt to load custom window config", () => {
      // The default mock reports the custom file exists, so it is returned.
      const file = configManager.windowConfigFile;
      expect(file).not.toBeNull();
      expect(file.get_path()).toBe(`${configManager.confDir}/rules.json`);
    });
  });

  describe("loadFileContents", () => {
    it("should return file contents as string", () => {
      const mockFile = createMockFile("/test/file.json", {
        contents: '{"key": "value"}',
      });

      const result = configManager.loadFileContents(mockFile);
      expect(result).toBe('{"key": "value"}');
    });

    it("should return undefined when load fails", () => {
      const mockFile = createMockFile("/test/file.json", {
        loadFails: true,
      });

      const result = configManager.loadFileContents(mockFile);
      expect(result).toBeUndefined();
    });
  });

  // forge-f6go: settings.js is a pure ESM module but decoded file bytes via the
  // deprecated legacy global `imports.byteArray.toString`. On any GJS build that
  // drops the legacy module (a real risk on the GNOME 50 target) the call throws,
  // so user windows.json overrides are silently ignored. Simulate that build by
  // removing the legacy global and asserting decoding still works via TextDecoder.
  describe("decoding without the legacy imports.byteArray module (forge-f6go)", () => {
    let savedImports;

    beforeEach(() => {
      savedImports = global.imports;
      delete global.imports;
    });

    afterEach(() => {
      global.imports = savedImports;
    });

    it("loadFileContents decodes UTF-8 bytes (incl. non-ASCII) without imports.byteArray", () => {
      const mockFile = createMockFile("/test/file.json", {
        contents: '{"name": "Café — naïve"}',
      });

      const result = configManager.loadFileContents(mockFile);
      expect(result).toBe('{"name": "Café — naïve"}');
    });

    it("_loadJsonConfig parses UTF-8 JSON (incl. non-ASCII) without imports.byteArray", () => {
      const payload = { tile: [{ wmClass: "Café", title: "naïve—dash" }] };
      const mockFile = createMockFile("/test/windows.json", {
        contents: JSON.stringify(payload),
      });

      const result = configManager._loadJsonConfig(mockFile, "windows.json");
      expect(result).toEqual(payload);
    });
  });

  describe("loadDefaultWindowConfigContents", () => {
    it("should return parsed JSON from default config", () => {
      // Mock the defaultWindowConfigFile getter to return a file with contents
      const mockFile = createMockFile("/default/windows.json", {
        contents: JSON.stringify(sampleWindowConfig),
      });

      Object.defineProperty(configManager, "defaultWindowConfigFile", {
        get: () => mockFile,
        configurable: true,
      });

      const result = configManager.loadDefaultWindowConfigContents();
      expect(result).toEqual(sampleWindowConfig);
    });

    // forge-96e (#515): loadDefaultWindowConfigContents now always yields an
    // overrides-safe shape (the prefs "Reset" button derefs .overrides).
    it("returns an overrides-safe shape when no default config file", () => {
      Object.defineProperty(configManager, "defaultWindowConfigFile", {
        get: () => null,
        configurable: true,
      });

      const result = configManager.loadDefaultWindowConfigContents();
      expect(result).toEqual({ overrides: [] });
    });

    it("returns an overrides-safe shape when file contents cannot be loaded", () => {
      const mockFile = createMockFile("/default/windows.json", {
        loadFails: true,
      });

      Object.defineProperty(configManager, "defaultWindowConfigFile", {
        get: () => mockFile,
        configurable: true,
      });

      const result = configManager.loadDefaultWindowConfigContents();
      expect(result).toEqual({ overrides: [] });
    });
  });

  describe("windowProps getter", () => {
    // forge-96e (#515): the getter guarantees an `overrides` array so callers
    // never crash dereferencing it. A well-formed overrides config passes through.
    const overridesConfig = { overrides: [{ wmClass: "Firefox", mode: "float" }] };

    it("should return parsed window config", () => {
      const mockFile = createMockFile("/config/windows.json", {
        contents: JSON.stringify(overridesConfig),
      });

      Object.defineProperty(configManager, "windowConfigFile", {
        get: () => mockFile,
        configurable: true,
      });

      const props = configManager.windowProps;
      expect(props).toEqual(overridesConfig);
    });

    it("should fall back to default when windowConfigFile is null", () => {
      const mockDefaultFile = createMockFile("/default/windows.json", {
        contents: JSON.stringify(overridesConfig),
      });

      Object.defineProperty(configManager, "windowConfigFile", {
        get: () => null,
        configurable: true,
      });
      Object.defineProperty(configManager, "defaultWindowConfigFile", {
        get: () => mockDefaultFile,
        configurable: true,
      });

      const props = configManager.windowProps;
      expect(props).toEqual(overridesConfig);
    });

    it("returns an overrides-safe shape when load fails", () => {
      const mockFile = createMockFile("/config/windows.json", {
        loadFails: true,
      });

      Object.defineProperty(configManager, "windowConfigFile", {
        get: () => mockFile,
        configurable: true,
      });

      const props = configManager.windowProps;
      expect(props).toEqual({ overrides: [] });
    });
  });

  describe("windowProps setter", () => {
    // The setter stores the difference from the bundled rules, and refuses to save
    // without them; give it one bundled rule that each test's list includes.
    const bundledRule = { wmClass: "Conky", mode: "float" };
    const withBundled = (props) => ({ overrides: [...props.overrides, bundledRule] });
    beforeEach(() => {
      Object.defineProperty(configManager, "bundledWindowRules", {
        get: () => [bundledRule],
        configurable: true,
      });
    });

    it("should write JSON to config file", () => {
      const mockFile = createMockFile("/config/windows.json");
      mockFile.get_parent = vi.fn(() => ({
        get_path: () => "/config",
      }));

      Object.defineProperty(configManager, "windowConfigPath", {
        get: () => mockFile,
        configurable: true,
      });

      configManager.windowProps = withBundled(sampleWindowConfig);

      expect(mockFile.replace_contents).toHaveBeenCalled();
      // replace_contents receives UTF-8 bytes (TextEncoder), matching how the read path decodes.
      const writtenContents = new TextDecoder().decode(mockFile.replace_contents.mock.calls[0][0]);
      expect(JSON.parse(writtenContents)).toEqual({
        $comment: expect.stringContaining("docs/user/rules.md"),
        ...sampleWindowConfig,
      });
    });

    it("should format JSON with 4-space indentation", () => {
      const mockFile = createMockFile("/config/windows.json");
      mockFile.get_parent = vi.fn(() => ({
        get_path: () => "/config",
      }));

      Object.defineProperty(configManager, "windowConfigPath", {
        get: () => mockFile,
        configurable: true,
      });

      configManager.windowProps = withBundled(sampleWindowConfig);

      const writtenContents = new TextDecoder().decode(mockFile.replace_contents.mock.calls[0][0]);
      expect(writtenContents).toContain("    "); // 4-space indent
    });

    it("refuses props without an overrides list, which would turn every default off", () => {
      const mockFile = createMockFile("/config/windows.json");
      Object.defineProperty(configManager, "windowConfigPath", {
        get: () => mockFile,
        configurable: true,
      });

      configManager.windowProps = { test: true };

      expect(mockFile.replace_contents).not.toHaveBeenCalled();
    });

    it("forge-3sv2: writes to the user config path, never the read-only default", () => {
      // On a fresh install windowConfigFile is null (the user has no file yet).
      // The setter must still write to the user config path, not fall back to
      // the read-only bundled defaultWindowConfigFile.
      const userFile = createMockFile("/config/windows.json");
      userFile.get_parent = vi.fn(() => ({ get_path: () => "/config" }));
      const mockDefaultFile = createMockFile("/default/windows.json");
      mockDefaultFile.get_parent = vi.fn(() => ({ get_path: () => "/default" }));

      Object.defineProperty(configManager, "windowConfigFile", {
        get: () => null,
        configurable: true,
      });
      Object.defineProperty(configManager, "windowConfigPath", {
        get: () => userFile,
        configurable: true,
      });
      Object.defineProperty(configManager, "defaultWindowConfigFile", {
        get: () => mockDefaultFile,
        configurable: true,
      });

      configManager.windowProps = withBundled(sampleWindowConfig);

      expect(userFile.replace_contents).toHaveBeenCalled();
      expect(mockDefaultFile.replace_contents).not.toHaveBeenCalled();
    });

    // forge-d90q: a malformed user file makes the getter serve the bundled
    // defaults, so the next rule write (float toggle, prefs Add) would replace
    // every hand-written rule with defaults + 1.
    describe("forge-d90q: malformed user windows.json", () => {
      function setup(userContents) {
        const userFile = createMockFile("/config/windows.json", { contents: userContents });
        userFile.get_parent = vi.fn(() => ({ get_path: () => "/config" }));
        userFile.copy = vi.fn(() => true);
        const defaultFile = createMockFile("/default/windows.json", {
          contents: JSON.stringify({ overrides: [{ wmClass: "Bundled", mode: "float" }] }),
        });
        for (const [name, value] of [
          ["windowConfigFile", userFile],
          ["windowConfigPath", userFile],
          ["defaultWindowConfigFile", defaultFile],
        ]) {
          Object.defineProperty(configManager, name, { get: () => value, configurable: true });
        }
        return userFile;
      }

      function addRule() {
        const props = configManager.windowProps;
        props.overrides.push({ wmClass: "New", mode: "float" });
        configManager.windowProps = props;
      }

      it("backs the user's file up to windows.json.bak before overwriting it", () => {
        const userFile = setup('{ "overrides": [{ "wmClass": "Mine", "mode": "float" },] }');

        addRule();

        expect(userFile.copy).toHaveBeenCalledTimes(1);
        expect(userFile.copy.mock.calls[0][0].get_path()).toBe("/config/windows.json.bak");
        expect(userFile.copy.mock.invocationCallOrder[0]).toBeLessThan(
          userFile.replace_contents.mock.invocationCallOrder[0]
        );
      });

      it("does not overwrite the user's file when the backup fails", () => {
        const userFile = setup("{ not json");
        userFile.copy = vi.fn(() => {
          throw new Error("Permission denied");
        });

        addRule();

        expect(userFile.replace_contents).not.toHaveBeenCalled();
      });

      it("forge-45tv: also backs up a file whose malformed entries the getter drops", () => {
        const userFile = setup(
          JSON.stringify({ overrides: [null, { wmClass: ["Mine"], mode: "float" }] })
        );

        addRule();

        expect(userFile.copy).toHaveBeenCalledTimes(1);
        expect(userFile.replace_contents).toHaveBeenCalled();
      });

      it("makes no backup of an empty file, keeping an earlier .bak", () => {
        const userFile = setup("  \n");

        addRule();

        expect(userFile.copy).not.toHaveBeenCalled();
        expect(userFile.replace_contents).toHaveBeenCalled();
      });

      it("makes no backup when the user's file is valid", () => {
        const userFile = setup(JSON.stringify({ overrides: [{ wmClass: "Mine", mode: "float" }] }));

        addRule();

        expect(userFile.copy).not.toHaveBeenCalled();
        expect(userFile.replace_contents).toHaveBeenCalled();
      });
    });
  });
});

describe("ConfigManager file path construction", () => {
  it("should construct correct config paths", () => {
    const mockDir = createMockDir("/usr/share/gnome-shell/extensions/forge@example.com");
    const cm = new ConfigManager({ dir: mockDir });

    expect(cm.extensionPath).toBe("/usr/share/gnome-shell/extensions/forge@example.com");
    expect(cm.confDir).toContain("forge");
  });

  it("should handle paths with special characters", () => {
    const mockDir = createMockDir("/path/with spaces/extension");
    const cm = new ConfigManager({ dir: mockDir });

    expect(cm.extensionPath).toBe("/path/with spaces/extension");
  });
});

describe("ConfigManager integration scenarios", () => {
  it("should support full config loading workflow", () => {
    const mockDir = createMockDir("/test/extension");
    const cm = new ConfigManager({ dir: mockDir });

    expect(cm.confDir).toContain("forge");
    expect(cm.defaultStylesheetFile.get_path()).toContain("stylesheet.css");
    expect(cm.defaultWindowConfigFile.get_path()).toContain("windows.json");
  });

  it("should handle missing default files gracefully", () => {
    const mockDir = createMockDir("/test/extension");
    const cm = new ConfigManager({ dir: mockDir });

    // Override query_exists to return false for default files
    vi.spyOn(File, "new_for_path").mockImplementation((path) => {
      const file = new File(path);
      file.query_exists = vi.fn(() => false);
      return file;
    });

    const stylesheet = cm.defaultStylesheetFile;
    expect(stylesheet).toBeNull();

    const windowConfig = cm.defaultWindowConfigFile;
    expect(windowConfig).toBeNull();

    vi.restoreAllMocks();
  });
});

describe("ConfigManager.saveDiagnostics", () => {
  let configManager;
  let written;
  let mkdirModes;

  beforeEach(async () => {
    configManager = new ConfigManager({ dir: createMockDir() });
    written = [];
    mkdirModes = [];
    const Gio = (await import("gi://Gio")).default;
    vi.spyOn(Gio.File, "new_for_path").mockImplementation((path) => {
      const file = new File(path);
      file.replace_contents = vi.fn((contents, etag, backup, flags) => {
        written.push({ path, flags, json: JSON.parse(new TextDecoder().decode(contents)) });
        return [true, null];
      });
      return file;
    });
    const GLib = (await import("gi://GLib")).default;
    vi.spyOn(GLib, "mkdir_with_parents").mockImplementation((path, mode) => {
      mkdirModes.push(mode);
      return 0;
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("writes the snapshot and, in private/, the title map, both readable only by the user", async () => {
    const Gio = (await import("gi://Gio")).default;

    const result = configManager.saveDiagnostics("20261216-142233", { a: 1 }, { b: 2 });

    expect(result).toEqual({
      snapshotPath: "/home/test/.cache/forge/diagnostics/forge-diagnostics-20261216-142233.json",
      privateDir: "/home/test/.cache/forge/diagnostics/private",
      failedPath: null,
    });
    // The private map first, so a snapshot is never written without it.
    expect(written).toEqual([
      {
        path: `${result.privateDir}/forge-titles-20261216-142233.json`,
        flags: Gio.FileCreateFlags.PRIVATE,
        json: { b: 2 },
      },
      {
        path: result.snapshotPath,
        flags: Gio.FileCreateFlags.PRIVATE,
        json: { a: 1 },
      },
    ]);
    expect(mkdirModes).toEqual([0o700, 0o700]);
  });

  it("names the file it could not write and writes no snapshot after it", async () => {
    const GLib = (await import("gi://GLib")).default;
    GLib.mkdir_with_parents.mockImplementation((path) => (path.endsWith("private") ? -1 : 0));

    const result = configManager.saveDiagnostics("s", {}, {});

    expect(result.failedPath).toBe(`${result.privateDir}/forge-titles-s.json`);
    expect(written).toEqual([]);
  });
});
