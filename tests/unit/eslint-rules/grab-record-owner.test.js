import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

// eslint.config.js: the grab in progress is one record, WindowManager.grab, which
// only grab.js writes; the loose grab fields it replaced, the GRAB_TILE mode and
// the render freeze flag are gone everywhere (docs/dev/hazards.md § 13).
const eslint = new ESLint();

async function messages(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

// A later config block's no-restricted-syntax replaces an earlier one's, so every
// block that sets it for shell code carries the grab selectors.
const SHELL_FILES = [
  "lib/extension/window.js",
  "lib/extension/tree.js",
  "lib/extension/command.js",
  "lib/extension/utils.js",
  "lib/extension/rules.js",
  "extension.js",
];

describe("eslint.config.js: the grab is one record grab.js writes", () => {
  it.each([
    ["a record field", "this.grab.node = node;\n"],
    ["a record field through an alias", "const grab = this.grab;\ngrab.target = node;\n"],
    ["a record field from another manager", "wm.grab.state = 'IDLE';\n"],
    ["a record field updated in place", "wm.grab.op++;\n"],
    ["the dragged node", "tree.dragged = node;\n"],
    ["a node's initRect", "node.initRect = rect;\n"],
    ["a node's pair snapshots", "node.pairInitRects = new Map();\n"],
  ])("flags a write to %s outside grab.js", async (_name, code) => {
    for (const filePath of SHELL_FILES) {
      const found = await messages(code, filePath);
      expect(found, filePath).toHaveLength(1);
      expect(found[0].message).toMatch(/only grab\.js writes/);
    }
  });

  it("allows reading the record anywhere", async () => {
    const code = "const held = wm.grab.holds(node) && wm.grab.initRect && tree.dragged;\n";
    for (const filePath of SHELL_FILES) expect(await messages(code, filePath)).toEqual([]);
  });

  it("allows grab.js to write its record", async () => {
    const code =
      "this.node = node;\nthis.initRect = rect;\nwm.tree.dragged = node;\nthis.pairInitRects = null;\n";
    expect(await messages(code, "lib/extension/grab.js")).toEqual([]);
  });

  it.each([
    "this.grabOp = op;\n",
    "const n = this._draggedNodeWindow;\n",
    "this.nodeWinAtPointer = null;\n",
    "const f = this._grabStartFrame;\n",
    "this._grabStartPointer = p;\n",
    "this._manualResizeEndWindow = w;\n",
    "const frozen = this._freezeRender;\n",
    "this._refreezeAfterRender = true;\n",
    "wm.freezeRender();\n",
    "wm.unfreezeRender();\n",
    "node.grabMode = mode;\n",
    "const op = node.initGrabOp;\n",
    "node.grabLaidOut = true;\n",
    "node.grabbedTabbedAncestors = [];\n",
    "node.previewHint = hint;\n",
    "const mode = WINDOW_MODES.GRAB_TILE;\n",
    "const dragged = node.isGrabTile();\n",
  ])("flags the old grab field in %s, in grab.js too", async (code) => {
    for (const filePath of [...SHELL_FILES, "lib/extension/grab.js"]) {
      const found = await messages(code, filePath);
      expect(found, filePath).toHaveLength(1);
      expect(found[0].message).toMatch(/grab record/);
    }
  });

  it("allows Utils.grabMode, the op's kind", async () => {
    expect(await messages("const kind = Utils.grabMode(op);\n", "lib/extension/grab.js")).toEqual(
      []
    );
  });

  // The guards the earlier classes set in the same blocks still fire beside these
  it.each(["lib/extension/window.js", "lib/extension/grab.js", "lib/extension/utils.js"])(
    "keeps the window-state, rule-mode, workspace-index and tree guards in %s",
    async (filePath) => {
      const code = [
        "metaWindow._forgeSetAbove = true;",
        'const f = rule.mode === "float";',
        "const key = `ws${i}`;",
        "box.set_vertical(true);",
        "node.parentNode = null;",
      ].join("\n");
      const found = (await messages(code, filePath)).map((m) => m.message);
      expect(found.some((m) => /GNOME 51/.test(m))).toBe(true);
      expect(found.some((m) => /ws\{n\}/.test(m))).toBe(true);
      expect(found.some((m) => /rules\.js/.test(m))).toBe(true);
      expect(found.some((m) => /Only tree\.js links nodes/.test(m))).toBe(true);
      // utils.js owns the window record
      expect(found.some((m) => /Utils\.windowState/.test(m))).toBe(
        filePath !== "lib/extension/utils.js"
      );
    }
  );
});
