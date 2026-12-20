import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

// eslint.config.js: a node leaves its container through Tree.detach, which
// settles what it leaves, and only tree.js calls removeChild or writes a
// node's parentNode or childNodes (forge-l1qb.6).
const eslint = new ESLint();

async function messages(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

const OUTSIDE = [
  "lib/extension/window.js",
  "lib/extension/workspace.js",
  "lib/extension/utils.js",
  "lib/extension/rules.js",
  "lib/shared/logger.js",
  "prefs.js",
  "extension.js",
];

describe("eslint.config.js: only tree.js links nodes", () => {
  it.each([
    ["a removeChild", "con.parentNode.removeChild(con);\n"],
    ["a parentNode write", "node.parentNode = monitor;\n"],
    ["a childNodes write", "con.childNodes = [];\n"],
    ["a childNodes slot write", "parent.childNodes[i] = node;\n"],
    ["a childNodes length write", "tree.childNodes.length = 0;\n"],
    ["a childNodes splice", "parent.childNodes.splice(i, 0, node);\n"],
    ["a childNodes push", "parent.childNodes.push(node);\n"],
    ["a childNodes sort", "tree.childNodes.sort(byIndex);\n"],
    ["a _parent write", "node._parent = null;\n"],
  ])("flags %s outside tree.js", async (_name, code) => {
    for (const filePath of OUTSIDE) {
      const found = await messages(code, filePath);
      expect(found, filePath).toHaveLength(1);
      expect(found[0].message, filePath).toMatch(/Tree\.(detach|attach)/);
    }
  });

  it.each([
    ["a detach and attach", "tree.detach(node);\ntree.attach(node, monitor);\n"],
    ["a read of the links", "const n = node.parentNode.childNodes.length;\n"],
    ["a copy of the children", "const kids = [...con.childNodes].filter(Boolean);\n"],
    ["St's remove_child", "decoration.remove_child(tab);\n"],
  ])("allows %s", async (_name, code) => {
    for (const filePath of OUTSIDE) expect(await messages(code, filePath), filePath).toEqual([]);
  });

  it("allows tree.js to link nodes", async () => {
    const code =
      "parent.removeChild(node);\nnode.parentNode = null;\nparent.childNodes.splice(i, 0, node);\n";
    expect(await messages(code, "lib/extension/tree.js")).toEqual([]);
  });

  // A later config block's no-restricted-syntax replaces an earlier one's, so the
  // block that exempts tree.js must keep every other ban, and each block that
  // sets the rule for shell code must carry these selectors next to its own
  it("keeps the other bans in tree.js", async () => {
    const code = [
      "w._forgeSetAbove = true;",
      'if (rule.mode === "float") {}',
      "tree.findNode(`ws${i}`);",
      "box.set_vertical(true);",
      "node.previewHint = null;",
      "",
    ].join("\n");
    const found = (await messages(code, "lib/extension/tree.js")).map((m) => m.message);
    expect(found).toEqual([
      expect.stringMatching(/Utils\.windowState/),
      expect.stringMatching(/rules\.js/),
      expect.stringMatching(/Nodes are found by object/),
      expect.stringMatching(/ws\{n\}/),
      expect.stringMatching(/GNOME 51/),
      expect.stringMatching(/grab record/),
    ]);
  });

  it.each([
    ["lib/extension/window.js", [/Utils\.windowState/, /rules\.js/, /found by object/]],
    ["lib/extension/grab.js", [/Utils\.windowState/, /rules\.js/, /found by object/]],
    ["lib/extension/utils.js", [/rules\.js/, /found by object/]],
    ["lib/extension/rules.js", [/imports nothing/]],
    ["lib/shared/logger.js", [/Utils\.windowState/, /shell process/]],
    ["extension.js", [/Utils\.windowState/, /found by object/]],
  ])("fires in %s beside that file's other bans", async (filePath, others) => {
    const code = [
      'import x from "y";',
      "node.parentNode = null;",
      "w._forgeSetAbove = true;",
      'if (rule.mode === "float") {}',
      'tree.findNode("ws0");',
      "settings.connectObject();",
      "",
    ].join("\n");
    const found = (await messages(code, filePath)).map((m) => m.message);
    expect(found).toContainEqual(expect.stringMatching(/Only tree\.js links nodes/));
    for (const other of others) expect(found).toContainEqual(expect.stringMatching(other));
  });
});
