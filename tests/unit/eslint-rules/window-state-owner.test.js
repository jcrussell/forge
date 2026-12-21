import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

// eslint.config.js: what Forge keeps about a Meta.Window is one record, reached
// through Utils.windowState (to write) or Utils.peekWindowState (to read); only
// utils.js touches a `_forge` member.
const eslint = new ESLint();

async function messages(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

describe("eslint.config.js: a window's state is its record", () => {
  it.each([
    "metaWindow._forgeSetAbove = true;\n",
    "metaWindow._forgeTransientAbove = false;\n",
    "const r = metaWindow?._forgeRequestedRect;\n",
    "metaWindow._forge.requestedRect = null;\n",
    "metaWindow._forgeStackTimeoutId = 0;\n",
    "metaWindow.forgeNewDialog = true;\n",
    "const waiting = metaWindow?.forgeAwaitingFirstFrame;\n",
  ])("flags %s outside utils.js", async (code) => {
    for (const filePath of ["lib/extension/window.js", "lib/extension/tree.js", "prefs.js"]) {
      const found = await messages(code, filePath);
      expect(found).toHaveLength(1);
      expect(found[0].message).toMatch(/Utils\.windowState/);
    }
  });

  it.each([
    "const pin = Utils.windowState(metaWindow).pin;\n",
    "rank(Utils.windowState(node.nodeValue).focusTime ?? 0);\n",
  ])("flags a read through windowState, which adds a record: %s", async (code) => {
    const found = await messages(code, "lib/extension/window.js");
    expect(found).toHaveLength(1);
    expect(found[0].message).toMatch(/peekWindowState/);
  });

  it.each([
    "const pin = Utils.peekWindowState(metaWindow).pin;\n",
    "Utils.windowState(metaWindow).focusTime = now;\n",
    "const state = Utils.windowState(metaWindow);\nstate.pin = next(state.pin);\n",
  ])("allows a write through windowState and a read through peekWindowState: %s", async (code) => {
    expect(await messages(code, "lib/extension/window.js")).toEqual([]);
  });

  it("allows the record in utils.js, which owns it", async () => {
    expect(await messages("metaWindow._forge ??= {};\n", "lib/extension/utils.js")).toEqual([]);
  });

  it("does not flag names that only start with _forge or forge (_forgetRemoved)", async () => {
    expect(await messages("tree._forgetRemoved(node);\n", "lib/extension/window.js")).toEqual([]);
    expect(await messages("tree.forget(node);\n", "lib/extension/window.js")).toEqual([]);
  });
});
