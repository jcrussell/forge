import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { ConfigManager } from "../../../lib/shared/settings.js";
import { Logger } from "../../../lib/shared/logger.js";
import { memoryFile } from "../../mocks/helpers/stylesheets.js";

// rules.json holds only the user's side of the window rules: their own rules
// and the bundled ones they turned off. The bundled rules apply otherwise
// (forge-2rpc).

const rule = (wmClass, mode = "float") => ({ wmClass, mode });
/** The rules a written rules.json holds, after checking its link to the user guide. */
const rulesIn = (json) => {
  const { $comment, ...rules } = JSON.parse(json);
  expect($comment).toContain("docs/user/rules.md");
  return rules;
};
// Two releases before v2026.12: [A, B, Gone], then [A, B, C] (Gone dropped, C added).
const [A, B, C, Gone] = [rule("A"), rule("B"), rule("C"), rule("Gone")];
// Added after v2026.12's history was frozen.
const D = rule("D");
const steam = rule("steam");
const history = {
  releases: [
    { release: "old", rules: [A, B, Gone] },
    { release: "newer", rules: [A, B, C] },
  ],
};

function makeConfig({ user, legacy, bundled = [A, B, C, D] } = {}) {
  const configMgr = new ConfigManager({ dir: { get_path: () => "/ext" } });
  const json = (value) => (value === undefined ? undefined : JSON.stringify(value));
  const files = {
    bundled: memoryFile("/ext/config/windows.json", json({ overrides: bundled })),
    history: memoryFile("/ext/config/windows-legacy.json", json(history)),
    user: memoryFile("/conf/forge/rules.json", json(user)),
    legacy: memoryFile("/conf/forge/config/windows.json", json(legacy)),
  };
  const byName = { "rules.json": files.user };
  configMgr._getConfigPath = (name) => byName[name];
  configMgr._getConfigFile = (name) => (byName[name].content() === undefined ? null : byName[name]);
  for (const [name, file] of [
    ["defaultWindowConfigFile", files.bundled],
    ["legacyWindowRulesFile", files.history],
  ]) {
    Object.defineProperty(configMgr, name, { get: () => file, configurable: true });
  }
  const written = () => rulesIn(files.user.content());
  // lib/shared/migrate.js runs this at enable() and moves windows.json aside.
  const migrate = () => configMgr.convertLegacyWindowRules(files.legacy);
  return { configMgr, files, written, migrate };
}

afterEach(() => vi.restoreAllMocks());

