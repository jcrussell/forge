/*
 * This file is part of the Forge GNOME extension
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
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { Extension, gettext as _ } from "resource:///org/gnome/shell/extensions/extension.js";
import Gio from "gi://Gio";

// Shared state
import { Logger } from "./lib/shared/logger.js";
import { ConfigManager } from "./lib/shared/settings.js";
import { ConfigSync } from "./lib/shared/config-sync.js";
import { migrateConfig } from "./lib/shared/migrate.js";
import {
  SETTINGS_OVERRIDES,
  SNAPSHOT_KEY,
  isOverrideValue,
  overrideId,
  parseSnapshot,
  shouldApplyOverride,
  overridesGatedBy,
  reconcileAction,
} from "./lib/shared/gnome-overrides.js";

// Application imports
import { notifyConfigProblems } from "./lib/extension/config-notice.js";
import { Cheatsheet } from "./lib/extension/cheatsheet.js";
import { Keybindings } from "./lib/extension/keybindings.js";
import { WindowManager } from "./lib/extension/window.js";
import { FeatureIndicator, FeatureMenuToggle } from "./lib/extension/indicator.js";
import { ExtensionThemeManager } from "./lib/extension/extension-theme-manager.js";

// SETTINGS_OVERRIDES + shouldApplyOverride live in lib/shared/gnome-overrides.js
// (GTK-free) so the gating policy is unit-testable.

const getterFor = (desc) => (desc.type === "boolean" ? "get_boolean" : "get_strv");
const setterFor = (desc) => (desc.type === "boolean" ? "set_boolean" : "set_strv");

export default class ForgeExtension extends Extension {
  enable() {
    this.settings = this.getSettings();
    this.kbdSettings = this.getSettings("org.gnome.shell.extensions.forge.keybindings");
    Logger.init(this.settings);
    Logger.info("enable");

    // Disable GNOME features and keybindings that conflict with Forge (#461, #288)
    this._savedSettings = [];
    this._gnomeSettings = new Map();
    try {
      for (const desc of SETTINGS_OVERRIDES) {
        // Skip overrides the user has opted out of (forge-9fo). A gated-off
        // override is neither applied nor saved, so disable() has nothing to
        // restore for it. One still in the snapshot was left applied by an
        // unclean exit before the user opted out, so restore it now (forge-7t96).
        if (!shouldApplyOverride(desc, this.settings)) {
          Logger.info(`Skipping GNOME override: ${desc.schemaId} '${desc.key}' disabled in prefs`);
          this._restoreOverride(desc);
          continue;
        }
        this._applyOverride(desc);
      }
      Logger.info("Disabled conflicting GNOME settings and keybindings");
    } catch (e) {
      Logger.warn(`Failed to disable GNOME conflicting features: ${e}`);
    }

    // forge-tus6: everything below can throw (config import does GSettings writes,
    // the managers build actors, the theme manager touches the filesystem). GNOME Shell's
    // _callExtensionEnable catches a throw from enable(), marks the extension ERROR
    // and does NOT call disable() — so without this the overrides applied above stay
    // written to the user's dconf, surviving even an uninstall: native maximize/
    // minimize/tile keybindings and Super+L would be permanently dead with no
    // Forge left to restore them. Tear down on the way out, then rethrow so the
    // Shell still reports the real failure.
    try {
      // forge-abk: some overrides are gated on a runtime-toggleable Forge setting
      // (edge-tiling on tiling-mode-enabled). Re-evaluate them when those settings
      // change so e.g. toggling Forge tiling off restores GNOME's native
      // edge-tiling, and toggling it back on re-applies the override.
      const settings = this.settings;
      // Unreachable in practice (getSettings() throws on a missing schema rather
      // than returning null); kept for type-narrowing. Throwing rather than
      // returning routes it through the same restore path as any other failure.
      if (!settings) throw new Error("enable: settings unavailable");
      for (const key of ["tiling-mode-enabled", "disable-edge-tiling"]) {
        settings.connectObject(`changed::${key}`, () => this._reconcileOverridesFor(key), this);
      }

      this.configMgr = new ConfigManager(this);
      // Before anything reads a config file.
      const setAside = migrateConfig(this.configMgr, settings);
      if (setAside.length > 0) {
        Main.notify(
          _("Forge moved its config files to ~/.config/forge"),
          `${_("These old files were left for you to compare and delete:")}\n${setAside.join("\n")}`
        );
      }

      // Initialize config sync - imports from files if they exist
      this.configSync = new ConfigSync({
        configMgr: this.configMgr,
        settings: this.settings,
        kbdSettings: this.kbdSettings,
      });
      this.configSync.init();
      notifyConfigProblems({ configMgr: this.configMgr, configSync: this.configSync });

      this.theme = new ExtensionThemeManager(this);
      this.extWm = new WindowManager(this);
      this.keybindings = new Keybindings(this);
      this.cheatsheet = new Cheatsheet(this);
      this.keybindings.cheatsheet = this.cheatsheet;

      this._onSessionModeChanged(Main.sessionMode);
      Main.sessionMode.connectObject("updated", this._onSessionModeChanged.bind(this), this);

      this.theme.syncSettingsToCss();
      this.theme.reloadStylesheet();
      this.extWm.enable();
    } catch (e) {
      // disable() is the single source of truth for teardown: it restores
      // _savedSettings and drops whatever was constructed before the throw (every
      // member access there is optional-chained, so partial state is fine).
      try {
        this.disable();
      } catch (cleanupError) {
        Logger.error(`enable: cleanup after failed enable also failed: ${cleanupError}`);
      }
      throw e;
    }
    Logger.info(`enable: finalized vars`);
  }

  /**
   * The cached Gio.Settings for an override's schema, or null when the schema or
   * key is absent. Constructing Gio.Settings for an absent schema, or reading/
   * writing an absent key, raises a C-level g_error that TERMINATES gnome-shell
   * and is NOT a catchable JS exception (forge-rj4x), so the probe is a crash
   * guard, not optional. On a normal GNOME 45+ desktop every schema/key is
   * present, so this is a no-op guard.
   */
  _gnomeSettingsFor(desc) {
    if (!this._gnomeSettings) return null; // already disabled
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(desc.schemaId, true);
    if (!schema || !schema.has_key(desc.key)) {
      Logger.warn(`Skipping GNOME override: ${desc.schemaId} '${desc.key}' is unavailable`);
      return null;
    }
    if (!this._gnomeSettings.has(desc.schemaId)) {
      this._gnomeSettings.set(desc.schemaId, new Gio.Settings({ schemaId: desc.schemaId }));
    }
    return this._gnomeSettings.get(desc.schemaId) ?? null;
  }

  _readSnapshot() {
    return parseSnapshot(this.settings?.get_string(SNAPSHOT_KEY) ?? "");
  }

  _writeSnapshot(snapshot) {
    const text = Object.keys(snapshot).length > 0 ? JSON.stringify(snapshot) : "";
    this.settings?.set_string(SNAPSHOT_KEY, text);
  }

  /**
   * Apply one GNOME settings override: persist its original value in the
   * snapshot BEFORE writing the override, so an exit that skips disable() can't
   * lose it (forge-7t96). An original already in the snapshot was left there by
   * such an exit and is kept while the current value is still the override.
   * Otherwise the original is captured fresh, so a runtime re-apply (forge-abk),
   * or a value the user set in GNOME before that exit, is the one restored.
   */
  _applyOverride(desc) {
    if (!this._savedSettings) return; // already disabled
    const gsettings = this._gnomeSettingsFor(desc);
    if (!gsettings) return;
    const id = overrideId(desc);
    const snapshot = this._readSnapshot();
    const current = gsettings[getterFor(desc)](desc.key);
    const leftApplied = id in snapshot && isOverrideValue(desc, current);
    if (!leftApplied) {
      snapshot[id] = current;
      this._writeSnapshot(snapshot);
    }
    gsettings[setterFor(desc)](desc.key, desc.newValue);
    this._savedSettings.push({ desc, gsettings, original: snapshot[id] });
  }

  /**
   * Write an override's original back, unless the live value is no longer the
   * override value: then the user changed the key in GNOME while it was
   * overridden, and their value is kept (forge-6rce). A user who sets the key
   * to the override value itself (e.g. clears a binding) gets the original back.
   */
  _writeBackOriginal(desc, gsettings, original) {
    if (isOverrideValue(desc, gsettings[getterFor(desc)](desc.key))) {
      gsettings[setterFor(desc)](desc.key, original);
    }
  }

  /**
   * Restore one override to its saved original (see _writeBackOriginal), drop
   * it from _savedSettings and the snapshot (so a later re-apply re-captures the
   * current value). Also
   * restores an original that only the snapshot holds (applied in an earlier
   * session that exited uncleanly). The cached Gio.Settings in _gnomeSettings is
   * kept for possible re-apply (forge-abk).
   */
  _restoreOverride(desc) {
    if (!this._savedSettings) return; // already disabled
    const id = overrideId(desc);
    const snapshot = this._readSnapshot();
    const idx = this._savedSettings.findIndex((s) => s.desc === desc);
    if (idx >= 0) {
      const saved = this._savedSettings[idx];
      this._writeBackOriginal(desc, saved.gsettings, saved.original);
      this._savedSettings.splice(idx, 1);
    } else if (id in snapshot) {
      const gsettings = this._gnomeSettingsFor(desc);
      if (gsettings) this._writeBackOriginal(desc, gsettings, snapshot[id]);
    } else {
      return;
    }
    delete snapshot[id];
    this._writeSnapshot(snapshot);
  }

  _isOverrideSaved(desc) {
    if (!this._savedSettings) return false; // already disabled
    return this._savedSettings.some((s) => s.desc === desc);
  }

  /**
   * forge-abk: when a gating Forge setting changes at runtime, apply or restore
   * each override it gates. _applyOverride/_restoreOverride write GNOME (mutter)
   * gsettings and only Forge's snapshot key, which no reconcile listener watches,
   * so this cannot re-enter via the change signal. Across a toggle-off → (user
   * changes GNOME) → toggle-on cycle the user's latest GNOME value wins
   * (re-captured on re-apply).
   */
  _reconcileOverridesFor(changedKey) {
    const settings = this.settings;
    if (!this._savedSettings || !this._gnomeSettings || !settings) return; // already disabled
    try {
      for (const desc of overridesGatedBy(changedKey)) {
        const action = reconcileAction(desc, settings, this._isOverrideSaved(desc));
        if (action === "apply") this._applyOverride(desc);
        else if (action === "restore") this._restoreOverride(desc);
      }
    } catch (e) {
      Logger.warn(`Failed to reconcile GNOME overrides for '${changedKey}': ${e}`);
    }
  }

  disable() {
    Logger.info("disable");

    // See session mode unlock-dialog explanation on _onSessionModeChanged()
    Main.sessionMode.disconnectObject(this);

    // forge-abk: drop the runtime override-reconcile listeners BEFORE restoring,
    // so a settings write during teardown can't re-enter the reconcile handler.
    this.settings?.disconnectObject(this);

    // Restore GNOME settings and keybindings (#461, #288)
    if (this._savedSettings) {
      try {
        for (const { desc, gsettings, original } of this._savedSettings) {
          this._writeBackOriginal(desc, gsettings, original);
        }
        // Every key holds its original or the user's own value; a failed write
        // above leaves the snapshot for the next enable() to restore from.
        this._writeSnapshot({});
        Logger.info("Restored GNOME settings and keybindings");
      } catch (e) {
        Logger.warn(`Failed to restore GNOME settings: ${e}`);
      }
      this._savedSettings = null;
      this._gnomeSettings = null;
    }

    this._removeIndicator();
    this.extWm?.disable();
    this.keybindings?.disable();
    this.cheatsheet?.destroy();
    this.configSync?.destroy();
    this.keybindings = null;
    this.cheatsheet = null;
    this.extWm = null;
    this.theme?.unloadStylesheet();
    this.theme = null;
    this.configMgr = null;
    this.configSync = null;
    this.settings = null;
    this.kbdSettings = null;
    // forge-l2f7: clear Logger's module-level settings ref last (all Logger use
    // above still needs it). Counterpart to Logger.init() in enable().
    Logger.destroy();
  }

  _onSessionModeChanged(session) {
    // forge-aggo: check unlock-dialog FIRST. Real GNOME emits the lock screen as
    // {currentMode:"unlock-dialog", parentMode:"user"}, so a leading
    // `parentMode === "user"` test wins on lock and this teardown never runs —
    // leaving keybindings registered and the indicator visible on the lock screen.
    if (session.currentMode === "unlock-dialog") {
      // Keep running on lock screen so the window tree persists in memory; only
      // disable keybindings here (re-enabled on user session). Shutting the whole
      // extension down on lock was rejected under GNOME 45 session-mode review.
      // https://gjs.guide/extensions/review-guidelines/review-guidelines.html#session-modes
      Logger.info("lock-screen on session change");
      this.keybindings?.disable();
      this._removeIndicator();
    } else if (session.currentMode === "user" || session.parentMode === "user") {
      Logger.info("user on session change");
      this._addIndicator();
      this.keybindings?.enable();
    }
  }

  _addIndicator() {
    // Bug #354: repeated "user" session updates must not stack duplicate
    // menu toggles; _removeIndicator nulls this.indicator on lock.
    if (this.indicator) return;
    this.indicator = new FeatureIndicator(this);
    this.indicator.quickSettingsItems.push(new FeatureMenuToggle(this));
    Main.panel.statusArea.quickSettings.addExternalIndicator(this.indicator);
  }

  _removeIndicator() {
    this.indicator?.quickSettingsItems.forEach((item) => item.destroy());
    this.indicator?.destroy();
    this.indicator = null;
  }
}
