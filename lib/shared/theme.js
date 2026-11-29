/*
 * This file is part of the Forge extension for GNOME
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

// Gnome imports
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import GObject from "gi://GObject";

// Application imports
import { stringify, parse } from "../css/index.js";
import { PERMISSIONS_MODE } from "./settings.js";
import { Logger } from "./logger.js";

const OVERRIDES_HEADER =
  " Forge: your changes to the bundled stylesheet. Preferences writes here; you can edit it too. ";

/**
 * Fresh overrides AST: just the header comment.
 * @returns {any} a lib/css AST
 */
function emptyOverridesAst() {
  return {
    type: "stylesheet",
    stylesheet: { rules: [{ type: "comment", comment: OVERRIDES_HEADER }], parsingErrors: [] },
  };
}

/**
 * The last declaration of `property` for `selector` in `ast`, or undefined. Later
 * rules win, as in the CSS cascade.
 */
function findDeclaration(ast, selector, property) {
  const rules = ast?.stylesheet?.rules ?? [];
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i];
    if (!rule.selectors?.includes(selector) || !rule.declarations) continue;
    const decl = rule.declarations.findLast((d) => d.property === property);
    if (decl) return decl;
  }
  return undefined;
}

/** Rules whose only selector is `selector`: the ones Forge writes and may edit. */
function ownRules(ast, selector) {
  return ast.stylesheet.rules.filter(
    (r) => r.type === "rule" && r.selectors?.length === 1 && r.selectors[0] === selector
  );
}

/** Set `property` on `selector` in `ast`, adding the rule or declaration if missing. */
function upsertDeclaration(ast, selector, property, value) {
  let rule = ownRules(ast, selector).at(-1);
  if (!rule) {
    rule = { type: "rule", selectors: [selector], declarations: [] };
    ast.stylesheet.rules.push(rule);
  }
  rule.declarations ??= [];
  const decl = rule.declarations.findLast((d) => d.property === property);
  if (decl) decl.value = value;
  else rule.declarations.push({ type: "declaration", property, value });
}

/**
 * Forge's theme: the bundled stylesheet.css, always loaded, with the user's changes
 * layered on top from ~/.config/forge/stylesheet/forge/overrides.css. Preferences
 * reads the effective value of a property and writes only the difference, so a
 * release that changes the bundled CSS reaches everyone without resetting their
 * colours.
 *
 * The shell and prefs processes each hold their own copy of the overrides. Only
 * prefs writes after construction; the shell just reloads St on css-updated.
 */