describe("forge-2rpc: window rules layer the user's file over the bundled rules", () => {
  it("applies the bundled rules when the user has no file", () => {
    const { configMgr } = makeConfig();
    expect(configMgr.windowProps).toEqual({ overrides: [A, B, C, D] });
  });

  it("applies the user's rules and every bundled rule they didn't turn off", () => {
    const { configMgr } = makeConfig({ user: { overrides: [steam], disabledDefaults: [B] } });
    expect(configMgr.windowProps).toEqual({ overrides: [steam, A, C, D] });
  });

  it("names what does not apply in the user's file (forge-43j7)", () => {
    const { configMgr, files } = makeConfig({ user: { overrides: [steam] } });
    const ignored = (text) => {
      files.user.replace_contents(new TextEncoder().encode(text));
      return configMgr.windowRulesProblem?.ignored;
    };
    const inRule = (fields) => ignored(`{"overrides": [{"mode": "float", ${fields}}]}`);
    expect(configMgr.windowRulesProblem).toBeNull();
    expect(ignored('{"overrides": [{"wmClass": "a"},]}')).toEqual([]);
    expect(ignored('{"rules": []}')).toEqual([]);
    expect(inRule('"wmClass": 7')).toEqual(["overrides[0]"]);
    expect(inRule('"wmclass": "a"')).toEqual(["overrides[0]"]);
    expect(inRule('"wmClass": "a", "mode": "floating"')).toEqual(["overrides[0]"]);
    expect(inRule('"wmClass": "a", "wmtitle": "b"')).toEqual(["overrides[0].wmtitle"]);
    expect(ignored('{"overrides": [], "disabledDefault": []}')).toEqual(["disabledDefault"]);
    expect(ignored('{"overrides": [null], "disabledDefaults": [{"wmClass": "A"}]}')).toEqual([
      "overrides[0]",
      "disabledDefaults[0]",
    ]);
    expect(ignored('{"overrides": [], "disabledDefaults": {}}')).toEqual(["disabledDefaults"]);
    expect(inRule('"wmClass": null, "wmId": 3')).toBeUndefined();
    expect(ignored("\n")).toBeUndefined();
    expect(makeConfig().configMgr.windowRulesProblem).toBeNull();
  });

  it("raises no alarm for the bundled rules", () => {
    const { overrides } = JSON.parse(readFileSync("config/windows.json", "utf8"));
    expect(makeConfig({ user: { overrides } }).configMgr.windowRulesProblem).toBeNull();
  });

  it("saves only the difference from the bundled rules", () => {
    const { configMgr, written } = makeConfig();

    configMgr.windowProps = { overrides: [...configMgr.windowProps.overrides, steam] };

    expect(written()).toEqual({ overrides: [steam] });
  });

  it("keeps a name in the file that Forge doesn't know (forge-w0r6)", () => {
    const { configMgr, written } = makeConfig({ user: { overrides: [], disabledDefault: [B] } });
    configMgr.windowProps = { overrides: [...configMgr.windowProps.overrides, steam] };
    expect(written()).toEqual({ overrides: [steam], disabledDefault: [B] });
  });

  it("records a removed bundled rule as turned off, and adding it back clears that", () => {
    const { configMgr, written } = makeConfig();
    const props = configMgr.windowProps;

    configMgr.windowProps = { overrides: props.overrides.filter((o) => o.wmClass !== "B") };
    expect(written()).toEqual({ overrides: [], disabledDefaults: [B] });
    expect(configMgr.windowProps.overrides).toEqual([A, C, D]);

    // A toggle re-adds a rule as a fresh object with wmId undefined (forge-xgrn).
    configMgr.windowProps = {
      overrides: [...configMgr.windowProps.overrides, { ...B, wmId: undefined }],
    };
    expect(written()).toEqual({ overrides: [] });
  });

  it("leaves no difference after Reset", () => {
    const { configMgr, written } = makeConfig({
      user: { overrides: [steam], disabledDefaults: [B] },
    });

    configMgr.windowProps = configMgr.loadDefaultWindowConfigContents();

    expect(written()).toEqual({ overrides: [] });
  });

  // Defaults are turned off by their absence, so a list merged without them must
  // never be saved: a later successful read would turn every default off.
  it("doesn't save while the bundled rules can't be read", () => {
    vi.spyOn(Logger, "error").mockImplementation(() => {});
    const { configMgr, files } = makeConfig({ user: { overrides: [], disabledDefaults: [B] } });
    const readBundled = files.bundled.load_contents;
    files.bundled.load_contents = vi.fn(() => {
      throw new Error("GLib.Error g-io-error-quark: No such file");
    });
    const props = configMgr.windowProps;
    files.bundled.load_contents = readBundled;

    configMgr.windowProps = { overrides: [...props.overrides, steam] };

    expect(JSON.parse(files.user.content())).toEqual({ overrides: [], disabledDefaults: [B] });
  });

  it("keeps defaults turned off that this release's bundled rules don't have", () => {
    const newer = rule("FromANewerRelease");
    const { configMgr, written } = makeConfig({
      user: { overrides: [], disabledDefaults: [newer] },
    });

    configMgr.windowProps = { overrides: [...configMgr.windowProps.overrides, steam] };

    expect(written()).toEqual({ overrides: [steam], disabledDefaults: [newer] });
  });

  it("ignores malformed disabled defaults", () => {
    const { configMgr } = makeConfig({
      user: { overrides: [], disabledDefaults: [null, { wmClass: 7 }, B] },
    });
    expect(configMgr.windowProps).toEqual({ overrides: [A, C, D] });
  });
});

describe("forge-2rpc: a pre-v2026.12 windows.json migrates to rules.json", () => {
  // Copied from "newer", then the user deleted B (Super+Shift+c on a tile rule does
  // that) and added steam. D came later.
  it("keeps the user's deletions and rules, and applies rules added since", () => {
    const { configMgr, files, written, migrate } = makeConfig({
      legacy: { overrides: [A, C, steam] },
    });

    expect(migrate()).toBe(true);
    expect(configMgr.windowProps).toEqual({ overrides: [steam, A, C, D] });
    expect(written()).toEqual({ overrides: [steam], disabledDefaults: [B] });
  });

  // A copy of "old" lacks C because it predates C, not because the user deleted it;
  // its copy of Gone was a default Forge has since dropped.
  it("applies rules shipped after the copy was made and drops ones Forge removed", () => {
    const { configMgr, written, migrate } = makeConfig({
      legacy: { overrides: [A, B, Gone, steam] },
    });
    migrate();

    expect(configMgr.windowProps).toEqual({ overrides: [steam, A, B, C, D] });
    expect(written()).toEqual({ overrides: [steam] });
  });

  // A user rule that equals a later default must not make the copy look newer, or
  // every default in between would count as deleted.
  it("isn't misled by a user rule that a later release bundled", () => {
    const { configMgr, written, migrate } = makeConfig({ legacy: { overrides: [A, B, Gone, D] } });
    migrate();

    expect(configMgr.windowProps).toEqual({ overrides: [A, B, C, D] });
    expect(written()).toEqual({ overrides: [] });
  });

  it("keeps a removed default the user added back", () => {
    const { configMgr, written, migrate } = makeConfig({ legacy: { overrides: [A, B, C, Gone] } });
    migrate();

    expect(configMgr.windowProps.overrides).toContainEqual(Gone);
    expect(written()).toEqual({ overrides: [Gone] });
  });

  it("reports a windows.json it can't read, writing nothing", () => {
    vi.spyOn(Logger, "error").mockImplementation(() => {});
    const { configMgr, files, migrate } = makeConfig({ legacy: {} });
    files.legacy.load_contents = vi.fn(() => [true, new TextEncoder().encode("{ broken"), null]);

    expect(migrate()).toBe("unreadable");
    expect(configMgr.windowProps).toEqual({ overrides: [A, B, C, D] });
    expect(files.user.content()).toBeUndefined();
  });

  it("waits for a start where the bundled rules and their history can be read", () => {
    const { files, migrate } = makeConfig({ legacy: { overrides: [A] } });
    files.history.load_contents = vi.fn(() => [true, new TextEncoder().encode("{}"), null]);

    expect(migrate()).toBe(false);
    expect(files.user.content()).toBeUndefined();
  });
});

