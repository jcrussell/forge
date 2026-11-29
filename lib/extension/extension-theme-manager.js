import GObject from "gi://GObject";

import St from "gi://St";

import { ThemeManagerBase } from "../shared/theme.js";
import { Logger } from "../shared/logger.js";

export class ExtensionThemeManager extends ThemeManagerBase {
  static {
    GObject.registerClass(this);
  }

  /**
   * @param {import("../../extension.js").default} extension
   */
  constructor(extension) {
    super(extension);
    this.metadata = extension.metadata;
    /** @type {import('gi://Gio').default.File[]} the stylesheets this manager loaded */
    this._loaded = [];
  }

  _theme() {
    return St.ThemeContext.get_for_stage(
      /** @type {import('gi://Clutter').default.Stage} */ (global.stage)
    ).get_theme();
  }

  /**
   * Load overrides.css, then the bundled stylesheet. St prepends each stylesheet it
   * loads (st_theme_load_stylesheet, st-theme.c) and reads a node's properties from
   * the last match back, so at equal specificity the stylesheet loaded FIRST wins.
   * GNOME has already loaded the bundled file before enable(); unload it so it goes
   * in after the overrides. Each load is guarded on its own, so a missing or broken
   * overrides file can't leave Forge with no stylesheet (forge-jvgj).
   */
  reloadStylesheet() {
    const theme = this._theme();
    const bundled = this.configMgr.defaultStylesheetFile;
    const overrides = this.configMgr.overridesFile;

    this.unloadStylesheet();
    if (bundled) this._unload(theme, bundled);

    if (overrides?.query_exists(null)) this._load(theme, overrides);
    if (bundled) this._load(theme, bundled);
  }

  /**
   * Unload what reloadStylesheet() loaded, so disable() doesn't leak theme state
   * (forge-wwn8).
   */
  unloadStylesheet() {
    if (this._loaded.length === 0) return;
    const theme = this._theme();
    for (const file of this._loaded) this._unload(theme, file);
    this._loaded = [];
  }

  _load(theme, file) {
    try {
      theme.load_stylesheet(file);
      this._loaded.push(file);
    } catch (e) {
      Logger.error(`${this.metadata.uuid} - could not load ${file.get_path?.()}: ${e}`);
    }
  }

  _unload(theme, file) {
    try {
      theme.unload_stylesheet(file);
    } catch (e) {
      Logger.error(`${this.metadata.uuid} - could not unload ${file.get_path?.()}: ${e}`);
    }
  }
}
