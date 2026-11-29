import { describe, it, expect, vi } from "vitest";
import { ThemeManagerBase } from "../../lib/shared/theme.js";
import { Logger } from "../../lib/shared/logger.js";
import { Settings } from "../mocks/gnome/Gio.js";
import { themeConfig } from "../mocks/helpers/stylesheets.js";

/**
 * Bug forge-rohk (audit-2026-07b): setCssProperty changed the in-memory stylesheet
 * BEFORE writing it, and the write correctly swallows the replace_contents GError
 * (forge-d59z) but never rolled memory back. Combined with the forge-w3ss
 * idempotency short-circuit (a value already in effect is not rewritten), retrying
 * the same color after fixing the permission problem returned true with NO write
 * attempted, so the disk stayed stale for the life of the prefs process.
 *
 * Fix: edit a copy of the overrides and keep it only once it is on disk.
 */
const bundled = `.window-tiled-border { border-color: rgba(255,255,255,0.8); border-width: 3px; }`;

describe("Bug forge-rohk: a failed write leaves memory dirty and the retry no-ops", () => {
  function makeTheme() {
    vi.spyOn(Logger, "error").mockImplementation(() => {});
    const configMgr = themeConfig({ bundled });
    const file = configMgr.overridesFile;
    file._writable = false;
    const theme = new ThemeManagerBase({ configMgr, settings: new Settings() });
    theme.reloadStylesheet = vi.fn();
    return { theme, file, heal: () => (file._writable = true) };
  }

  it("reports failure and keeps the old value when the write throws", () => {
    const { theme } = makeTheme();

    expect(theme.setCssProperty(".window-tiled-border", "border-color", "red")).toBe(false);
    expect(theme.getCssProperty(".window-tiled-border", "border-color").value).toBe(
      "rgba(255,255,255,0.8)"
    );
  });

  it("re-attempts the identical write after the failure is fixed", () => {
    const { theme, file, heal } = makeTheme();

    expect(theme.setCssProperty(".window-tiled-border", "border-color", "red")).toBe(false);
    heal();
    // Same value as the failed attempt: the forge-w3ss short-circuit must not
    // treat it as already-persisted.
    expect(theme.setCssProperty(".window-tiled-border", "border-color", "red")).toBe(true);

    expect(file.replace_contents).toHaveBeenCalledTimes(2);
    expect(file.content()).toContain("border-color: red");
    expect(theme.getCssProperty(".window-tiled-border", "border-color").value).toBe("red");
  });

  it("keeps the override when removing it fails", () => {
    const { theme, heal } = makeTheme();
    heal();
    theme.setCssProperty(".window-tiled-border", "border-color", "red");
    theme.configMgr.overridesFile._writable = false;
    vi.spyOn(theme.configMgr.overridesFile, "set_attribute_uint32").mockImplementation(() => true);

    expect(theme.removeCssOverride(".window-tiled-border", "border-color")).toBe(false);
    expect(theme.getCssProperty(".window-tiled-border", "border-color").value).toBe("red");
  });

  it("still short-circuits a genuinely redundant write", () => {
    const { theme, file, heal } = makeTheme();
    heal();

    expect(theme.setCssProperty(".window-tiled-border", "border-width", "4px")).toBe(true);
    expect(file.replace_contents).toHaveBeenCalledTimes(1);
    // Nothing changed, so no second write.
    expect(theme.setCssProperty(".window-tiled-border", "border-width", "4px")).toBe(true);
    expect(file.replace_contents).toHaveBeenCalledTimes(1);
  });
});
