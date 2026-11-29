import { vi } from "vitest";
import { File } from "../gnome/Gio.js";

/**
 * An in-memory file: query_exists/load_contents read the current content,
 * replace_contents stores it. `css` undefined means the file does not exist yet.
 * `file.content()` returns what is on "disk".
 * @param {string} path
 * @param {string} [css]
 */
export function memoryFile(path, css) {
  const file = new File(path);
  let content = css;
  file.query_exists = vi.fn(() => content !== undefined);
  file.load_contents = vi.fn(() => [true, new TextEncoder().encode(content ?? ""), null]);
  file.replace_contents = vi.fn((bytes) => {
    if (!file._writable) throw new Error("GLib.Error g-io-error-quark: Permission denied");
    content = new TextDecoder().decode(bytes);
    return [true, null];
  });
  file.move = vi.fn((dest) => {
    file.movedTo = dest.get_path();
    content = undefined;
    return true;
  });
  file.content = () => content;
  return file;
}

/**
 * A ThemeManagerBase configMgr over in-memory files.
 * @param {{ bundled?: string, overrides?: string, legacy?: string }} css
 */
export function themeConfig({ bundled = "", overrides, legacy } = {}) {
  return {
    defaultStylesheetFile: memoryFile("/ext/stylesheet.css", bundled),
    overridesFile: memoryFile("/conf/forge/stylesheet/forge/overrides.css", overrides),
    legacyStylesheetFile: memoryFile("/conf/forge/stylesheet/forge/stylesheet.css", legacy),
  };
}
