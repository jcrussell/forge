import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

// eslint.config.js: tab and strip actors belong to title-bars.js, which keeps
// each on the strip of its container. A node holds none, nothing outside
// title-bars.js keeps one it asked for, and the tree builds none.
const eslint = new ESLint();

async function messages(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax").map((m) => m.message);
}

const OUTSIDE = [
  "lib/extension/tree.js",
  "lib/extension/window.js",
  "lib/extension/decoration.js",
  "lib/extension/workspace.js",
  "extension.js",
];

describe("eslint.config.js: only title-bars.js holds tab and strip actors", () => {
  it.each([
    ["a tab on a node", "node.tab = actor;\n"],
    ["a node's tab read", "node.tab.get_parent();\n"],
    ["a strip on a node", "this.decoration = null;\n"],
    ["a renamed one", "node._stripActor = actor;\n"],
    ["a tab's window kept on a node", "con._tabRep = rep;\n"],
    ["a tab kept from tabOf", "node.header = titleBars.tabOf(node);\n"],
    ["a strip kept from stripOf", "this.bar = tree.titleBars.stripOf(con);\n"],
    ["a reach into the strips", "titleBars._strips.delete(con);\n"],
  ])("flags %s", async (_name, code) => {
    for (const filePath of OUTSIDE) {
      const found = await messages(code, filePath);
      expect(found, filePath).toHaveLength(1);
      expect(found[0], filePath).toMatch(/belong to title-bars\.js/);
    }
  });

  it("flags an actor built in the tree, and allows its scaffold bins", async () => {
    const tree = "lib/extension/tree.js";
    expect(await messages("const tab = new St.BoxLayout();\n", tree)).toHaveLength(1);
    expect(await messages("const icon = new Clutter.Actor();\n", tree)).toHaveLength(1);
    expect(await messages("const bin = new St.Bin();\n", tree)).toEqual([]);
  });

  it.each([
    ["an actor used at once", "tree.titleBars.stripOf(con)?.hide();\n"],
    ["an actor in a local", "const strip = tree.titleBars.stripOf(con);\nstrip.show();\n"],
    ["the decoration manager", "this.decorationManager.updateDecorationLayout();\n"],
  ])("allows %s", async (_name, code) => {
    for (const filePath of OUTSIDE) expect(await messages(code, filePath), filePath).toEqual([]);
  });

  it("allows title-bars.js to hold them", async () => {
    const code = "this._strips.get(con).tab = new St.BoxLayout();\n";
    expect(await messages(code, "lib/extension/title-bars.js")).toEqual([]);
  });
});
