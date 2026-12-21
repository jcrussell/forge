import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

// eslint.config.js: only the tree gives a share or sets a window's mode, so
// Tree.settle keeps the share rule after every change (docs/dev/hazards.md § 14).
const eslint = new ESLint();

async function messages(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

// One file for each config block (shell-guards.test.js checks every guard there)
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
});
