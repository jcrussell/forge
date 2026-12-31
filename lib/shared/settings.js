/*
 * This file is part of the Forge Window Manager extension for Gnome 3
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

import Gio from "gi://Gio";
import GLib from "gi://GLib";
import GObject from "gi://GObject";

import { Logger } from "./logger.js";
import { hasOverride } from "./window-overrides.js";

// Dev or Prod mode, see Makefile:debug
export const production = true;

// forge-cxxo: prefs sets this fixed, untranslated window title so the extension
// can find the prefs window (PrefsOpen refocus, centring) and the bundled
// `"wmTitle": "Forge Settings"` float rule matches it whatever title GNOME would
// give the window.
export const PREFS_TITLE = "Forge Settings";

// The wm_class of every GNOME extension prefs window.
export const PREFS_WM_CLASS = "org.gnome.Shell.Extensions";

// The user's window rules, layered over the bundled config/windows.json.
const WINDOW_RULES_FILE = "rules.json";

// File permission mode for creating config directories and files
export const PERMISSIONS_MODE = 0o744;

/** The user guide; each file Forge writes for the user links to its page. */
export const USER_DOCS_URL = "https://github.com/jcrussell/forge/blob/main/docs/user";
const RULES_DOCS = `Docs: ${USER_DOCS_URL}/rules.md`;

// The shape every windows.json consumer relies on (forge-96e, forge-wzbl).
const isValidWindowProps = (props) => props && Array.isArray(props.overrides);

const RULES_FILE_KEYS = ["$schema", "$comment", "overrides", "disabledDefaults"];
const unknownKeys = (object, known) => Object.keys(object).filter((key) => !known.includes(key));

// forge-45tv: the override matchers deref each entry and .split() its
// wmClass/wmTitle, so a null entry or a non-string field throws inside every
// render. Keep only object entries whose string fields really are strings.
const isStringOrAbsent = (value) => value == null || typeof value === "string";
const isValidOverride = (override) =>
  override !== null &&
  typeof override === "object" &&
  !Array.isArray(override) &&
  isStringOrAbsent(override.wmClass) &&
  isStringOrAbsent(override.wmTitle);

const RULE_KEYS = ["wmClass", "wmTitle", "wmId", "mode"];
/** Whether a rule names a window and one of the two modes: without either it does nothing. */
const canApply = (rule) =>
  isValidOverride(rule) &&
  Boolean(rule.wmClass || rule.wmTitle || rule.wmId) &&
  (rule.mode === "float" || rule.mode === "tile");

const isCleanWindowProps = (props) =>
  isValidWindowProps(props) &&
  props.overrides.every(isValidOverride) &&
  (props.disabledDefaults === undefined ||
    (Array.isArray(props.disabledDefaults) && props.disabledDefaults.every(isValidOverride)));

/** A rule list with its malformed entries dropped (forge-45tv); [] when not a list. */
function validRules(list, what) {
  if (!Array.isArray(list)) return [];
  const rules = list.filter(isValidOverride);
  if (rules.length !== list.length) {
    Logger.warn(`Ignoring ${list.length - rules.length} malformed ${what}`);
  }
  return rules;
}

/** The rules in `list` that have no structurally identical rule in `others`. */
const rulesNotIn = (list, others) => list.filter((rule) => !hasOverride(others, rule));

/**
 * When `file` was last written, in microseconds since the epoch, or null if it
 * cannot be stat'd.
 * @param {Gio.File} file
 * @returns {number | null}
 */
export function mtimeOf(file) {
  try {
    const info = file.query_info(
      "time::modified,time::modified-usec",
      Gio.FileQueryInfoFlags.NONE,
      null
    );
    const sec = info.get_attribute_uint64("time::modified");
    const usec = info.get_attribute_uint32("time::modified-usec");
    return sec * 1000000 + usec;
  } catch (e) {
    return null;
  }
}

