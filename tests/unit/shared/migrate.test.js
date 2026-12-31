import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ConfigManager } from "../../../lib/shared/settings.js";
import { migrateConfig } from "../../../lib/shared/migrate.js";
import { Logger } from "../../../lib/shared/logger.js";
import { File, Settings } from "../../mocks/gnome/Gio.js";
import { memoryFile } from "../../mocks/helpers/stylesheets.js";

// v2026.12 moves every user file directly into ~/.config/forge. The old file is
// renamed aside in its own directory, never overwritten, and reported when the
// user should look at it.

const conf = "/home/test/.config/forge";
const rule = (wmClass) => ({ wmClass, mode: "float" });

/** In-memory files by path; a path never written doesn't exist. */
let disk;
function onDisk(path, content, { symlink = false, mtime = 0 } = {}) {
  const file = memoryFile(path, content);
  file.symlink = symlink;
  file.query_info = vi.fn(() => ({
    get_is_symlink: () => file.symlink,
    get_attribute_uint64: () => Math.floor(mtime),
    get_attribute_uint32: () => Math.round((mtime % 1) * 1000000),
  }));
  file.get_parent = () => fileAt(path.slice(0, path.lastIndexOf("/")));
  file.move = vi.fn((dest) => {
    onDisk(dest.get_path(), file.content(), { symlink: file.symlink });
    onDisk(path, undefined);
    return true;
  });
  file.copy = vi.fn((dest) => {
    onDisk(dest.get_path(), file.content());
    return true;
  });
  disk.set(path, file);
  return file;
}
const fileAt = (path) => disk.get(path) ?? onDisk(path, undefined);
const contentAt = (path) => fileAt(path).content();

beforeEach(() => {
  disk = new Map();
  vi.spyOn(File, "new_for_path").mockImplementation((path) => fileAt(path));
  // The bundled files the converters compare against.
  onDisk("/ext/config/windows.json", JSON.stringify({ overrides: [rule("A"), rule("B")] }));
  onDisk(
    "/ext/config/windows-legacy.json",
    JSON.stringify({ releases: [{ release: "old", rules: [rule("A"), rule("B")] }] })
  );
  onDisk("/ext/stylesheet.css", ".window-tiled-border { border-width: 3px; }");
});
afterEach(() => vi.restoreAllMocks());

function run(settings = new Settings()) {
  const configMgr = new ConfigManager({ dir: { get_path: () => "/ext" } });
  return { setAside: migrateConfig(configMgr, settings), settings };
}

