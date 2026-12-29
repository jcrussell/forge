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

import GLib from "gi://GLib";
import GObject from "gi://GObject";

import { Logger } from "./logger.js";
import { USER_DOCS_URL } from "./settings.js";
import { Timers } from "./timers.js";

/** @typedef {import('gi://Gio').default.Settings} GioSettings */

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * The version Forge writes. A version 2 file lists every setting its user
 * changed, so importing it resets the rest. A file with a lower version, or
 * none, comes from a Forge before v2026.12 (which wrote every key) or was
 * written by hand for one, when import left alone what a file didn't list;
 * it still does for those.
 */
const FILE_VERSION = 2;

/** The synced mtime of a file that Forge has neither read nor written: no file has it. */
const NEVER_SYNCED = -1;

/** Whether a parsed portable file lists everything its user changed. */
const isComplete = (props) => Number.isInteger(props.version) && props.version >= FILE_VERSION;

/**
 * Whether a parsed portable file has the shape Forge writes: an object whose
 * `groups` (when present) are objects. A bad merge must not import as a file
 * that changes nothing.
 * @param {any} props
 * @param {string[]} groups
 */
const isPortableFile = (props, groups) =>
  isPlainObject(props) &&
  groups.every((group) => props[group] === undefined || isPlainObject(props[group]));

/**
 * The on-disk mtime of each config file as of Forge's last write or read of
 * it, persisted so startup can tell a file Forge wrote from one written since.
 * @param {GioSettings} settings
 * @returns {{settings?: number | null, keybindings?: number | null}}
 */