export class ConfigManager extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  #confDir = GLib.get_user_config_dir();

  constructor({ dir }) {
    super();
    this.extensionPath = dir.get_path();
  }

  get confDir() {
    return `${this.#confDir}/forge`;
  }

  get defaultStylesheetFile() {
    const defaultStylesheet = GLib.build_filenamev([this.extensionPath, `stylesheet.css`]);

    Logger.trace(`default-stylesheet: ${defaultStylesheet}`);

    const defaultStylesheetFile = Gio.File.new_for_path(defaultStylesheet);
    if (defaultStylesheetFile.query_exists(null)) {
      return defaultStylesheetFile;
    }
    return null;
  }

  /** The user's changes, layered over the bundled stylesheet. May not exist yet. */
  get overridesFile() {
    return this._getConfigPath("overrides.css");
  }

  get defaultWindowConfigFile() {
    const defaultWindowConfig = GLib.build_filenamev([
      this.extensionPath,
      `config`,
      `windows.json`,
    ]);

    Logger.trace(`default-window-config: ${defaultWindowConfig}`);
    const defaultWindowConfigFile = Gio.File.new_for_path(defaultWindowConfig);

    if (defaultWindowConfigFile.query_exists(null)) {
      return defaultWindowConfigFile;
    }
    return null;
  }

  /** config/windows-legacy.json: the bundled rules of each release before v2026.12. */
  get legacyWindowRulesFile() {
    return Gio.File.new_for_path(
      GLib.build_filenamev([this.extensionPath, "config", "windows-legacy.json"])
    );
  }

  /**
   * The bundled window rules, read once per process. The setter turns a default
   * off when it is missing from the list it is given, so it must compare against
   * the same defaults the getter merged: a read that failed stays failed (no
   * defaults, and no saving) until the next start.
   */
  get bundledWindowRules() {
    if (this._bundledWindowRules === undefined) {
      const props = this._loadJsonConfig(this.defaultWindowConfigFile, "default window config");
      this._bundledWindowRules = isValidWindowProps(props)
        ? validRules(props.overrides, "default window rules")
        : [];
    }
    return this._bundledWindowRules;
  }

  /** The bundled rules alone, for the prefs Reset button (forge-96e: always a list). */
  loadDefaultWindowConfigContents() {
    return { overrides: this.bundledWindowRules.map((rule) => ({ ...rule })) };
  }

  /** The user's rules.json, or null until they have a rule of their own. */
  get windowConfigFile() {
    return this._getConfigFile(WINDOW_RULES_FILE);
  }

  /**
   * Writes rules.json from `legacyFile`, a windows.json from before v2026.12
   * (lib/shared/migrate.js decides when, and moves the old file aside). That file
   * held a full copy of the bundled rules of the release that created it, edited
   * by the user. The release is the one whose rules (config/windows-legacy.json)
   * the copy differs least from, or the newest when the copy has none of any
   * release's rules. Its rules missing from the copy were deleted by
   * the user and become disabledDefaults; rules bundled since apply. Copies of
   * that release's rules are dropped, as are rules bundled now; everything else
   * is the user's.
   * @param {Gio.File} legacyFile
   * @returns {boolean | "unreadable"} true once rules.json is written; false to
   *   retry on the next start (logged); "unreadable" when the old file isn't rules.
   */
  convertLegacyWindowRules(legacyFile) {
    try {
      const legacy = this._loadJsonConfig(legacyFile, "windows.json");
      if (!isValidWindowProps(legacy)) {
        Logger.error("windows.json can't be read as window rules");
        return "unreadable";
      }
      const history = this._loadJsonConfig(this.legacyWindowRulesFile, "legacy window rules");
      const releases = (Array.isArray(history?.releases) ? history.releases : [])
        .map((release) => release?.rules)
        .filter(Array.isArray);
      const bundled = this.bundledWindowRules;
      if (releases.length === 0 || bundled.length === 0) return false;

      const copy = validRules(legacy.overrides, "windows.json rules");
      const distance = (rules) => rulesNotIn(rules, copy).length + rulesNotIn(copy, rules).length;
      // On a tie the newer release: a missing rule is then a deletion, kept off.
      // A copy with no release's rule left says nothing about its release, and
      // the fewest rules would fit best; its user deleted every default, so it
      // is the newest, and they all stay off.
      let shipped = releases.at(-1);
      if (releases.some((rules) => copy.some((rule) => hasOverride(rules, rule)))) {
        shipped = releases[0];
        for (const rules of releases) if (distance(rules) <= distance(shipped)) shipped = rules;
      }

      const diff = {
        $comment: RULES_DOCS,
        overrides: copy.filter(
          (rule) => !hasOverride(shipped, rule) && !hasOverride(bundled, rule)
        ),
      };
      const deleted = bundled.filter(
        (rule) => hasOverride(shipped, rule) && !hasOverride(copy, rule)
      );
      if (deleted.length > 0) diff.disabledDefaults = deleted;

      return this._saveJsonConfig(this.windowConfigPath, diff, "window rules", 4);
    } catch (e) {
      Logger.error(`Failed to migrate windows.json: ${e}`);
      return false;
    }
  }

  loadFileContents(configFile) {
    let [success, contents] = configFile.load_contents(null);
    if (success) {
      const stringContents = new TextDecoder().decode(contents);
      return stringContents;
    }
  }

  /**
   * Load and parse JSON from a config file
   * @param {Gio.File|null} configFile - The config file to load
   * @param {string} configName - Name for error messages
   * @returns {Object|null} Parsed JSON object or null
   */
  _loadJsonConfig(configFile, configName) {
    if (!configFile) {
      return null;
    }

    try {
      let [success, contents] = configFile.load_contents(null);
      if (success) {
        const stringContents = new TextDecoder().decode(contents);
        if (stringContents && stringContents.trim().length > 0) {
          return JSON.parse(stringContents);
        } else {
          Logger.warn(`${configName} is empty`);
        }
      }
    } catch (e) {
      Logger.error(`Failed to parse ${configName}: ${e}`);
    }
    return null;
  }

  /**
   * Save JSON to a config file
   * @param {Gio.File} configFile - The config file to save to
   * @param {Object} props - The object to serialize
   * @param {string} configName - Name for log messages
   * @param {number} [indent=2] - JSON indentation
   * @param {{flags?: number, dirMode?: number}} [options] - Gio.FileCreateFlags for a
   *   new file, and the mode for directories this creates
   */
  _saveJsonConfig(
    configFile,
    props,
    configName,
    indent = 2,
    { flags = Gio.FileCreateFlags.NONE, dirMode = PERMISSIONS_MODE } = {}
  ) {
    const contents = JSON.stringify(props, null, indent);
    const parentPath = configFile.get_parent()?.get_path();

    // forge-1n2v: return a real success flag. Previously a mkdir failure was a
    // silent no-op and a write error only logged, yet Export still reported
    // success and updated last-export with no file written. Callers now propagate
    // this so the prefs "exported successfully" toast reflects reality.
    if (!parentPath || GLib.mkdir_with_parents(parentPath, dirMode) !== 0) {
      Logger.error(`Failed to save ${configName}: could not create ${parentPath}`);
      return false;
    }
    try {
      // NONE by default, not REPLACE_DESTINATION: that replaces a symlink with a
      // regular file, which breaks a config file kept in a dotfiles repo and linked here.
      configFile.replace_contents(new TextEncoder().encode(contents), null, false, flags, null);
      Logger.trace(`Saved ${configName} to ${configFile.get_path()}`);
      return true;
    } catch (e) {
      Logger.error(`Failed to save ${configName}: ${e}`);
      return false;
    }
  }

  /**
   * The window rules in effect: the user's rules, then the bundled ones they haven't
   * turned off. rules.json holds only the user's side, so a bundled rule
   * added in a later release reaches everyone.
   *
   * forge-96e (#515): always a fresh `{ overrides: [] }`-shaped object.
   * forge-wzbl: a malformed user file falls back to the bundled rules alone, and the
   * setter backs it up before a save replaces it (forge-d90q).
   * @returns {any} `{ overrides }`; WindowManager keeps it in an untyped field
   */
  get windowProps() {
    const bundled = this.bundledWindowRules;
    let rules = [];
    let disabled = [];
    if (this.windowConfigFile) {
      const userProps = this._loadJsonConfig(this.windowConfigFile, "window config");
      if (isValidWindowProps(userProps)) {
        rules = validRules(userProps.overrides, "window overrides");
        disabled = validRules(userProps.disabledDefaults, "disabled default window rules");
      } else {
        Logger.error("window config is unreadable or malformed; using the bundled defaults");
      }
    }
    const defaults = bundled.filter(
      (rule) => !hasOverride(disabled, rule) && !hasOverride(rules, rule)
    );
    // Copies, so a caller editing a rule in place can't change the cached defaults.
    return { overrides: [...rules, ...defaults.map((rule) => ({ ...rule }))] };
  }

  /**
   * What Forge can't use in rules.json: the paths of the rules and names it ignores, or none
   * when it can't read the file and the bundled rules apply alone. Null when all is well.
   * @returns {{file: string, ignored: string[]} | null}
   */
  get windowRulesProblem() {
    const file = this.windowConfigFile;
    if (!file || this._isEmptyFile(file)) return null;
    const props = this._loadJsonConfig(file, "window config");
    if (!isValidWindowProps(props)) return { file: WINDOW_RULES_FILE, ignored: [] };

    const ignored = unknownKeys(props, RULES_FILE_KEYS);
    for (const list of ["overrides", "disabledDefaults"]) {
      const rules = props[list] ?? [];
      if (!Array.isArray(rules)) ignored.push(list);
      else
        rules.forEach((rule, i) => {
          const path = `${list}[${i}]`;
          if (!canApply(rule)) ignored.push(path);
          else ignored.push(...unknownKeys(rule, RULE_KEYS).map((key) => `${path}.${key}`));
        });
    }
    return ignored.length > 0 ? { file: WINDOW_RULES_FILE, ignored } : null;
  }

  get windowConfigPath() {
    return this._getConfigPath(WINDOW_RULES_FILE);
  }

  /**
   * Save the rules in effect. Only the difference from the bundled rules is
   * written: the user's own rules, and the bundled ones missing from `props`
   * (turned off) as disabledDefaults. Saving the bundled list (Reset) leaves no
   * difference.
   * @param {{ overrides: Array<object> }} props
   */
  set windowProps(props) {
    // Defaults are turned off by their absence here, so a list that isn't one
    // would turn them all off.
    if (!isValidWindowProps(props)) {
      Logger.error("Not saving window config: no overrides list");
      return;
    }
    // A bundled rule missing from `props` is turned off, so without the bundled
    // rules there is nothing to compare against: don't save.
    const bundled = this.bundledWindowRules;
    if (bundled.length === 0) {
      Logger.error("Not saving window rules: the bundled rules couldn't be read");
      return;
    }

    // forge-3sv2: always write to the user config path (like settingsProps /
    // keybindingsProps). The old fallback to defaultWindowConfigFile targeted the
    // read-only bundled install file, so the first override on a fresh profile was
    // silently lost. _saveJsonConfig creates the file if it does not exist yet.
    const file = this.windowConfigPath;
    const current = file.query_exists(null) ? this._loadJsonConfig(file, "window config") : null;
    const diff = { $comment: RULES_DOCS, overrides: rulesNotIn(props.overrides, bundled) };
    // Defaults turned off that these bundled rules don't have (a newer release's,
    // written by its prefs while this process runs) stay off.
    const unknownOff = isValidWindowProps(current)
      ? rulesNotIn(validRules(current.disabledDefaults, "disabled default window rules"), bundled)
      : [];
    const disabled = [...rulesNotIn(bundled, props.overrides), ...unknownOff];
    if (disabled.length > 0) diff.disabledDefaults = disabled;
    // What Forge doesn't know, such as a mistyped name, is the user's (forge-w0r6).
    if (isValidWindowProps(current)) {
      for (const key of unknownKeys(current, RULES_FILE_KEYS)) diff[key] = current[key];
    }

    // forge-d90q: while the user's file is malformed the getter serves the bundled
    // defaults (or drops its malformed entries, forge-45tv), so this write would
    // lose hand-written rules. Keep the user's file as rules.json.bak first,
    // and don't write if that fails. An empty file holds nothing to keep, and
    // backing it up would replace a .bak that does.
    if (file.query_exists(null) && !isCleanWindowProps(current) && !this._isEmptyFile(file)) {
      try {
        file.copy(
          Gio.File.new_for_path(`${file.get_path()}.bak`),
          Gio.FileCopyFlags.OVERWRITE | Gio.FileCopyFlags.TARGET_DEFAULT_PERMS,
          null,
          null
        );
      } catch (e) {
        Logger.error(`Not saving window config: could not back up the malformed file: ${e}`);
        return;
      }
    }
    this._saveJsonConfig(file, diff, "window config", 4);
  }

  /** Whether a file reads as empty or whitespace only (false if it can't be read). */
  _isEmptyFile(file) {
    try {
      return !this.loadFileContents(file)?.trim();
    } catch {
      return false;
    }
  }

  // ==================== Config File Helpers ====================

  /**
   * Get a config file if it exists, or null
   * @param {string} fileName - Config file name (e.g., "settings.json")
   * @returns {Gio.File|null}
   */
  _getConfigFile(fileName) {
    const filePath = GLib.build_filenamev([this.confDir, fileName]);
    const file = Gio.File.new_for_path(filePath);
    return file.query_exists(null) ? file : null;
  }

  /**
   * Get the path where a config file should be written
   * @param {string} fileName - Config file name (e.g., "settings.json")
   * @returns {Gio.File}
   */
  _getConfigPath(fileName) {
    return Gio.File.new_for_path(GLib.build_filenamev([this.confDir, fileName]));
  }

  // ==================== Settings Config ====================

  get settingsConfigFile() {
    return this._getConfigFile("settings.json");
  }

  get settingsConfigPath() {
    return this._getConfigPath("settings.json");
  }

  get settingsProps() {
    return this._loadJsonConfig(this.settingsConfigFile, "settings.json");
  }

  set settingsProps(props) {
    this.saveSettingsProps(props);
  }

  // forge-1n2v: method form returns the write result so ConfigSync.exportSettings
  // can report a real failure (the setter can't return).
  saveSettingsProps(props) {
    return this._saveJsonConfig(this.settingsConfigPath, props, "settings.json");
  }

  // ==================== Keybindings Config ====================

  get keybindingsConfigFile() {
    return this._getConfigFile("keybindings.json");
  }

  get keybindingsConfigPath() {
    return this._getConfigPath("keybindings.json");
  }

  /**
   * On-disk modification time of a portable config file as a comparable number
   * (microseconds since epoch), or null if the file is absent / cannot be
   * stat'd. ConfigSync uses this to detect out-of-band writes before its
   * debounced auto-export, so it won't clobber a prefs Export/Import or a hand
   * edit (forge-nn0m).
   * @param {"settings"|"keybindings"} name
   * @returns {number|null}
   */
  getConfigMtime(name) {
    const file = name === "settings" ? this.settingsConfigFile : this.keybindingsConfigFile;
    if (!file) return null;
    return mtimeOf(file);
  }

  get keybindingsProps() {
    return this._loadJsonConfig(this.keybindingsConfigFile, "keybindings.json");
  }

  set keybindingsProps(props) {
    this.saveKeybindingsProps(props);
  }

  // forge-1n2v: method form returns the write result (see saveSettingsProps).
  saveKeybindingsProps(props) {
    return this._saveJsonConfig(this.keybindingsConfigPath, props, "keybindings.json");
  }

  /**
   * Write a diagnostics snapshot and its private title map. The snapshot is the
   * file to attach to a bug report; the map, which holds the real titles, goes
   * in a private/ folder of its own, readable only by the user.
   * @param {string} stamp - unique per snapshot, used in both file names
   * @param {object} snapshot
   * @param {object} privateMap
   * @returns {{snapshotPath: string, privateDir: string, failedPath: string | null}}
   *   where they go, and the file that could not be written, if any
   */
  saveDiagnostics(stamp, snapshot, privateMap) {
    const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), "forge", "diagnostics"]);
    const snapshotPath = GLib.build_filenamev([dir, `forge-diagnostics-${stamp}.json`]);
    const privateDir = GLib.build_filenamev([dir, "private"]);
    const privatePath = GLib.build_filenamev([privateDir, `forge-titles-${stamp}.json`]);
    const options = { flags: Gio.FileCreateFlags.PRIVATE, dirMode: 0o700 };
    // The private map first, so a snapshot that names placeholders always has it.
    const writes = [
      [privatePath, privateMap, "diagnostics titles"],
      [snapshotPath, snapshot, "diagnostics"],
    ];
    const failed = writes.find(
      ([path, props, name]) =>
        !this._saveJsonConfig(Gio.File.new_for_path(path), props, name, 2, options)
    );
    return { snapshotPath, privateDir, failedPath: failed ? failed[0] : null };
  }

  /**
   * Check if portable config files exist
   * @returns {boolean}
   */
  hasPortableConfig() {
    return this.settingsConfigFile !== null || this.keybindingsConfigFile !== null;
  }
}
