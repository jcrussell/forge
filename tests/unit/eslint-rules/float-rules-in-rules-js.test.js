import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

// eslint.config.js keeps the float decision in rules.js (docs/dev/hazards.md
// § 9): the rest of the shell does not match window rules itself, and rules.js
// stays a plain function of its arguments.
const eslint = new ESLint();

async function messages(code, filePath, ruleId = "no-restricted-syntax") {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === ruleId);
}

const MATCHING = [
  'export const a = (rules) => rules.filter((r) => r.mode === "float");',
  'export const b = (r) => r.mode !== "tile";',
  'export const c = (r) => "tile" == r.mode;',
].join("\n");

describe("eslint.config.js: window rules are matched in rules.js", () => {
  it.each(["lib/extension/window.js", "lib/extension/command.js"])(
    "flags a rule's mode compared with float or tile in %s",
    async (filePath) => {
      const found = await messages(MATCHING, filePath);
      expect(found).toHaveLength(3);
      expect(found[0].message).toMatch(/rules\.js/);
    }
  );

  it("still flags GNOME 51 removed API there", async () => {
    expect(await messages("box.set_vertical(true);\n", "lib/extension/window.js")).toHaveLength(1);
  });

  it("allows a node's mode compared with WINDOW_MODES", async () => {
    const code = "export const f = (n, M) => n.mode === M.FLOAT;\n";
    expect(await messages(code, "lib/extension/window.js")).toEqual([]);
  });

  it("allows the comparison in rules.js", async () => {
    expect(await messages(MATCHING, "lib/extension/rules.js")).toEqual([]);
  });

  it("flags an import or a shell global in rules.js", async () => {
    const code = 'import Meta from "gi://Meta";\nexport const g = () => [Meta, global];\n';
    expect(await messages(code, "lib/extension/rules.js")).toHaveLength(1);
    expect(await messages(code, "lib/extension/rules.js", "no-restricted-globals")).toHaveLength(1);
  });
});
