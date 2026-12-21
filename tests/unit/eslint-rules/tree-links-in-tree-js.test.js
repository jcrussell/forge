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
});
