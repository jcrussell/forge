import { describe, it, expect } from "vitest";
import { accelStrvFromInput, findAccelConflicts } from "../../../lib/prefs/keyboard-accel.js";

// Tiny fakes for the Gtk/Gdk accelerator API. Known names parse to their real
// keyval and modifier mask (Shift 1, Super 1 << 26); anything else ("bogus")
// parses to key 0 (invalid). unicode mirrors Gdk.keyval_to_unicode: nonzero for
// keys that type a character, 0 for function, Print and media keys.
const KEYVALS = {
  a: 0x61,
  b: 0x62,
  x: 0x78,
  space: 0x20,
  F12: 0xffc9,
  Print: 0xff61,
  XF86AudioPlay: 0x1008ff14,
};
const MODS = { "": 0, "<Shift>": 1, "<Super>": 1 << 26 };
const UNICODE = { 0x61: 0x61, 0x62: 0x62, 0x78: 0x78, 0x20: 0x20 };

const gtk = {
  parse: (x) => {
    const [, mod, keyName] = x.match(/^((?:<[^>]*>)?)(.*)$/);
    const key = (MODS[mod] !== undefined && KEYVALS[keyName]) || 0;
    return [key !== 0, key, key !== 0 ? MODS[mod] : 0];
  },
  valid: (key) => key !== 0,
  name: (key, mods) => {
    const mod = Object.keys(MODS).find((m) => MODS[m] === mods);
    return mod + Object.keys(KEYVALS).find((k) => KEYVALS[k] === key);
  },
  unicode: (key) => UNICODE[key] ?? 0,
};

describe("accelStrvFromInput (forge-f5sl)", () => {
  it("reports invalid for a bogus token and yields no strv (no partial save)", () => {
    expect(accelStrvFromInput("bogus", gtk)).toEqual({ valid: false, strv: null });
  });

  it("reports valid with the canonical strv for a single valid token", () => {
    expect(accelStrvFromInput("<Super>a", gtk)).toEqual({
      valid: true,
      strv: ["<Super>a"],
    });
  });

  it("reports valid with the strv for multiple valid comma-separated tokens", () => {
    expect(accelStrvFromInput("<Super>a,<Super>b", gtk)).toEqual({
      valid: true,
      strv: ["<Super>a", "<Super>b"],
    });
  });

  it("rejects a typing key with no modifier or only Shift (forge-npug)", () => {
    for (const input of ["a", "<Shift>a", "space", "<Super>a,a"]) {
      expect(accelStrvFromInput(input, gtk)).toEqual({ valid: false, strv: null });
    }
  });

  it("accepts a key that types nothing with no modifier (forge-npug)", () => {
    for (const input of ["F12", "Print", "XF86AudioPlay"]) {
      expect(accelStrvFromInput(input, gtk)).toEqual({ valid: true, strv: [input] });
    }
    expect(accelStrvFromInput("<Super>x,F12", gtk)).toEqual({
      valid: true,
      strv: ["<Super>x", "F12"],
    });
  });

  it("treats an empty string as a deliberate clear (valid, empty strv)", () => {
    expect(accelStrvFromInput("", gtk)).toEqual({ valid: true, strv: [] });
  });

  it("rejects a mixed valid+invalid input as a whole (no partial save)", () => {
    expect(accelStrvFromInput("<Super>a,bogus", gtk)).toEqual({ valid: false, strv: null });
  });

  it("accepts spaces around the commas and key names in any case (#338)", () => {
    expect(accelStrvFromInput("<Super>A , <Super>b", gtk)).toEqual({
      valid: true,
      strv: ["<Super>a", "<Super>b"],
    });
  });
});

describe("findAccelConflicts (forge-cos)", () => {
  // Simulated keybinding store: key name -> assigned accelerators.
  const store = {
    "window-focus-left": ["<Super>h"],
    "window-focus-right": ["<Super>l"],
    "workspace-active-tile-toggle": ["<Super>h"], // collides with focus-left
  };
  const keys = Object.keys(store);
  const getStrv = (key) => store[key] ?? [];

  it("detects another binding using the same accelerator", () => {
    expect(
      findAccelConflicts(["<Super>h"], { selfBind: "window-focus-left", keys, getStrv })
    ).toEqual([{ accel: "<Super>h", key: "workspace-active-tile-toggle" }]);
  });

  it("excludes the key being edited from its own conflicts", () => {
    // Editing workspace-active-tile-toggle to <Super>h still conflicts with
    // window-focus-left, but must not report itself.
    expect(
      findAccelConflicts(["<Super>h"], { selfBind: "workspace-active-tile-toggle", keys, getStrv })
    ).toEqual([{ accel: "<Super>h", key: "window-focus-left" }]);
  });

  it("returns no conflicts for a unique accelerator", () => {
    expect(
      findAccelConflicts(["<Super>x"], { selfBind: "window-focus-left", keys, getStrv })
    ).toEqual([]);
  });

  it("returns no conflicts when clearing a binding (empty strv)", () => {
    expect(findAccelConflicts([], { selfBind: "window-focus-left", keys, getStrv })).toEqual([]);
  });

  it("reports one entry per offending accel/key pair across multiple accelerators", () => {
    const result = findAccelConflicts(["<Super>h", "<Super>l"], {
      selfBind: "window-move-left",
      keys,
      getStrv,
    });
    expect(result).toEqual([
      { accel: "<Super>h", key: "window-focus-left" },
      { accel: "<Super>h", key: "workspace-active-tile-toggle" },
      { accel: "<Super>l", key: "window-focus-right" },
    ]);
  });
});
