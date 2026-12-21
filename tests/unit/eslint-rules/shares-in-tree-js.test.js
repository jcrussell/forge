import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

// eslint.config.js: only the tree gives a share or sets a window's mode, so
// Tree.settle keeps the share rule after every change (docs/dev/hazards.md § 14).
const eslint = new ESLint();

async function messages(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

// One file for each config block that sets no-restricted-syntax for shell code:
// a later block's rule replaces an earlier one's, so each carries the selectors.
const OUTSIDE = [
  "extension.js",
  "lib/extension/window.js",
  "lib/extension/command.js",
  "lib/extension/utils.js",
  "lib/extension/grab.js",
  "lib/extension/rules.js",
  "lib/shared/logger.js",
  "prefs.js",
];

describe("eslint.config.js: only tree.js gives shares and sets modes", () => {
  it.each([
    ["a share", "node.percent = 0.5;\n", /Tree\.settle/],
    ["a share scaled in place", "node.percent *= scale;\n", /Tree\.settle/],
    ["a share updated in place", "node.percent++;\n", /Tree\.settle/],
    ["a mode", "node.mode = WINDOW_MODES.FLOAT;\n", /Tree\.setMode/],
    ["the float setter", "node.float = true;\n", /Tree\.setMode/],
    ["the tile setter", "node.tile = true;\n", /Tree\.setMode/],
    ["the gone sharePending flag", "if (node.sharePending) take(node);\n", /sharePending is gone/],
  ])("flags %s outside tree.js", async (_name, code, message) => {
    for (const filePath of OUTSIDE) {
      const found = await messages(code, filePath);
      expect(found, filePath).toHaveLength(1);
      expect(found[0].message, filePath).toMatch(message);
    }
  });

  it("allows reading shares and modes anywhere", async () => {
    const code =
      "const s = node.percent > 0 && node.mode === WINDOW_MODES.TILE;\ntree.setMode(node, WINDOW_MODES.FLOAT);\n";
    for (const filePath of OUTSIDE) expect(await messages(code, filePath), filePath).toEqual([]);
  });

  it("allows tree.js to give shares and set modes", async () => {
    const code =
      "child.percent = 0.0;\nchild.percent /= total;\nnode.mode = mode;\nthis.float = !value;\n";
    expect(await messages(code, "lib/extension/tree.js")).toEqual([]);
  });

  // Every guard each block sets still fires beside these: [file, guards it carries]
  const GUARDS = {
    gnome51: ["box.set_vertical(true);", /GNOME 51/],
    windowState: ["metaWindow._forgeSetAbove = true;", /Utils\.windowState/],
    ruleMode: ['const f = rule.mode === "float";', /floatDecision/],
    workspaceIndex: ["const key = `ws${i}`;", /ws\{n\}/],
    tree: ["node.parentNode = null;", /Only tree\.js links nodes/],
    grabRecord: ["tree.dragged = node;", /only grab\.js writes/],
    grabOld: ["const op = this.grabOp;", /grab record/],
    shares: ["node.percent = 0.5;", /Tree\.settle/],
    rulesImports: ['import x from "./y.js";', /rules\.js imports nothing/],
    prefsSignals: ["obj.connectObject('x', f, this);", /signalTracker/],
  };
  const ALL = Object.keys(GUARDS);
  const without = (...names) => ALL.filter((g) => !names.includes(g));
  it.each([
    ["extension.js", without("ruleMode", "rulesImports", "prefsSignals")],
    ["lib/extension/window.js", without("rulesImports", "prefsSignals")],
    ["lib/extension/tree.js", without("tree", "shares", "rulesImports", "prefsSignals")],
    ["lib/extension/utils.js", without("windowState", "rulesImports", "prefsSignals")],
    ["lib/extension/grab.js", without("grabRecord", "rulesImports", "prefsSignals")],
    ["lib/extension/rules.js", ["tree", "grabRecord", "grabOld", "shares", "rulesImports"]],
    ["lib/shared/logger.js", ["gnome51", "windowState", "tree", "shares", "prefsSignals"]],
  ])("%s keeps every guard its block sets", async (filePath, expected) => {
    const lines = ALL.map((g) => GUARDS[g][0]);
    // An import is only valid at the top of a module
    const code = [
      lines[ALL.indexOf("rulesImports")],
      ...lines.filter((_, i) => ALL[i] !== "rulesImports"),
    ].join("\n");
    const found = (await messages(code, filePath)).map((m) => m.message);
    for (const g of ALL) {
      expect(
        found.some((m) => GUARDS[g][1].test(m)),
        `${filePath} ${g}`
      ).toBe(expected.includes(g));
    }
  });
});
