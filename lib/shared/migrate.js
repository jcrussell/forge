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

import { syncedMtimes } from "./config-sync.js";
import { Logger } from "./logger.js";
import { mtimeOf } from "./settings.js";
import { convertLegacyStylesheet } from "./theme.js";

const VERSION_KEY = "config-version";

/**
 * Migration steps in order. A step's position is the config-version it brings
 * the files to. A step marked `everyStart` is safe to repeat and runs on every
 * start, so old-layout files that arrive later (a dotfiles checkout, or an older
 * Forge after a downgrade) still move; the others run once per machine. A step
 * that changes what an earlier `everyStart` step writes must drop its flag.
 */
const STEPS = [{ run: flattenLayout, everyStart: true }];

/**
 * Brings the user's files in ~/.config/forge up to this release's layout. A step
 * that fails (logged) returns false; it and the steps after it run again on the
 * next start. No step overwrites a file: when the new one is already there, one of
 * the two is set aside.
 *
 * Runs at the start of enable() and when Preferences opens, before anything
 * reads a config file: after an in-place upgrade Preferences runs the new code
 * while the shell still runs the old.
 *
 * @param {import("./settings.js").ConfigManager} configMgr
 * @param {Gio.Settings} settings
 * @returns {string[]} Paths of files the user should look at: set aside
 *   because the other layout's file was the one to keep, unreadable, read only in
 *   part, or linked in from a dotfiles repo still laid out the old way.
 */
export function migrateConfig(configMgr, settings) {
  const setAside = [];
  const done = settings.get_uint(VERSION_KEY);
  for (const [i, step] of STEPS.entries()) {
    if (i < done && !step.everyStart) continue;
    if (!step.run(configMgr, setAside, settings)) break;
    if (i >= done) settings.set_uint(VERSION_KEY, i + 1);
  }
  return setAside;
}

/**
 * Step 1, v2026.12: every file directly in ~/.config/forge, so a dotfiles repo
 * tracks one directory. config/settings.json and config/keybindings.json move up;
 * config/windows.json and stylesheet/forge/stylesheet.css, full copies of the
 * bundled files, become rules.json and overrides.css holding only the user's
 * changes.
 */
function flattenLayout(configMgr, setAside, settings) {
  // Only a machine that migrated before can have been downgraded since. On a first
  // upgrade the old file is the one Forge synced last too, and a file already at the
  // new path is one the user put there.
  const synced = settings.get_uint(VERSION_KEY) > 0 ? syncedMtimes(settings) : {};
  const old = (path) => Gio.File.new_for_path(GLib.build_filenamev([configMgr.confDir, path]));
  // Each part runs even when one before it failed, so one bad file doesn't hold
  // back the rest; any failure retries the step.
  const results = [
    migrateFile(
      old("config/settings.json"),
      configMgr.settingsConfigPath,
      setAside,
      moveUp,
      synced.settings
    ),
    migrateFile(
      old("config/keybindings.json"),
      configMgr.keybindingsConfigPath,
      setAside,
      moveUp,
      synced.keybindings
    ),
    migrateFile(old("config/windows.json"), configMgr.windowConfigPath, setAside, (from) =>
      configMgr.convertLegacyWindowRules(from)
    ),
    migrateFile(old("stylesheet/forge/stylesheet.css"), configMgr.overridesFile, setAside, (from) =>
      convertLegacyStylesheet(configMgr, from)
    ),
  ];
  return results.every(Boolean);
}

/**
 * Bring `from`, a file in the old layout, to `to` with `convert`, then rename
 * `from` aside in its own directory (.migrated; .bak when it couldn't be read),
 * so it is never read again. When `to` already exists it wins, untouched, and
 * `from` is renamed aside unread, unless `from` has `syncedMtime`: an older Forge
 * exported it after a downgrade, and `to` is renamed aside.
 * Renaming within the directory keeps a relative symlink valid and keeps a file in a
 * linked directory inside the repo.
 * @param {Gio.File} from
 * @param {Gio.File} to
 * @param {string[]} setAside paths the user should look at
 * @param {(from: Gio.File, to: Gio.File) => boolean | "unreadable" | "partial"} convert
 *   true once `to` is written ("partial": from only part of `from`), false to
 *   retry on the next start
 * @param {number | null} [syncedMtime] mtime of the file Forge synced last, once migrated
 * @returns {boolean} false to retry on the next start
 */
function migrateFile(from, to, setAside, convert, syncedMtime) {
  try {
    if (!from.query_exists(null)) return true;
    if (to.query_exists(null) && syncedMtime != null && mtimeOf(from) === syncedMtime) {
      setAside.push(renameAside(to, ".migrated"));
    } else if (to.query_exists(null)) {
      setAside.push(renameAside(from, ".migrated"));
      return true;
    }
    const linked = isLinked(from);
    const converted = convert(from, to);
    if (converted === false) return false;
    if (converted === "unreadable") {
      setAside.push(renameAside(from, ".bak"));
    } else if (from.query_exists(null)) {
      // A linked file's repo still has the old layout, and a file read only
      // in part holds changes that didn't come across.
      const aside = renameAside(from, ".migrated");
      if (linked || converted === "partial") setAside.push(aside);
    }
    return true;
  } catch (e) {
    Logger.error(`Could not migrate ${from.get_path()}: ${e}`);
    return false;
  }
}

/**
 * Move a settings or keybindings file up unchanged. A file reached through a
 * symlink is copied instead (migrateFile renames the link aside): moving the
 * link would break a relative target, and moving through a linked directory
 * would take the file out of the repo. The copy keeps the mtime, so ConfigSync
 * still sees it as the file it last synced and doesn't import it over newer
 * settings, and gets default permissions, so a read-only file in a repo or the
 * Nix store doesn't make the new one read-only.
 * @param {Gio.File} from
 * @param {Gio.File} to
 */
function moveUp(from, to) {
  if (isLinked(from)) {
    const flags = Gio.FileCopyFlags.ALL_METADATA | Gio.FileCopyFlags.TARGET_DEFAULT_PERMS;
    from.copy(to, flags, null, null);
  } else {
    from.move(to, Gio.FileCopyFlags.NONE, null, null);
  }
  return true;
}

const isSymlink = (file) =>
  file
    .query_info("standard::is-symlink", Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null)
    .get_is_symlink();

/** Whether `file` or its directory is a symlink. */
function isLinked(file) {
  const dir = file.get_parent();
  return isSymlink(file) || (dir !== null && isSymlink(dir));
}

/**
 * Rename `file` to `<name><suffix>` in its directory, or `<name><suffix>.2` and
 * so on when that is taken: an earlier set-aside copy, such as the rules a
 * downgrade replaced, is never overwritten.
 * @returns {string} the new path
 */
function renameAside(file, suffix) {
  let path = `${file.get_path()}${suffix}`;
  for (let n = 2; Gio.File.new_for_path(path).query_exists(null); n++) {
    path = `${file.get_path()}${suffix}.${n}`;
  }
  file.move(Gio.File.new_for_path(path), Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, null, null);
  return path;
}