export function syncedMtimes(settings) {
  try {
    const parsed = JSON.parse(settings.get_string("config-sync-mtimes") || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (e) {
    return {};
  }
}

/**
 * The schema default of `key`, never null for a key the schema has.
 * @param {GioSettings} settings
 * @param {string} key
 */
const defaultOf = (settings, key) =>
  /** @type {import('gi://GLib').default.Variant} */ (settings.get_default_value(key));

/** Whether the user changed `key` from its schema default. */
function isChanged(settings, key) {
  const user = settings.get_user_value(key);
  return user !== null && !user.equal(defaultOf(settings, key));
}

/**
 * Reset each of `keys` whose stored value equals its default. dconf keeps such a
 * value when something wrote the default (an import before v2026.12 stored every
 * key), and a later release's default then never reaches that key.
 * @param {GioSettings} settings
 * @param {string[]} keys
 */
function clearStoredDefaults(settings, keys) {
  for (const key of keys) {
    if (settings.get_user_value(key) !== null && !isChanged(settings, key)) settings.reset(key);
  }
}

/**
 * Apply a value from a portable file: set it, or reset the key when the file has
 * the default one, so the default stays free to change in a later release
 * (docs/dev/config.md, "Defaults and user changes"). A key the file doesn't
 * list is reset when the file is complete, and left alone otherwise.
 * @param {GioSettings} settings
 * @param {string} key
 * @param {any} value - undefined when the file doesn't list the key
 * @param {(value: any) => void} set
 * @param {boolean} complete - the file lists everything its user changed
 */
function setOrReset(settings, key, value, set, complete) {
  if (value === undefined && !complete) return;
  const fallback = defaultOf(settings, key).recursiveUnpack();
  if (value === undefined || JSON.stringify(value) === JSON.stringify(fallback)) {
    settings.reset(key);
  } else {
    set(value);
  }
}

// Settings keys that should be synced to settings.json
export const SETTINGS_KEYS = {
  behavior: [
    "tiling-mode-enabled",
    "focus-on-hover-enabled",
    "move-pointer-focus-enabled",
    "auto-split-enabled",
    "stacked-tiling-mode-enabled",
    "tabbed-tiling-mode-enabled",
    "auto-exit-tabbed",
    "auto-reorient-on-close",
    "default-window-layout",
    "dnd-center-layout",
    "float-always-on-top-enabled",
    "auto-unmaximize-for-tiling",
    "focus-on-hover-tiling-only",
    "disable-edge-tiling",
    "new-window-placement",
  ],
  appearance: [
    "focus-border-toggle",
    "focus-border-radius",
    "split-border-toggle",
    "window-gap-size",
    "window-gap-size-increment",
    "window-gap-hidden-on-single",
    "window-maximize-on-single",
    "focus-border-hidden-on-single",
    "window-margin-top",
    "window-margin-bottom",
    "window-margin-left",
    "window-margin-right",
    "preview-hint-enabled",
    "showtab-decoration-enabled",
    "tabbed-tab-margin",
    "stacked-tab-bar-height",
    "tab-position",
    "quick-settings-enabled",
    "tray-icon-enabled",
  ],
  workspaces: ["workspace-skip-tile", "monitor-skip-tile"],
  development: ["log-level", "logging-enabled"],
  other: ["resize-amount", "launch-app-command"],
};

// Keybinding keys that should be synced
export const KEYBINDING_KEYS = [
  "focus-border-toggle",
  "window-gap-size-increase",
  "window-gap-size-decrease",
  "con-split-layout-toggle",
  "con-split-horizontal",
  "con-split-vertical",
  "con-stacked-layout-toggle",
  "con-tabbed-layout-toggle",
  "con-tabbed-showtab-decoration-toggle",
  "window-swap-left",
  "window-swap-down",
  "window-swap-up",
  "window-swap-right",
  "window-move-left",
  "window-move-down",
  "window-move-up",
  "window-move-right",
  "window-focus-left",
  "window-focus-down",
  "window-focus-up",
  "window-focus-right",
  "window-toggle-float",
  "window-toggle-always-float",
  "workspace-active-tile-toggle",
  "prefs-open",
  "prefs-tiling-toggle",
  "window-swap-last-active",
  "window-focus-next",
  "window-focus-prev",
  "window-swap-next",
  "window-swap-prev",
  "window-snap-one-third-right",
  "window-snap-two-third-right",
  "window-snap-one-third-left",
  "window-snap-two-third-left",
  "window-snap-center",
  "window-resize-left-increase",
  "window-resize-left-decrease",
  "window-resize-bottom-increase",
  "window-resize-bottom-decrease",
  "window-resize-top-increase",
  "window-resize-top-decrease",
  "window-resize-right-increase",
  "window-resize-right-decrease",
  "window-reset-sizes",
  "window-golden-ratio",
  "prefs-config-reload",
  "prefs-config-export",
  "prefs-diagnostics-dump",
  "window-pointer-to-focus",
  "workspace-monocle-toggle",
  "window-expand",
  "window-shrink",
  "prefs-app-launch",
  "prefs-cheatsheet-toggle",
  "prefs-lock-screen",
];

// The mod-mask-mouse-tile key is a string, not an array
export const KEYBINDING_STRING_KEYS = ["mod-mask-mouse-tile"];

// GSettings type string → getter/setter method names
export const SETTINGS_TYPE_MAP = {
  b: { get: "get_boolean", set: "set_boolean" },
  u: { get: "get_uint", set: "set_uint" },
  i: { get: "get_int", set: "set_int" },
  s: { get: "get_string", set: "set_string" },
  d: { get: "get_double", set: "set_double" },
  as: { get: "get_strv", set: "set_strv" },
};

// GSettings type string → whether a parsed JSON value is one the setter accepts,
// for the types the synced keys hold. GJS coerces (null to 0, true to 1, [2] to 2)
// or throws (a uint below 0 or above 0xFFFFFFFF, a non-string in a strv) on
// anything else, so a value is checked before it reaches the setter.
const SETTINGS_TYPE_CHECKS = {
  b: (v) => typeof v === "boolean",
  u: (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff,
  s: (v) => typeof v === "string",
  as: (v) => Array.isArray(v) && v.every((item) => typeof item === "string"),
};

/** What each portable file can hold besides its header: keys at the top, and groups of keys. */
const FILE_KEYS = {
  settings: { top: /** @type {string[]} */ ([]), groups: SETTINGS_KEYS },
  keybindings: { top: KEYBINDING_STRING_KEYS, groups: { bindings: KEYBINDING_KEYS } },
};
const HEADER_KEYS = ["$schema", "$comment", "version"];

/** Settings that only version 1 files have, from a Forge before v2026.11: not a mistake there. */
const RETIRED_KEYS = [
  "focus-border-color",
  "focus-border-size",
  "primary-layout-mode",
  "split-border-color",
];

/**
 * ConfigSync handles bidirectional sync between GSettings and JSON config files.
 * Files are only created on explicit export; if files exist on startup, they are imported.
 */
// Category names derived from SETTINGS_KEYS for DRY iteration
const SETTINGS_CATEGORIES = Object.keys(SETTINGS_KEYS);

export class ConfigSync extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  /** @type {boolean} Whether config files were loaded on startup */
  configFilesLoaded = false;

  /** @type {boolean} True while importAll() is applying file values to GSettings */
  _importing = false;

  /** "export": the debounced auto-export. "import-done": clears _importing once an import has drained. */
  _timers = new Timers();

  /**
   * @type {{settings: number|null, keybindings: number|null}}
   * On-disk mtime of each config file as of our last write. The debounced
   * auto-export compares against these to skip writes that would clobber an
   * out-of-band change — a prefs Export/Import or a hand edit (forge-nn0m).
   * null means "no baseline yet", which never blocks.
   */
  _lastWrittenMtimes = { settings: null, keybindings: null };

  /** @type {number} Debounce delay in milliseconds */
  static DEBOUNCE_MS = 500;

  /** @type {Array<"settings" | "keybindings">} */
  static FILES = ["settings", "keybindings"];

  /**
   * @param {Object} params
   * @param {import('./settings.js').ConfigManager} params.configMgr
   * @param {GioSettings} params.settings
   * @param {GioSettings} params.kbdSettings
   */
  constructor({ configMgr, settings, kbdSettings }) {
    super();
    this._configMgr = configMgr;
    this._settings = settings;
    this._kbdSettings = kbdSettings;
    this._settingsSignalIds = [];
    this._kbdSettingsSignalIds = [];
  }

  /**
   * Initialize the config sync system.
   * Import each config file that something else wrote since Forge last wrote or
   * read it, then listen for settings changes to auto-export.
   */
  init() {
    // GSettings is the source of truth, so only a file changed outside Forge (one
    // dropped in or edited by hand) is applied; one Forge wrote itself would
    // revert settings changed since, with auto-sync off or Forge disabled.
    const changed = ConfigSync.FILES.filter((name) => this._fileChangedSinceSync(name));
    if (changed.length > 0) {
      Logger.info(`Portable config files changed outside Forge, importing: ${changed}`);
      this.importAll(changed);
    }

    // Respect the user's stored choice instead of force-enabling sync whenever
    // files exist (forge-orrf). The key only flips to true via an explicit Export
    // (enablePortableConfig); a user who turned it off stays off across restarts.
    this.configFilesLoaded = this._settings.get_boolean("config-file-sync-enabled");

    // Always listen so the "Auto-sync changes" toggle is honored at runtime
    // (forge-el01); auto-export stays gated on configFilesLoaded in the handler.
    this._connectSettingsSignals();

    // Seed the clobber-guard baseline from the files on disk so the first
    // post-startup auto-export already detects out-of-band writes (forge-nn0m).
    this._recordWrittenMtimes();
    this._persistSyncedMtimes(ConfigSync.FILES.filter((name) => !changed.includes(name)));

    Logger.info(`ConfigSync initialized, configFilesLoaded: ${this.configFilesLoaded}`);
  }

  /**
   * Clean up signal connections
   */
  destroy() {
    this._disconnectSettingsSignals();
    // Flush the pending export so a change made just before disable is kept.
    const exportPending = this._timers.has("export");
    this._timers.clearAll();
    if (exportPending) this._autoExport();
  }

  /**
   * Build a file:// URL to a schema in the extension's config directory
   * @param {string} name - Schema name without extension (e.g., "settings", "keybindings")
   * @returns {string}
   */
  _schemaUrl(name) {
    return `file://${this._configMgr.extensionPath}/config/${name}.schema.json`;
  }

  /**
   * Connect to GSettings changed signals for auto-export
   */
  _connectSettingsSignals() {
    const settingsId = this._settings.connect("changed", (settings, key) => {
      if (key === null) return;
      this._onSettingsChanged(key, false);
    });
    this._settingsSignalIds.push(settingsId);

    const kbdId = this._kbdSettings.connect("changed", (settings, key) => {
      if (key === null) return;
      this._onSettingsChanged(key, true);
    });
    this._kbdSettingsSignalIds.push(kbdId);
  }

  /**
   * Disconnect all signal connections
   */
  _disconnectSettingsSignals() {
    for (const id of this._settingsSignalIds) {
      this._settings.disconnect(id);
    }
    this._settingsSignalIds = [];

    for (const id of this._kbdSettingsSignalIds) {
      this._kbdSettings.disconnect(id);
    }
    this._kbdSettingsSignalIds = [];
  }

  /**
   * Handle settings changes - debounce and export if sync is enabled
   * @param {string} key
   * @param {boolean} isKeybinding
   */
  _onSettingsChanged(key, isKeybinding) {
    // React to the "Auto-sync changes" toggle at runtime (forge-el01). The key
    // lives only on the main settings schema, so always read it from _settings.
    if (key === "config-file-sync-enabled") {
      this.configFilesLoaded = this._settings.get_boolean(key);
      return;
    }

    // Drop changes the import path itself is making (forge-3t3a) — otherwise the
    // per-key set_* calls would schedule an export that rewrites the file we just
    // imported.
    if (this._importing) {
      return;
    }

    // Skip internal tracking keys
    if (
      key === "config-version" ||
      key === "config-last-import" ||
      key === "config-last-export" ||
      key === "config-sync-mtimes" ||
      key === "css-updated" ||
      key === "css-last-update" ||
      key === "gnome-overrides-snapshot" ||
      key === "window-overrides-reload-trigger"
    ) {
      return;
    }

    if (!this.configFilesLoaded) {
      return;
    }

    // Don't resurrect portable files the user deleted (forge-qj5n). If neither
    // file exists, an ordinary settings change must not recreate them — only an
    // explicit Export / enablePortableConfig may (re)create deleted files.
    if (!this._configMgr.hasPortableConfig()) {
      return;
    }

    // Debounce exports to batch rapid changes
    this._timers.timeout("export", ConfigSync.DEBOUNCE_MS, () => this._autoExport());
  }

  /**
   * Record the on-disk mtime of each config file as our new baseline. Called
   * after every write so subsequent auto-exports compare against what we left.
   */
  _recordWrittenMtimes() {
    this._lastWrittenMtimes.settings = this._configMgr.getConfigMtime("settings");
    this._lastWrittenMtimes.keybindings = this._configMgr.getConfigMtime("keybindings");
  }

  /**
   * Persist the current on-disk mtime of these files as synced.
   * @param {Array<"settings" | "keybindings">} names - files Forge wrote or read
   * @param {Array<"settings" | "keybindings">} [refused] - files it could not import
   */
  _persistSyncedMtimes(names, refused = []) {
    const synced = syncedMtimes(this._settings);
    for (const name of names) synced[name] = this._configMgr.getConfigMtime(name) ?? NEVER_SYNCED;
    for (const name of refused) synced[name] = NEVER_SYNCED;
    this._settings.set_string("config-sync-mtimes", JSON.stringify(synced));
  }

  /**
   * True when this config file exists and was written by something other than
   * Forge since Forge last wrote or read it. Before Forge first records a file's
   * mtime, fall back to comparing it with the last export/import stamps (seconds).
   * @param {"settings" | "keybindings"} name
   * @returns {boolean}
   */
  _fileChangedSinceSync(name) {
    const mtime = this._configMgr.getConfigMtime(name);
    if (mtime == null) return false;
    const synced = syncedMtimes(this._settings)[name];
    if (synced != null) return mtime !== synced;
    const lastSync = Math.max(
      Number(this._settings.get_uint64("config-last-export")),
      Number(this._settings.get_uint64("config-last-import"))
    );
    return Math.floor(mtime / 1000000) > lastSync;
  }

  /**
   * True when an auto-export must leave this config file alone: Forge never read it
   * or refused to import it (forge-sxir), or another writer (Preferences, a hand edit)
   * touched it since our last write (forge-nn0m).
   * @param {"settings" | "keybindings"} name
   * @returns {boolean}
   */
  _configChangedExternally(name) {
    const baseline = this._lastWrittenMtimes[name];
    const current = this._configMgr.getConfigMtime(name);
    const rewritten = baseline != null && current != null && current !== baseline;
    const unread = current != null && syncedMtimes(this._settings)[name] === NEVER_SYNCED;
    if (!rewritten && !unread) return false;
    Logger.warn(
      `${name}.json changed outside the extension; skipping auto-export to avoid clobbering it (use Export to overwrite)`
    );
    return true;
  }

  /**
   * Import settings for a category from props into GSettings
   * @param {Object} props - The props object containing settings
   * @param {string} category - The category name (e.g., 'behavior', 'appearance')
   */
  _importSettingsCategory(props, category) {
    // A complete file holds only what the user changed; a key it lacks is at its default.
    const values = props[category] ?? {};
    const complete = isComplete(props);
    for (const key of SETTINGS_KEYS[category]) {
      if (values[key] !== undefined && !this._isValidSettingValue(key, values[key])) {
        Logger.warn(
          `settings.json: skipping ${category}.${key}, ${JSON.stringify(values[key])} is not valid`
        );
        continue;
      }
      setOrReset(
        this._settings,
        key,
        values[key],
        (value) => this._setSettingValue(key, value),
        complete
      );
    }
  }

  /**
   * Export settings for a category from GSettings to props object
   * @param {Object} props - The props object to export to
   * @param {string} category - The category name (e.g., 'behavior', 'appearance')
   */
  _exportSettingsCategory(props, category) {
    for (const key of SETTINGS_KEYS[category]) {
      if (isChanged(this._settings, key)) props[category][key] = this._getSettingValue(key);
    }
  }

  /**
   * The parsed file, or null when it is absent or not JSON.
   * @param {"settings" | "keybindings"} name
   * @returns {any}
   */
  _readFile(name) {
    return name === "settings" ? this._configMgr.settingsProps : this._configMgr.keybindingsProps;
  }

  /**
   * The entries of a parsed file that Forge can't use, each as its path: a name it doesn't
   * know, or a value its key can't hold. None for a file it doesn't import at all.
   * @param {"settings" | "keybindings"} name
   * @param {any} props
   * @returns {string[][]}
   */
  _unusableEntries(name, props) {
    const { top, groups } = FILE_KEYS[name];
    if (!isPortableFile(props, Object.keys(groups))) return [];
    const isValid = (key, value, type) =>
      name === "settings"
        ? this._isValidSettingValue(key, value)
        : SETTINGS_TYPE_CHECKS[type](value);
    const paths = [];
    for (const [key, value] of Object.entries(props)) {
      if (Object.hasOwn(groups, key)) {
        for (const [inner, innerValue] of Object.entries(value))
          if (!groups[key].includes(inner) || !isValid(inner, innerValue, "as"))
            paths.push([key, inner]);
      } else if (key === "version") {
        if (!Number.isInteger(value)) paths.push([key]);
      } else if (!HEADER_KEYS.includes(key) && !(top.includes(key) && isValid(key, value, "s"))) {
        paths.push([key]);
      }
    }
    if (isComplete(props)) return paths;
    return paths.filter((path) => !RETIRED_KEYS.includes(path[path.length - 1]));
  }

  /**
   * What Forge can't use in the files, by file: the paths of the entries it ignores, or
   * none when it refused to import the file at all.
   * @returns {Array<{file: string, ignored: string[]}>}
   */
  get problems() {
    const synced = syncedMtimes(this._settings);
    return ConfigSync.FILES.filter((name) => this._configMgr.getConfigMtime(name) !== null)
      .map((name) => ({
        file: `${name}.json`,
        refused: synced[name] === NEVER_SYNCED,
        ignored: this._unusableEntries(name, this._readFile(name)).map((path) => path.join(".")),
      }))
      .filter(({ refused, ignored }) => refused || ignored.length > 0)
      .map(({ file, refused, ignored }) => ({ file, ignored: refused ? [] : ignored }));
  }

  /**
   * Carry the entries Forge can't use over from the file into `props`, which is about to
   * replace it: they are the user's, mistyped or a newer Forge's. A value that is not valid
   * gives way when `props` has one for its key.
   * @param {"settings" | "keybindings"} name
   * @param {any} props
   */
  _keepUnusableEntries(name, props) {
    const file = this._readFile(name);
    for (const path of this._unusableEntries(name, file)) {
      const key = path[path.length - 1];
      const [from, to] = path.length > 1 ? [file[path[0]], props[path[0]]] : [file, props];
      if (!Object.hasOwn(to, key)) to[key] = from[key];
    }
  }

  /**
   * Import settings from settings.json into GSettings
   * @returns {boolean} Whether import was successful
   */
  importSettings() {
    const props = this._configMgr.settingsProps;
    if (!props) {
      Logger.debug("No settings.json found, skipping import");
      return false;
    }
    if (!isPortableFile(props, SETTINGS_CATEGORIES)) {
      Logger.error("settings.json is not in the format Forge writes; not importing it");
      return false;
    }

    try {
      for (const category of SETTINGS_CATEGORIES) {
        this._importSettingsCategory(props, category);
      }

      this._settings.set_uint64("config-last-import", Math.floor(Date.now() / 1000));
      Logger.info("Settings imported from settings.json");
      return true;
    } catch (e) {
      Logger.error(`Failed to import settings: ${e}`);
      return false;
    }
  }

  /**
   * Import keybindings from keybindings.json into GSettings
   * @returns {boolean} Whether import was successful
   */
  importKeybindings() {
    const props = this._configMgr.keybindingsProps;
    if (!props) {
      Logger.debug("No keybindings.json found, skipping import");
      return false;
    }
    if (!isPortableFile(props, ["bindings"])) {
      Logger.error("keybindings.json is not in the format Forge writes; not importing it");
      return false;
    }

    try {
      const kbd = this._kbdSettings;
      const complete = isComplete(props);
      for (const key of KEYBINDING_STRING_KEYS) {
        const value = props[key];
        if (value !== undefined && !SETTINGS_TYPE_CHECKS.s(value)) {
          Logger.warn(`keybindings.json: skipping ${key}, ${JSON.stringify(value)} is not valid`);
          continue;
        }
        setOrReset(kbd, key, value, (v) => kbd.set_string(key, v), complete);
      }

      // Like settings.json, a complete file lists only changed bindings. A value
      // that isn't a list of strings is malformed: leave that binding as it is.
      for (const key of KEYBINDING_KEYS) {
        const value = props.bindings?.[key];
        if (value !== undefined && !SETTINGS_TYPE_CHECKS.as(value)) {
          Logger.warn(
            `keybindings.json: skipping bindings.${key}, ${JSON.stringify(value)} is not valid`
          );
          continue;
        }
        setOrReset(kbd, key, value, (keys) => kbd.set_strv(key, keys), complete);
      }

      this._settings.set_uint64("config-last-import", Math.floor(Date.now() / 1000));
      Logger.info("Keybindings imported from keybindings.json");
      return true;
    } catch (e) {
      Logger.error(`Failed to import keybindings: ${e}`);
      return false;
    }
  }

  /**
   * Import config files (both by default)
   * @param {Array<"settings" | "keybindings">} [names]
   */
  importAll(names = ["settings", "keybindings"]) {
    this._importing = true;
    // forge-q9e5: propagate the real import result. importSettings/importKeybindings
    // return false on a missing/corrupt file (or a set_* throw that aborts the
    // remaining keys), but the return was discarded and prefs always toasted
    // "imported successfully". Callers now get the truth.
    //
    // forge-7m2f: reported PER FILE. A merely-absent file reads as false, while
    // callers only require that ONE of the two exists, so a combined boolean
    // can't tell "half the config imported fine" from "the import failed".
    const settingsOk = names.includes("settings") && this.importSettings();
    const keybindingsOk = names.includes("keybindings") && this.importKeybindings();
    const ok = { settings: settingsOk, keybindings: keybindingsOk };
    this._persistSyncedMtimes(
      names.filter((name) => ok[name]),
      names.filter((name) => !ok[name])
    );
    this._recordWrittenMtimes();
    // dconf delivers the "changed" notifications for the keys we just set on a
    // later main-loop turn, so the guard must survive past this synchronous
    // burst. Clear it on a low-priority idle that runs AFTER those notifications
    // have been dispatched (forge-3t3a).
    this._timers.idle("import-done", GLib.PRIORITY_DEFAULT_IDLE, () => {
      this._importing = false;
    });
    return ok;
  }

  /**
   * The settings the user changed from their defaults, by category, as
   * settings.json holds them. Reads only: no file is written.
   * @returns {Object}
   */
  settingsProps() {
    const props = {};
    for (const category of SETTINGS_CATEGORIES) {
      props[category] = {};
      this._exportSettingsCategory(props, category);
    }
    return props;
  }

  /**
   * The keybindings the user changed from their defaults, as keybindings.json
   * holds them. Reads only: no file is written.
   * @returns {Object}
   */
  keybindingsProps() {
    const kbd = this._kbdSettings;
    const props = {};
    for (const key of KEYBINDING_STRING_KEYS) {
      if (isChanged(kbd, key)) props[key] = kbd.get_string(key);
    }
    props.bindings = {};
    for (const key of KEYBINDING_KEYS) {
      if (isChanged(kbd, key)) props.bindings[key] = kbd.get_strv(key);
    }
    return props;
  }

  /**
   * Export settings from GSettings to settings.json
   * @returns {boolean} Whether export was successful
   */
  exportSettings() {
    try {
      // Exporting is when a sync user's values are known to be theirs; drop the
      // ones only an older import stored.
      clearStoredDefaults(
        this._settings,
        SETTINGS_CATEGORIES.flatMap((category) => SETTINGS_KEYS[category])
      );
      const props = {
        $schema: this._schemaUrl("settings"),
        $comment: `Docs: ${USER_DOCS_URL}/config.md`,
        version: FILE_VERSION,
        ...this.settingsProps(),
      };
      this._keepUnusableEntries("settings", props);

      // forge-1n2v: propagate the write result — don't report success or stamp
      // config-last-export when the file was never written.
      if (!this._configMgr.saveSettingsProps(props)) {
        Logger.error("Failed to export settings: write failed");
        return false;
      }
      this._settings.set_uint64("config-last-export", Math.floor(Date.now() / 1000));
      Logger.info("Settings exported to settings.json");
      return true;
    } catch (e) {
      Logger.error(`Failed to export settings: ${e}`);
      return false;
    }
  }

  /**
   * Export keybindings from GSettings to keybindings.json
   * @returns {boolean} Whether export was successful
   */
  exportKeybindings() {
    try {
      // Only what the user changed, as for settings.json.
      clearStoredDefaults(this._kbdSettings, [...KEYBINDING_STRING_KEYS, ...KEYBINDING_KEYS]);
      const props = {
        $schema: this._schemaUrl("keybindings"),
        $comment: `Docs: ${USER_DOCS_URL}/keybindings.md`,
        version: FILE_VERSION,
        ...this.keybindingsProps(),
      };
      this._keepUnusableEntries("keybindings", props);

      // forge-1n2v: propagate the write result (see exportSettings).
      if (!this._configMgr.saveKeybindingsProps(props)) {
        Logger.error("Failed to export keybindings: write failed");
        return false;
      }
      this._settings.set_uint64("config-last-export", Math.floor(Date.now() / 1000));
      Logger.info("Keybindings exported to keybindings.json");
      return true;
    } catch (e) {
      Logger.error(`Failed to export keybindings: ${e}`);
      return false;
    }
  }

  /**
   * Export all settings and keybindings to config files
   *
   * forge-7m2f: the two booleans used to be discarded, so every caller reported
   * success even when nothing was written (an unwritable ~/.config/forge).
   *
   * @returns {boolean} true when BOTH files were written.
   */
  exportAll() {
    const settingsOk = this.exportSettings();
    const keybindingsOk = this.exportKeybindings();
    this._recordWrittenMtimes();
    const ok = { settings: settingsOk, keybindings: keybindingsOk };
    this._persistSyncedMtimes(ConfigSync.FILES.filter((name) => ok[name]));
    return settingsOk && keybindingsOk;
  }

  /**
   * Background auto-export (the debounced settings-changed path). Unlike the
   * explicit exportAll(), this only (re)writes a portable file that CURRENTLY
   * exists — re-checking per file at fire time. So a file the user deleted is
   * not resurrected by an ordinary settings change (forge-rt10), while a partial
   * deletion still keeps the surviving file in sync. Explicit Export /
   * enablePortableConfig deliberately still (re)create both (forge-qj5n).
   *
   * A file another writer changed since our last write is skipped so the
   * export doesn't clobber it (forge-nn0m); the other file still exports
   * (forge-f17f). Recording both mtimes afterwards adopts the external write
   * as the new baseline, so only this one export is skipped. Only the written
   * files are persisted as synced, so startup still imports the skipped one. A file
   * that Forge refused to import is skipped until it imports or the user exports by
   * hand (forge-sxir).
   */
  _autoExport() {
    /** @type {Array<"settings" | "keybindings">} */
    const written = [];
    if (this._configMgr.settingsConfigFile !== null && !this._configChangedExternally("settings")) {
      if (this.exportSettings()) written.push("settings");
    }
    if (
      this._configMgr.keybindingsConfigFile !== null &&
      !this._configChangedExternally("keybindings")
    ) {
      if (this.exportKeybindings()) written.push("keybindings");
    }
    this._recordWrittenMtimes();
    this._persistSyncedMtimes(written);
  }

  /**
   * Manually trigger export and enable sync
   * This is called when user explicitly requests export
   *
   * forge-7m2f: this used to flip configFilesLoaded and config-file-sync-enabled
   * unconditionally, so a failed export left the extension claiming a portable
   * config existed when no file had been written.
   *
   * @returns {boolean} true when the export succeeded and sync was enabled.
   */
  enablePortableConfig() {
    if (!this.exportAll()) {
      Logger.error("Portable config not enabled: export failed");
      return false;
    }
    this.configFilesLoaded = true;
    this._settings.set_boolean("config-file-sync-enabled", true);

    if (this._settingsSignalIds.length === 0) {
      this._connectSettingsSignals();
    }

    Logger.info("Portable config enabled and exported");
    return true;
  }

  /**
   * Get a setting value from GSettings based on its type
   * @param {string} key
   * @returns {any}
   */
  _getSettingValue(key) {
    const typeString = this._settings.get_value(key).get_type_string();
    const entry = SETTINGS_TYPE_MAP[typeString];
    if (entry) return this._settings[entry.get](key);
    Logger.warn(`Unknown setting type for ${key}: ${typeString}`);
    return null;
  }

  /**
   * Whether a value from settings.json has the type the key holds, and is in its range
   * @param {string} key
   * @param {any} value
   * @returns {boolean}
   */
  _isValidSettingValue(key, value) {
    const type = this._settings.get_value(key).get_type_string();
    const check = SETTINGS_TYPE_CHECKS[type];
    if (check && !check(value)) return false;
    const schemaKey = this._settings.settingsSchema.get_key(key);
    return schemaKey.range_check(new GLib.Variant(type, value));
  }

  /**
   * Set a setting value in GSettings based on its type
   * @param {string} key
   * @param {any} value
   */
  _setSettingValue(key, value) {
    const typeString = this._settings.get_value(key).get_type_string();
    const entry = SETTINGS_TYPE_MAP[typeString];
    if (entry) return this._settings[entry.set](key, value);
    Logger.warn(`Unknown setting type for ${key}: ${typeString}`);
  }
}
