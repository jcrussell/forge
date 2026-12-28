import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

// eslint.config.js sets no-restricted-syntax in several blocks, and a later
// block's rule replaces an earlier one's for the same file, so a block that
// forgot a guard dropped it silently. This is the decided matrix: every guard
// fires in every file of every block, except where the file owns the class
// (docs/dev/hazards.md classes 5, 7, 9, 11-14 and 16).
const eslint = new ESLint();

async function messages(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

// One violation of each guard, and the message that names it
const GUARDS = {
  gnome51: ["box.set_vertical(true);", /GNOME 51/],
  windowState: ["metaWindow._forgeSetAbove = true;", /Utils\.windowState/],
  ruleMode: ['const f = rule.mode === "float";', /floatDecision/],
  workspaceIndex: ["const key = `ws${i}`;", /ws\{n\}/],
  tree: ["node.parentNode = null;", /Only tree\.js links nodes/],
  grabRecord: ["tree.dragged = node;", /only grab\.js writes/],
  grabOld: ["const op = this.grabOp;", /grab record/],
  shares: ["node.percent = 0.5;", /Tree\.settle/],
  evenShares: ["tree.resetShares(con);", /only a layout command calls it/],
  titleBars: ["const tab = node.tab;", /belong to title-bars\.js/],
  borders: ["windowActor.border.hide();", /belong to decoration\.js/],
  // Guards one block adds for its own files
  rulesImports: ['import x from "./y.js";', /rules\.js imports nothing/],
  arrangeImports: ['import z from "./w.js";', /arrange\.js imports nothing/],
  prefsSignals: ["obj.connectObject('x', f, this);", /signalTracker/],
  treeActors: ["const box = new St.BoxLayout();", /The tree builds no title bar actor/],
  rounding: ["const w = Math.floor(n / 2);", /arrange\.js, which the property tests/],
};
const ALL = Object.keys(GUARDS);
const LOCAL = ["rulesImports", "arrangeImports", "prefsSignals", "treeActors", "rounding"];
// Every guard but the local ones and the file's exemptions, plus its local ones
const expected = (exempt, local = []) =>
  ALL.filter((g) => !LOCAL.includes(g) && !exempt.includes(g)).concat(local);

// The prefs process and lib/shared list the user's rules but match none
const PREFS = { exempt: ["ruleMode"], local: ["prefsSignals"] };

const MATRIX = {
  "extension.js": { exempt: [] },
  "lib/extension/window.js": { exempt: [], local: ["rounding"] },
  "lib/extension/workspace.js": { exempt: [] },
  "lib/extension/tree.js": {
    exempt: ["tree", "shares"],
    local: ["treeActors", "rounding"],
  },
  "lib/extension/command.js": { exempt: ["evenShares"] },
  "lib/extension/title-bars.js": { exempt: ["titleBars"] },
  "lib/extension/decoration.js": { exempt: ["borders"] },
  "lib/extension/utils.js": { exempt: ["windowState"] },
  "lib/extension/grab.js": { exempt: ["grabRecord"] },
  "lib/extension/rules.js": { exempt: ["ruleMode"], local: ["rulesImports"] },
  "lib/extension/arrange.js": { exempt: [], local: ["arrangeImports"] },
  "lib/extension/compat.js": { exempt: ["gnome51"] },
  "lib/shared/logger.js": PREFS,
  "lib/prefs/settings.js": PREFS,
  "prefs.js": PREFS,
};

describe("eslint.config.js: every shell guard fires everywhere but its owner", () => {
  it.each(Object.entries(MATRIX))("%s", async (filePath, { exempt, local }) => {
    // An import is only valid at the top of a module
    const lines = ALL.map((g) => GUARDS[g][0]);
    const isImport = (line) => line.startsWith("import");
    const code = [...lines.filter(isImport), ...lines.filter((l) => !isImport(l))].join("\n");
    const found = (await messages(code, filePath)).map((m) => m.message);
    const fired = ALL.filter((g) => found.some((m) => GUARDS[g][1].test(m)));
    expect(fired).toEqual(expected(exempt, local));
  });
});
