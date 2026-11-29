import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import St from "gi://St";
import { ExtensionThemeManager } from "../../../lib/extension/extension-theme-manager.js";
import { Logger } from "../../../lib/shared/logger.js";
import { themeConfig } from "../../mocks/helpers/stylesheets.js";

const bundled = `.window-tiled-border { border-color: red; }`;

describe("ExtensionThemeManager stylesheets", () => {
  let theme;
  let configMgr;
  let mgr;

  beforeEach(() => {
    // Model the real St API: a non-nullable GFile, and a missing file is an error.
    const stFile = (name) =>
      vi.fn((file) => {
        if (!file) throw new TypeError(`Expected Gio.File for ${name}, got ${file}`);
      });
    theme = { load_stylesheet: stFile("load"), unload_stylesheet: stFile("unload") };
    vi.spyOn(St.ThemeContext, "get_for_stage").mockReturnValue({ get_theme: () => theme });
    configMgr = themeConfig({ bundled, overrides: `.window-tiled-border { border-color: blue; }` });
    mgr = new ExtensionThemeManager({
      metadata: { uuid: "forge@jcrussell.github.io" },
      configMgr,
      settings: {},
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // St gives the stylesheet loaded first priority (st-theme.c prepends), so the
  // overrides must go in before the bundled file.
  it("loads overrides.css before the bundled stylesheet", () => {
    mgr.reloadStylesheet();

    expect(theme.load_stylesheet.mock.calls.map(([f]) => f)).toEqual([
      configMgr.overridesFile,
      configMgr.defaultStylesheetFile,
    ]);
  });

  it("unloads GNOME's copy of the bundled stylesheet before loading", () => {
    mgr.reloadStylesheet();

    expect(theme.unload_stylesheet).toHaveBeenCalledWith(configMgr.defaultStylesheetFile);
    expect(theme.unload_stylesheet.mock.invocationCallOrder[0]).toBeLessThan(
      theme.load_stylesheet.mock.invocationCallOrder[0]
    );
  });

  it("loads only the bundled stylesheet when there is no overrides.css", () => {
    configMgr.overridesFile.query_exists = vi.fn(() => false);

    mgr.reloadStylesheet();

    expect(theme.load_stylesheet.mock.calls.map(([f]) => f)).toEqual([
      configMgr.defaultStylesheetFile,
    ]);
  });

  // forge-jvgj: a failed load must not leave Forge with no stylesheet at all.
  it("still loads the bundled stylesheet when overrides.css fails to load", () => {
    const errorSpy = vi.spyOn(Logger, "error").mockImplementation(() => {});
    theme.load_stylesheet = vi.fn((file) => {
      if (file === configMgr.overridesFile) throw new Error("st: could not parse");
    });

    expect(() => mgr.reloadStylesheet()).not.toThrow();

    expect(theme.load_stylesheet).toHaveBeenCalledWith(configMgr.defaultStylesheetFile);
    expect(errorSpy).toHaveBeenCalled();
    mgr.unloadStylesheet();
    expect(theme.unload_stylesheet).not.toHaveBeenCalledWith(configMgr.overridesFile);
  });

  it("does not throw when there is no bundled stylesheet", () => {
    configMgr.defaultStylesheetFile = null;
    expect(() => mgr.reloadStylesheet()).not.toThrow();
    expect(theme.load_stylesheet.mock.calls.map(([f]) => f)).toEqual([configMgr.overridesFile]);
  });

  // forge-wwn8: disable() must release what enable() loaded.
  it("unloads both stylesheets, once", () => {
    mgr.reloadStylesheet();
    theme.unload_stylesheet.mockClear();

    mgr.unloadStylesheet();
    expect(theme.unload_stylesheet.mock.calls.map(([f]) => f)).toEqual([
      configMgr.overridesFile,
      configMgr.defaultStylesheetFile,
    ]);

    theme.unload_stylesheet.mockClear();
    mgr.unloadStylesheet();
    expect(theme.unload_stylesheet).not.toHaveBeenCalled();
  });

  it("reloads without loading anything twice", () => {
    mgr.reloadStylesheet();
    mgr.reloadStylesheet();

    // Each reload unloads what the last one loaded first.
    expect(theme.load_stylesheet).toHaveBeenCalledTimes(4);
    expect(theme.unload_stylesheet).toHaveBeenCalledWith(configMgr.overridesFile);
  });
});