describe("migrateConfig", () => {
  it("moves settings.json and keybindings.json up out of config/", () => {
    onDisk(`${conf}/config/settings.json`, '{"version":1}');
    onDisk(`${conf}/config/keybindings.json`, '{"version":2}');

    const { setAside, settings } = run();

    expect(contentAt(`${conf}/settings.json`)).toBe('{"version":1}');
    expect(contentAt(`${conf}/keybindings.json`)).toBe('{"version":2}');
    expect(contentAt(`${conf}/config/settings.json`)).toBeUndefined();
    expect(setAside).toEqual([]);
    expect(settings.get_uint("config-version")).toBe(1);
  });

  it("converts windows.json and stylesheet.css and renames them .migrated", () => {
    onDisk(`${conf}/config/windows.json`, JSON.stringify({ overrides: [rule("A"), rule("C")] }));
    onDisk(
      `${conf}/stylesheet/forge/stylesheet.css`,
      ".window-tiled-border { border-width: 9px; }"
    );

    const { setAside } = run();

    expect(JSON.parse(contentAt(`${conf}/rules.json`))).toEqual({
      $comment: expect.stringContaining("docs/user/rules.md"),
      overrides: [rule("C")],
      disabledDefaults: [rule("B")],
    });
    expect(contentAt(`${conf}/overrides.css`)).toContain("border-width: 9px");
    expect(contentAt(`${conf}/config/windows.json`)).toBeUndefined();
    expect(contentAt(`${conf}/config/windows.json.migrated`)).toBeDefined();
    expect(contentAt(`${conf}/stylesheet/forge/stylesheet.css.migrated`)).toBeDefined();
    expect(setAside).toEqual([]);
  });

  it("lists an old stylesheet it could read only in part", () => {
    onDisk(
      `${conf}/stylesheet/forge/stylesheet.css`,
      ".window-tiled-border { border-width: 9px; }\n}\n.window-tiled-border { border-color: red; }"
    );

    const { setAside } = run();

    expect(contentAt(`${conf}/overrides.css`)).toContain("border-width: 9px");
    expect(setAside).toEqual([`${conf}/stylesheet/forge/stylesheet.css.migrated`]);
  });

  it.each([
    ["settings.json", "config/settings.json"],
    ["rules.json", "config/windows.json"],
    ["overrides.css", "stylesheet/forge/stylesheet.css"],
  ])("keeps an existing %s and sets the old file aside unread", (name, oldPath) => {
    onDisk(`${conf}/${oldPath}`, "old");
    onDisk(`${conf}/${name}`, "new");

    const { setAside } = run();

    expect(contentAt(`${conf}/${name}`)).toBe("new");
    expect(contentAt(`${conf}/${oldPath}.migrated`)).toBe("old");
    expect(setAside).toEqual([`${conf}/${oldPath}.migrated`]);
  });

  // An older Forge, after a downgrade, exports to the old path and records it (forge-87rd).
  it.each(["settings", "keybindings"])("the %s.json an older Forge synced last wins", (name) => {
    onDisk(`${conf}/config/${name}.json`, "exported after the downgrade", { mtime: 5.2 });
    onDisk(`${conf}/${name}.json`, "from before", { mtime: 5.1 });
    const settings = new Settings();
    settings.set_uint("config-version", 1);
    settings.set_string("config-sync-mtimes", JSON.stringify({ [name]: 5200000 }));

    const { setAside } = run(settings);

    expect(contentAt(`${conf}/${name}.json`)).toBe("exported after the downgrade");
    expect(contentAt(`${conf}/${name}.json.migrated`)).toBe("from before");
    expect(contentAt(`${conf}/config/${name}.json`)).toBeUndefined();
    expect(setAside).toEqual([`${conf}/${name}.json.migrated`]);
  });

  // v2026.11 records the old-path file at every start, downgrade or not.
  it("on the first upgrade a settings.json the user put at the new path wins", () => {
    onDisk(`${conf}/config/settings.json`, "this machine's", { mtime: 5 });
    onDisk(`${conf}/settings.json`, "from the dotfiles", { mtime: 9 });
    const settings = new Settings();
    settings.set_string("config-sync-mtimes", JSON.stringify({ settings: 5000000 }));

    const { setAside } = run(settings);

    expect(contentAt(`${conf}/settings.json`)).toBe("from the dotfiles");
    expect(setAside).toEqual([`${conf}/config/settings.json.migrated`]);
  });

  it("an old-layout settings.json from elsewhere does not win, however new", () => {
    onDisk(`${conf}/config/settings.json`, "a stale checkout", { mtime: 9 });
    onDisk(`${conf}/settings.json`, "the user's", { mtime: 5 });
    const settings = new Settings();
    settings.set_uint("config-version", 1);
    settings.set_string("config-sync-mtimes", JSON.stringify({ settings: 5000000 }));

    run(settings);

    expect(contentAt(`${conf}/settings.json`)).toBe("the user's");
  });

  it("never overwrites an earlier set-aside copy", () => {
    onDisk(`${conf}/config/windows.json.migrated`, "the user's rules");
    onDisk(`${conf}/config/windows.json`, "an older Forge's defaults");
    onDisk(`${conf}/rules.json`, "{}");

    const { setAside } = run();

    expect(contentAt(`${conf}/config/windows.json.migrated`)).toBe("the user's rules");
    expect(contentAt(`${conf}/config/windows.json.migrated.2`)).toBe("an older Forge's defaults");
    expect(setAside).toEqual([`${conf}/config/windows.json.migrated.2`]);
  });

  it("sets aside, and reports, a windows.json it can't read", () => {
    vi.spyOn(Logger, "error").mockImplementation(() => {});
    onDisk(`${conf}/config/windows.json`, "{ broken");

    const { setAside, settings } = run();

    expect(contentAt(`${conf}/rules.json`)).toBeUndefined();
    expect(setAside).toEqual([`${conf}/config/windows.json.bak`]);
    expect(settings.get_uint("config-version")).toBe(1);
  });

  // Moving a relative symlink breaks it, and moving a file through a linked
  // directory takes it out of the dotfiles repo; renaming within the directory
  // does neither.
  it.each([
    ["the file", `${conf}/config/settings.json`],
    ["its directory", `${conf}/config`],
  ])("copies a settings.json when %s is a symlink, and reports it", (_what, linked) => {
    onDisk(`${conf}/config`, "", { symlink: linked === `${conf}/config` });
    const old = onDisk(`${conf}/config/settings.json`, "mine", {
      symlink: linked === `${conf}/config/settings.json`,
    });

    const { setAside } = run();

    expect(contentAt(`${conf}/settings.json`)).toBe("mine");
    expect(old.copy).toHaveBeenCalled();
    expect(old.move.mock.calls[0][0].get_path()).toBe(`${conf}/config/settings.json.migrated`);
    expect(setAside).toEqual([`${conf}/config/settings.json.migrated`]);
  });

  it("migrates old-layout files that arrive after the first start", () => {
    const { settings } = run();
    expect(settings.get_uint("config-version")).toBe(1);
    onDisk(`${conf}/config/settings.json`, "from a dotfiles checkout");

    run(settings);

    expect(contentAt(`${conf}/settings.json`)).toBe("from a dotfiles checkout");
  });

  it("retries a part that failed on the next start, without counting the step", () => {
    vi.spyOn(Logger, "error").mockImplementation(() => {});
    const old = onDisk(`${conf}/config/settings.json`, "mine");
    old.move = vi.fn(() => {
      throw new Error("GLib.Error g-io-error-quark: Permission denied");
    });
    onDisk(`${conf}/config/keybindings.json`, "keys");

    const { settings } = run();

    // The other files still move.
    expect(contentAt(`${conf}/keybindings.json`)).toBe("keys");
    expect(settings.get_uint("config-version")).toBe(0);

    onDisk(`${conf}/config/settings.json`, "mine");
    run(settings);

    expect(contentAt(`${conf}/settings.json`)).toBe("mine");
    expect(settings.get_uint("config-version")).toBe(1);
  });

  it("leaves a newer config-version alone", () => {
    const settings = new Settings();
    settings.set_uint("config-version", 7);

    run(settings);

    expect(settings.get_uint("config-version")).toBe(7);
  });
});