// The real bundled rules and their history (config/windows.json, windows-legacy.json).
describe("forge-2rpc: migrating a v2026.11.0 windows.json with the real bundled rules", () => {
  const repo = new URL("../../..", import.meta.url).pathname;
  const read = (path) => JSON.parse(readFileSync(`${repo}/${path}`, "utf8"));
  const bundled = read("config/windows.json").overrides;
  const releases = read("config/windows-legacy.json").releases;
  const known = releases.at(-1).rules; // v2026.11.0
  const isKnown = (r) => known.some((k) => JSON.stringify(k) === JSON.stringify(r));

  it("has every current rule in v2026.11.0's except the ones added since", () => {
    const added = bundled.filter((r) => !isKnown(r));
    expect(added.map((r) => r.wmTitle)).toEqual(["About Mozilla Firefox", "!Mozilla Firefox"]);
  });

  // Super+Shift+c on Chrome deleted its bundled tile rule from the copy.
  /** Migrate a windows.json holding `copy` against the real files. */
  function migrate(copy) {
    const configMgr = new ConfigManager({ dir: { get_path: () => repo } });
    const user = memoryFile("/conf/rules.json");
    const legacy = memoryFile("/conf/windows.json", JSON.stringify({ overrides: copy }));
    const byName = { "rules.json": user };
    configMgr._getConfigPath = (name) => byName[name];
    configMgr._getConfigFile = (name) =>
      byName[name].content() === undefined ? null : byName[name];
    // Gio here is a mock, so hand it the real files' contents.
    for (const [name, path] of [
      ["defaultWindowConfigFile", "config/windows.json"],
      ["legacyWindowRulesFile", "config/windows-legacy.json"],
    ]) {
      const file = memoryFile(path, readFileSync(`${repo}/${path}`, "utf8"));
      Object.defineProperty(configMgr, name, { get: () => file });
    }

    configMgr.convertLegacyWindowRules(legacy);
    const rules = configMgr.windowProps.overrides;
    return { rules, written: rulesIn(user.content()) };
  }

  it("keeps a deleted default off and applies the rules added since", () => {
    const chromeTile = bundled.find((r) => r.wmClass === "Google-chrome" && r.mode === "tile");
    const { rules, written } = migrate(
      known.filter((r) => r.wmClass !== chromeTile.wmClass || r.mode !== "tile")
    );

    expect(rules).not.toContainEqual(chromeTile);
    expect(rules).toEqual(expect.arrayContaining(bundled.filter((r) => !isKnown(r))));
    expect(written).toEqual({ overrides: [], disabledDefaults: [chromeTile] });
  });

  it.each(releases.map((r) => [r.release, r.rules]))(
    "migrates an unedited %s windows.json to no difference",
    (_release, copy) => {
      expect(migrate(copy).written).toEqual({ overrides: [] });
    }
  );

  it("applies only the rules added since v2026.11.0 to an emptied windows.json", () => {
    const { rules } = migrate([]);

    expect(rules).toEqual(bundled.filter((r) => !isKnown(r)));
  });

  // A Picture-in-Picture rule is a common hand edit, and a later release bundles it.
  it("isn't misled by a hand-added rule a later release bundled", () => {
    const v48 = releases.find((r) => r.release.startsWith("v48")).rules;
    const pip = { wmTitle: "Picture-in-Picture", mode: "float" };
    expect(known).toContainEqual(pip);

    expect(migrate([...v48, pip]).written).toEqual({ overrides: [] });
  });
});
