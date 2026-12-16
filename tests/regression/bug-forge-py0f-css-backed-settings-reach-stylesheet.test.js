import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createWindowManagerFixture } from "../mocks/helpers/index.js";
import { ThemeManagerBase } from "../../lib/shared/theme.js";
import { Settings } from "../mocks/gnome/Gio.js";
import { themeConfig } from "../mocks/helpers/stylesheets.js";

const bundled = `
.window-tiled-border { border-color: red; border-radius: 14px; }
.window-tabbed-tab { margin: 1px; }
`;

/**
 * focus-border-radius and tabbed-tab-margin only reached overrides.css through the
 * Preferences window, so a gsettings write or a settings.json import left the
 * border and tabs unchanged.
 */
describe("CSS-backed settings changed outside Preferences", () => {
  let ctx;
  let theme;
  let overrides;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    const configMgr = themeConfig({ bundled });
    overrides = configMgr.overridesFile;
    const settings = new Settings();
    vi.spyOn(settings, "get_uint").mockImplementation((key) =>
      key === "focus-border-radius" ? 0 : 8
    );
    theme = new ThemeManagerBase({ configMgr, settings });
    theme.reloadStylesheet = vi.fn();
    ctx.windowManager.theme = theme;
  });

  afterEach(() => ctx.cleanup());

  it.each(["focus-border-radius", "tabbed-tab-margin"])("%s is written to overrides.css", (key) => {
    ctx.windowManager._onSettingsChanged(key);

    expect(theme.getCssProperty(".window-tiled-border", "border-radius").value).toBe("0px");
    expect(theme.getCssProperty(".window-tabbed-tab", "margin").value).toBe("8px");
    expect(overrides.content()).toContain("border-radius: 0px");
    expect(theme.reloadStylesheet).toHaveBeenCalled();
  });

  it("keeps what Preferences wrote to overrides.css since the shell loaded it", () => {
    overrides.replace_contents(
      new TextEncoder().encode(".window-tiled-border { border-color: blue; }"),
      null,
      false,
      0,
      null
    );

    ctx.windowManager._onSettingsChanged("focus-border-radius");

    expect(overrides.content()).toContain("border-color: blue");
    expect(overrides.content()).toContain("border-radius: 0px");
  });
});