export class ThemeManagerBase extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  constructor({ configMgr, settings }) {
    super();
    this.configMgr = configMgr;
    this.settings = settings;
    const bundled = this._loadAst(configMgr.defaultStylesheetFile);
    this.defaultAst = bundled && !bundled.unreadable ? bundled : emptyOverridesAst();
    // Before reading the overrides: prefs can run the new code while the shell still
    // runs the old, and its first write must not pre-empt the migration.
    this.migrateLegacyStylesheet();
    this.overridesAst = this._loadAst(configMgr.overridesFile) ?? emptyOverridesAst();
  }

  /**
   * @param {number | string} value
   */
  addPx(value) {
    return `${value}px`;
  }

  /**
   * @param {string} value
   */
  removePx(value) {
    // A missing rule yields undefined here (getCssProperty returns {}) (forge-lid6).
    return typeof value === "string" ? value.replace("px", "") : value;
  }

  /**
   * The scheme name is in between the CSS selector name
   * E.g. window-tiled-color should return `tiled`
   * @param {string} selector
   */
  getColorSchemeBySelector(selector) {
    const parts = selector.split("-");
    return parts.length >= 3 ? parts[1] : null;
  }

  /**
   * The effective declaration: the user's override, else the bundled one, else {}.
   * @param {string} selector
   * @param {string} propertyName
   */
  getCssProperty(selector, propertyName) {
    return (
      findDeclaration(this.overridesAst, selector, propertyName) ??
      findDeclaration(this.defaultAst, selector, propertyName) ??
      {}
    );
  }

  /**
   * Override a bundled property. Only properties the bundled stylesheet declares
   * can be set. Setting the bundled value removes the override instead, so a later
   * release's value still applies.
   * @param {string} selector
   * @param {string} propertyName
   * @param {string} propertyValue
   * @returns {boolean} true when the value is in effect and saved.
   */
  setCssProperty(selector, propertyName, propertyValue) {
    const bundled = findDeclaration(this.defaultAst, selector, propertyName);
    if (!bundled) return false;
    if (bundled.value === propertyValue) return this.removeCssOverride(selector, propertyName);
    // Idempotent, so the once-on-open reconcile (forge-w3ss) writes nothing when
    // consistent, and an untouched user never gets an overrides file.
    if (this.getCssProperty(selector, propertyName).value === propertyValue) return true;
    return this._editOverrides((ast) =>
      upsertDeclaration(ast, selector, propertyName, propertyValue)
    );
  }

  /**
   * Drop the user's override so the bundled value applies again (the Reset buttons).
   * A hand-written rule with several selectors is the user's and is left alone.
   * @param {string} selector
   * @param {string} propertyName
   * @returns {boolean} true when no Forge-written override remains.
   */
  removeCssOverride(selector, propertyName) {
    const has = (r) => r.declarations?.some((d) => d.property === propertyName);
    if (!ownRules(this.overridesAst, selector).some(has)) return true;
    return this._editOverrides((ast) => {
      for (const rule of ownRules(ast, selector).filter(has)) {
        rule.declarations = rule.declarations.filter((d) => d.property !== propertyName);
        // stringify keeps an empty rule (forge-bhjc), so remove it here.
        if (!rule.declarations.some((d) => d.type === "declaration")) {
          ast.stylesheet.rules.splice(ast.stylesheet.rules.indexOf(rule), 1);
        }
      }
    });
  }

  /**
   * One-time move from the pre-overrides layout, where Forge loaded only a full
   * copy of the stylesheet (stylesheet.css) that Preferences edited in place.
   * Every declaration the bundled stylesheet also has and the copy changed becomes
   * an override. The copy's other rules (old defaults, such as the tab box-shadow of
   * mutter#4973) and the cheatsheet's are dropped, so the current bundled look
   * applies. The copy then moves to stylesheet.css.migrated, so deleting
   * overrides.css later resets to the defaults rather than migrating again.
   * overrides.css existing marks the migration done; it is written even when
   * nothing differs. Every failure is logged and retried on the next launch.
   */
  migrateLegacyStylesheet() {
    const overridesFile = this.configMgr.overridesFile;
    const legacyFile = this.configMgr.legacyStylesheetFile;
    try {
      if (!overridesFile || !legacyFile) return;
      if (overridesFile.query_exists(null) || !legacyFile.query_exists(null)) return;
    } catch (e) {
      Logger.error(`theme: could not check for a stylesheet to migrate: ${e}`);
      return;
    }

    // Without the bundled stylesheet there is nothing to compare against.
    if (!this.defaultAst.stylesheet.rules.some((r) => r.type === "rule")) return;
    // A partial parse is still worth reading; only writing one back loses data.
    const legacyAst = this._loadAst(legacyFile);
    if (!legacyAst || legacyAst.unreadable) return;

    const ast = emptyOverridesAst();
    for (const rule of legacyAst.stylesheet.rules) {
      if (!rule.selectors || !rule.declarations) continue;
      for (const selector of rule.selectors) {
        if (selector.startsWith(".forge-cheatsheet")) continue;
        for (const decl of rule.declarations) {
          if (decl.type !== "declaration") continue;
          const bundled = findDeclaration(this.defaultAst, selector, decl.property);
          if (bundled && bundled.value !== decl.value) {
            upsertDeclaration(ast, selector, decl.property, decl.value);
          }
        }
      }
    }
    if (!this._writeOverrides(ast)) return;
    try {
      legacyFile.move(
        Gio.File.new_for_path(`${legacyFile.get_path()}.migrated`),
        Gio.FileCopyFlags.OVERWRITE,
        null,
        null
      );
    } catch (e) {
      Logger.error(`theme: could not move the migrated ${legacyFile.get_path?.()} aside: ${e}`);
    }
  }

  /**
   * Load and parse a stylesheet, or undefined when it is absent. An unreadable
   * file yields an AST carrying the error, so the parse-error guard refuses to
   * overwrite it (forge-pu64). Parsing is silent: a malformed file gives a partial
   * AST plus parsingErrors instead of throwing out of enable() (forge-lid6).
   * @param {Gio.File | null | undefined} file
   */
  _loadAst(file) {
    if (!file) return undefined;
    try {
      if (!file.query_exists(null)) return undefined;
      const [ok, contents] = file.load_contents(null);
      if (!ok) return undefined;
      return parse(new TextDecoder().decode(contents), { silent: true });
    } catch (e) {
      Logger.error(`theme: could not read ${file.get_path?.()}: ${e}`);
      const ast = emptyOverridesAst();
      ast.stylesheet.parsingErrors.push(e);
      ast.unreadable = true;
      return ast;
    }
  }

  /**
   * Apply `edit` to a copy of the overrides, save it, and keep it only once saved
   * (forge-rohk: memory never drifts from disk).
   * @param {(ast: any) => void} edit
   */
  _editOverrides(edit) {
    const parsingErrors = this.overridesAst.stylesheet?.parsingErrors ?? [];
    // forge-y3jy: a partial parse round-trips to a file missing everything after
    // the error, destroying the user's rules. Refuse rather than overwrite.
    if (parsingErrors.length > 0) {
      Logger.error(
        `theme: refusing to write an unparseable overrides.css (${parsingErrors.length} error(s)): ${parsingErrors[0]}`
      );
      return false;
    }
    const ast = parse(stringify(this.overridesAst), { silent: true });
    edit(ast);
    if (!this._writeOverrides(ast)) return false;
    this.overridesAst = ast;
    this.reloadStylesheet();
    return true;
  }

  /**
   * Ensures a stylesheet file is user-writable (Bug #312, forge-9sd): a copy from a
   * read-only install would otherwise reject the write. Only succeeds for files the
   * user owns, so it is safe to call before every write.
   * @param {Gio.File} file
   */
  _ensureWritable(file) {
    try {
      file.set_attribute_uint32("unix::mode", 0o644, Gio.FileQueryInfoFlags.NONE, null);
    } catch (e) {
      Logger.error(`theme: could not make ${file.get_path?.()} writable: ${e}`);
    }
  }

  /**
   * Write `ast` to overrides.css.
   * @returns {boolean} true when it reached the disk.
   */
  _writeOverrides(ast) {
    const file = this.configMgr.overridesFile;
    if (!file) return false;
    try {
      // forge-d59z: a failed mkdir was a silent no-op; log and bail instead.
      if (GLib.mkdir_with_parents(file.get_parent().get_path(), PERMISSIONS_MODE) !== 0) {
        Logger.error(`theme: could not create stylesheet dir ${file.get_parent().get_path?.()}`);
        return false;
      }
      if (file.query_exists(null)) this._ensureWritable(file);
      // forge-d59z: replace_contents THROWS a GError on failure. NONE writes
      // through a symlink (a dotfiles repo); REPLACE_DESTINATION would replace it.
      file.replace_contents(
        new TextEncoder().encode(stringify(ast)),
        null,
        false,
        Gio.FileCreateFlags.NONE,
        null
      );
      return true;
    } catch (e) {
      Logger.error(`theme: failed to write ${file.get_path?.()}: ${e}`);
      return false;
    }
  }

  /**
   * Credits: ExtensionSystem.js:_callExtensionEnable()
   */
  reloadStylesheet() {
    throw new Error("Must implement reloadStylesheet");
  }
}
