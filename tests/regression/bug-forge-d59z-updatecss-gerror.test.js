import { describe, it, expect, vi } from "vitest";
import { ThemeManagerBase } from "../../lib/shared/theme.js";
import { Logger } from "../../lib/shared/logger.js";
import { Settings } from "../mocks/gnome/Gio.js";
import { themeConfig } from "../mocks/helpers/stylesheets.js";

/**
 * Bug forge-d59z (audit-2026-07 / C20): the stylesheet write relied on
 * replace_contents returning success=false, but GJS replace_contents THROWS a GError
 * on failure — the else/Logger.error branch was dead code and there was no try/catch.
 * An unwritable stylesheet made the GError escape setCssProperty into the prefs GTK
 * handler, aborting updateCssColors mid-handler (later setCssProperty calls skipped,
 * color change silently lost, AST out of sync with disk).
 *
 * Fix: wrap replace_contents in try/catch (and log, not silently skip, a mkdir
 * failure).
 */
const bundled = `.window-tiled-border { border-color: rgba(255,255,255,0.8); border-width: 3px; }`;

describe("Bug forge-d59z: a replace_contents GError does not escape setCssProperty", () => {
  function makeTheme({ replaceThrows }) {
    const configMgr = themeConfig({ bundled });
    if (replaceThrows) {
      vi.spyOn(Logger, "error").mockImplementation(() => {});
      configMgr.overridesFile._writable = false;
    }
    const theme = new ThemeManagerBase({ configMgr, settings: new Settings() });
    theme.reloadStylesheet = vi.fn();
    return { theme, file: configMgr.overridesFile };
  }

  it("does not throw when replace_contents raises a GError", () => {
    const { theme } = makeTheme({ replaceThrows: true });
    expect(() => theme.setCssProperty(".window-tiled-border", "border-color", "red")).not.toThrow();
    // The write failed, so the stylesheet was not reloaded.
    expect(theme.reloadStylesheet).not.toHaveBeenCalled();
  });

  it("still writes and reloads on the happy path", () => {
    const { theme, file } = makeTheme({ replaceThrows: false });
    expect(() => theme.setCssProperty(".window-tiled-border", "border-width", "4px")).not.toThrow();
    expect(file.replace_contents).toHaveBeenCalled();
    expect(theme.reloadStylesheet).toHaveBeenCalled();
  });
});
