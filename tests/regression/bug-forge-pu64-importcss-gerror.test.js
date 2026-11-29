import { describe, it, expect, vi } from "vitest";
import { ThemeManagerBase } from "../../lib/shared/theme.js";
import { Logger } from "../../lib/shared/logger.js";
import { Settings } from "../mocks/gnome/Gio.js";
import { themeConfig } from "../mocks/helpers/stylesheets.js";

/**
 * Bug forge-pu64 (audit-2026-07 / C18): the stylesheet read called load_contents(null)
 * with no try/catch — the forge-lid6 try wrapped only parse(). load_contents THROWS a
 * GError on EACCES/EIO (e.g. an unreadable root-owned stylesheet), so the GError
 * propagated out of the ThemeManagerBase constructor -> enable() aborted into ERROR
 * state on every launch (no WindowManager/keybindings/tiling; prefs won't open).
 *
 * Fix: guard the read. An unreadable overrides.css leaves the bundled stylesheet in
 * effect and is never overwritten.
 */
const bundled = `.window-tiled-border { border-color: rgba(1,1,1,1); border-width: 3px; }`;

describe("Bug forge-pu64: an unreadable overrides.css does not abort enable()", () => {
  function makeTheme() {
    vi.spyOn(Logger, "error").mockImplementation(() => {});
    const configMgr = themeConfig({ bundled, overrides: "" });
    configMgr.overridesFile.load_contents = vi.fn(() => {
      throw new Error("GLib.Error g-io-error-quark: Permission denied (EACCES)");
    });
    return { configMgr, make: () => new ThemeManagerBase({ configMgr, settings: new Settings() }) };
  }

  it("does not throw, and the bundled values still apply", () => {
    const { make } = makeTheme();
    let theme;
    expect(() => (theme = make())).not.toThrow();
    expect(theme.getCssProperty(".window-tiled-border", "border-width").value).toBe("3px");
  });

  it("refuses to overwrite the file it could not read", () => {
    const { configMgr, make } = makeTheme();
    const theme = make();
    theme.reloadStylesheet = vi.fn();

    expect(theme.setCssProperty(".window-tiled-border", "border-width", "5px")).toBe(false);
    expect(configMgr.overridesFile.replace_contents).not.toHaveBeenCalled();
  });
});
