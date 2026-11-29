import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../../../lib/css/index.js";
import { ThemeManagerBase } from "../../../lib/shared/theme.js";
import { Logger } from "../../../lib/shared/logger.js";
import { Settings } from "../../mocks/gnome/Gio.js";
import { themeConfig } from "../../mocks/helpers/stylesheets.js";

const bundledCss = `
.window-tiled-border {
  border-width: 3px;
  border-color: rgba(236, 94, 94, 1);
  border-radius: 14px;
}

.window-tabbed-tab {
  background-color: rgba(54, 47, 45, 1);
  margin: 1px;
}

.forge-cheatsheet-title {
  font-weight: bold;
}
`;

function makeTheme(css = {}) {
  const configMgr = themeConfig({ bundled: bundledCss, ...css });
  const theme = new ThemeManagerBase({ configMgr, settings: new Settings() });
  theme.reloadStylesheet = vi.fn();
  return { theme, configMgr, overrides: configMgr.overridesFile };
}

afterEach(() => vi.restoreAllMocks());

describe("ThemeManagerBase", () => {
  describe("addPx / removePx / getColorSchemeBySelector", () => {
    it("converts px values and reads the scheme out of a selector", () => {
      const { theme } = makeTheme();
      expect(theme.addPx(4)).toBe("4px");
      expect(theme.removePx("4px")).toBe("4");
      expect(theme.removePx(undefined)).toBeUndefined();
      expect(theme.getColorSchemeBySelector("window-floated-border")).toBe("floated");
      expect(theme.getColorSchemeBySelector("tiled")).toBeNull();
    });
  });

  describe("reloadStylesheet", () => {
    it("is abstract", () => {
      const theme = new ThemeManagerBase({ configMgr: themeConfig(), settings: new Settings() });
      expect(() => theme.reloadStylesheet()).toThrow("Must implement reloadStylesheet");
    });
  });

  describe("getCssProperty", () => {
    it("reads the bundled value when there is no override", () => {
      const { theme } = makeTheme();
      expect(theme.getCssProperty(".window-tiled-border", "border-width").value).toBe("3px");
    });

    it("reads the user's override over the bundled value", () => {
      const { theme } = makeTheme({
        overrides: `.window-tiled-border { border-width: 5px; }`,
      });
      expect(theme.getCssProperty(".window-tiled-border", "border-width").value).toBe("5px");
      expect(theme.getCssProperty(".window-tiled-border", "border-radius").value).toBe("14px");
    });

    it("takes the last matching rule, as the cascade does", () => {
      const { theme } = makeTheme({
        overrides: `.window-tiled-border { margin: 1px; }
.window-tiled-border, .other { border-width: 4px; }
.window-tiled-border { border-width: 6px; }`,
      });
      expect(theme.getCssProperty(".window-tiled-border", "border-width").value).toBe("6px");
    });

    it("returns {} for an unknown selector or property", () => {
      const { theme } = makeTheme();
      expect(theme.getCssProperty(".nope", "color")).toEqual({});
      expect(theme.getCssProperty(".window-tiled-border", "color")).toEqual({});
    });

    // Bug #448: comments and @-rules have no selectors or declarations.
    it("skips comments and @-rules", () => {
      const { theme } = makeTheme({
        overrides: `/* note */ @charset "UTF-8"; .window-tiled-border { border-width: 2px; }`,
      });
      expect(theme.getCssProperty(".window-tiled-border", "border-width").value).toBe("2px");
    });
  });

  describe("setCssProperty", () => {
    it("writes only the changed declaration to overrides.css and reloads", () => {
      const { theme, overrides } = makeTheme();

      expect(theme.setCssProperty(".window-tiled-border", "border-color", "red")).toBe(true);

      const written = overrides.content();
      expect(written).toContain(".window-tiled-border {\n  border-color: red;\n}");
      expect(written).not.toContain("border-width");
      expect(written).not.toContain("forge-cheatsheet");
      expect(theme.getCssProperty(".window-tiled-border", "border-color").value).toBe("red");
      expect(theme.reloadStylesheet).toHaveBeenCalledTimes(1);
    });

    it("updates an existing override in place and keeps the user's other rules", () => {
      const { theme, overrides } = makeTheme({
        overrides: `/* mine */\n.window-tiled-border { border-color: blue; }\n.window-tabbed-tab { margin: 2px; }`,
      });

      theme.setCssProperty(".window-tiled-border", "border-color", "red");

      const written = overrides.content();
      expect(written).toContain("/* mine */");
      expect(written).toContain("margin: 2px");
      expect(written.match(/border-color/g)).toHaveLength(1);
    });

    // forge-w3ss: the reconcile on every prefs open writes nothing when the value is
    // already in effect, so an untouched user never gets an overrides file.
    it("writes nothing when the value is already in effect", () => {
      const { theme, overrides } = makeTheme();

      expect(theme.setCssProperty(".window-tiled-border", "border-radius", "14px")).toBe(true);

      expect(overrides.replace_contents).not.toHaveBeenCalled();
      expect(overrides.content()).toBeUndefined();
      expect(theme.reloadStylesheet).not.toHaveBeenCalled();
    });

    it("removes the override when set back to the bundled value", () => {
      const { theme, overrides } = makeTheme({
        overrides: `.window-tiled-border { border-width: 5px; }`,
      });

      expect(theme.setCssProperty(".window-tiled-border", "border-width", "3px")).toBe(true);

      expect(overrides.content()).not.toContain("border-width");
      expect(theme.getCssProperty(".window-tiled-border", "border-width").value).toBe("3px");
    });

    it("refuses a property the bundled stylesheet does not declare", () => {
      const { theme, overrides } = makeTheme();

      expect(theme.setCssProperty(".window-tiled-border", "box-shadow", "none")).toBe(false);
      expect(theme.setCssProperty(".nope", "color", "red")).toBe(false);
      expect(overrides.replace_contents).not.toHaveBeenCalled();
    });

    // Bug #312 (forge-9sd): a read-only file is made writable before the write.
    it("makes a read-only overrides.css writable before writing", () => {
      const { theme, overrides } = makeTheme({ overrides: "" });
      overrides._writable = false;
      vi.spyOn(overrides, "set_attribute_uint32");

      expect(theme.setCssProperty(".window-tiled-border", "border-color", "red")).toBe(true);

      expect(overrides.set_attribute_uint32).toHaveBeenCalledWith(
        "unix::mode",
        0o644,
        expect.anything(),
        null
      );
      expect(overrides.content()).toContain("border-color: red");
    });

    it("does not chmod an overrides.css that does not exist yet", () => {
      const errorSpy = vi.spyOn(Logger, "error").mockImplementation(() => {});
      const { theme, overrides } = makeTheme();
      vi.spyOn(overrides, "set_attribute_uint32");

      theme.setCssProperty(".window-tiled-border", "border-color", "red");

      expect(overrides.set_attribute_uint32).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });

  describe("removeCssOverride", () => {
    it("drops the declaration and the rule it leaves empty", () => {
      const { theme, overrides } = makeTheme({
        overrides: `.window-tiled-border { border-color: red; }\n.window-tabbed-tab { margin: 2px; }`,
      });

      expect(theme.removeCssOverride(".window-tiled-border", "border-color")).toBe(true);

      const written = overrides.content();
      expect(written).not.toContain(".window-tiled-border");
      expect(written).toContain("margin: 2px");
      expect(theme.getCssProperty(".window-tiled-border", "border-color").value).toBe(
        "rgba(236, 94, 94, 1)"
      );
      expect(theme.reloadStylesheet).toHaveBeenCalledTimes(1);
    });

    it("keeps the rule's other declarations", () => {
      const { theme, overrides } = makeTheme({
        overrides: `.window-tiled-border { border-color: red; border-width: 5px; }`,
      });

      theme.removeCssOverride(".window-tiled-border", "border-color");

      expect(overrides.content()).toContain(".window-tiled-border {\n  border-width: 5px;\n}");
    });

    it("writes nothing when there is no override to remove", () => {
      const { theme, overrides } = makeTheme();

      expect(theme.removeCssOverride(".window-tiled-border", "border-color")).toBe(true);
      expect(overrides.replace_contents).not.toHaveBeenCalled();
    });
  });

  describe("migrateLegacyStylesheet", () => {
    // A full pre-overrides copy: one Preferences colour, one hand edit, an old
    // cheatsheet rule, a property the bundled stylesheet dropped, and defaults.
    const legacyCss = `
.window-tiled-border {
  border-width: 3px;
  border-color: rgb(1,2,3);
  border-radius: 14px;
}

.window-tabbed-tab {
  background-color: rgba(0, 0, 0, 1);
  margin: 1px;
  box-shadow: 0 0 4px black;
}

.forge-cheatsheet-title {
  font-weight: normal;
}
`;

    it("keeps the user's changed values and drops everything else", () => {
      const { theme, overrides } = makeTheme({ legacy: legacyCss });

      const written = overrides.content();
      expect(written).toContain("border-color: rgb(1,2,3)");
      expect(written).toContain("background-color: rgba(0, 0, 0, 1)");
      expect(written).not.toContain("border-width");
      expect(written).not.toContain("box-shadow");
      expect(written).not.toContain("forge-cheatsheet");
      expect(theme.getCssProperty(".window-tiled-border", "border-color").value).toBe("rgb(1,2,3)");
      expect(theme.getCssProperty(".forge-cheatsheet-title", "font-weight").value).toBe("bold");
    });

    // Otherwise deleting overrides.css to reset would migrate the old colours again.
    it("moves the legacy file aside once overrides.css is written", () => {
      const { configMgr } = makeTheme({ legacy: legacyCss });
      expect(configMgr.legacyStylesheetFile.replace_contents).not.toHaveBeenCalled();
      expect(configMgr.legacyStylesheetFile.movedTo).toBe(
        "/conf/forge/stylesheet/forge/stylesheet.css.migrated"
      );
    });

    it("keeps the legacy file when overrides.css cannot be written", () => {
      vi.spyOn(Logger, "error").mockImplementation(() => {});
      const configMgr = themeConfig({ bundled: bundledCss, legacy: legacyCss });
      configMgr.overridesFile._writable = false;

      new ThemeManagerBase({ configMgr, settings: new Settings() });

      expect(configMgr.legacyStylesheetFile.move).not.toHaveBeenCalled();
    });

    it("waits when the bundled stylesheet is missing", () => {
      const configMgr = themeConfig({ legacy: legacyCss });
      configMgr.defaultStylesheetFile = null;

      new ThemeManagerBase({ configMgr, settings: new Settings() });

      expect(configMgr.overridesFile.content()).toBeUndefined();
      expect(configMgr.legacyStylesheetFile.move).not.toHaveBeenCalled();
    });

    it("writes overrides.css even when nothing differs, marking the migration done", () => {
      const { overrides } = makeTheme({ legacy: bundledCss });
      expect(overrides.content()).toMatch(/^\/\*.*\*\/$/s);
    });

    it("does nothing once overrides.css exists", () => {
      const { theme, overrides } = makeTheme({ legacy: legacyCss, overrides: "" });
      expect(overrides.replace_contents).not.toHaveBeenCalled();
      expect(theme.getCssProperty(".window-tiled-border", "border-color").value).toBe(
        "rgba(236, 94, 94, 1)"
      );
    });

    it("does nothing without a legacy stylesheet", () => {
      const { overrides } = makeTheme();
      expect(overrides.replace_contents).not.toHaveBeenCalled();
    });

    it("keeps what parsed from a legacy file with a syntax error", () => {
      const { overrides } = makeTheme({
        legacy: `.window-tiled-border { border-color: rgb(1,2,3); }\n}\n.window-tabbed-tab { margin: 9px; }`,
      });
      expect(overrides.content()).toContain("border-color: rgb(1,2,3)");
    });

    it("retries next time, without throwing, when the legacy file is unreadable", () => {
      vi.spyOn(Logger, "error").mockImplementation(() => {});
      const configMgr = themeConfig({ bundled: bundledCss, legacy: legacyCss });
      configMgr.legacyStylesheetFile.load_contents = vi.fn(() => {
        throw new Error("GLib.Error g-io-error-quark: Permission denied");
      });

      expect(() => new ThemeManagerBase({ configMgr, settings: new Settings() })).not.toThrow();
      expect(configMgr.overridesFile.content()).toBeUndefined();
    });

    it("does not throw when overrides.css cannot be written", () => {
      const errorSpy = vi.spyOn(Logger, "error").mockImplementation(() => {});
      const configMgr = themeConfig({ bundled: bundledCss, legacy: legacyCss });
      configMgr.overridesFile._writable = false;

      expect(() => new ThemeManagerBase({ configMgr, settings: new Settings() })).not.toThrow();
      expect(configMgr.overridesFile.content()).toBeUndefined();
      expect(errorSpy).toHaveBeenCalled();
    });
  });

  describe("construction", () => {
    // forge-lid6: a malformed file must not throw out of enable().
    it("does not throw on a malformed or missing bundled stylesheet", () => {
      const settings = new Settings();
      expect(
        () =>
          new ThemeManagerBase({
            configMgr: themeConfig({ bundled: ".a { color: red; /* unterminated" }),
            settings,
          })
      ).not.toThrow();
      const configMgr = themeConfig();
      configMgr.defaultStylesheetFile = null;
      expect(() => new ThemeManagerBase({ configMgr, settings })).not.toThrow();
    });
  });
});

// Preferences writes focus-border-radius and tabbed-tab-margin into the stylesheet
// on every open. When those defaults match the bundled values the writes are no-ops,
// so a user who changed nothing never gets an overrides.css that pins today's
// defaults against a later release.
describe("bundled stylesheet matches the schema defaults Preferences reconciles", () => {
  const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");
  const css = parse(readFileSync(join(repo, "stylesheet.css"), "utf8"));
  const schema = readFileSync(
    join(repo, "schemas/org.gnome.shell.extensions.forge.gschema.xml"),
    "utf8"
  );
  const schemaDefault = (key) =>
    schema.match(new RegExp(`name="${key}">[\\s\\S]*?<default>(\\d+)</default>`))[1];
  const values = (selectorRe, property) =>
    css.stylesheet.rules
      .filter((r) => r.selectors?.some((s) => selectorRe.test(s)))
      .map((r) => [r.selectors[0], r.declarations.find((d) => d.property === property)?.value]);

  it("focus borders and drop previews use focus-border-radius", () => {
    const px = `${schemaDefault("focus-border-radius")}px`;
    const radii = values(/^\.window-(\w+-border|tilepreview-\w+)$/, "border-radius");
    expect(radii.length).toBeGreaterThan(5);
    for (const [selector, value] of radii) expect([selector, value]).toEqual([selector, px]);
  });

  it("tabs use tabbed-tab-margin", () => {
    expect(values(/^\.window-tabbed-tab$/, "margin")).toEqual([
      [".window-tabbed-tab", `${schemaDefault("tabbed-tab-margin")}px`],
    ]);
  });
});
