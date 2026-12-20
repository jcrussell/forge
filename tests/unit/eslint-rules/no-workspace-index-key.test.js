import { describe, it, expect } from "vitest";
import { ESLint } from "eslint";

// eslint.config.js bans finding a workspace or monitor node, or keying a map,
// by a workspace index: Mutter renumbers workspaces on a removal or reorder
// without a per-window signal, so such a key goes stale (forge-l1qb.9).
const eslint = new ESLint();

async function messages(code, filePath = "lib/extension/window.js") {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

describe("eslint.config.js: workspace nodes are not keyed by index", () => {
  it.each([
    ["a ws{n} key", "const key = `ws${i}`;\n"],
    ["a mo{m}ws{n} key", "const key = `mo${m}ws${w}`;\n"],
    ["a node looked up by a template key", "tree.findNode(`ws${ws.index()}`);\n"],
    ["a node looked up by a string", 'tree.findNode("mo0ws0");\n'],
    ["a node looked up by a concatenated key", 'tree.getNodeByValue("ws" + i);\n'],
    ["a map keyed by a workspace index", "signals.set(workspace.index(), ids);\n"],
    ["a map read by the active index", "signals.get(wsm.get_active_workspace_index());\n"],
  ])("flags %s", async (_name, code) => {
    expect((await messages(code)).length).toBeGreaterThan(0);
  });

  // A later config block's no-restricted-syntax replaces an earlier one's, so
  // each block that sets it for these files must carry the selectors
  it.each([
    "lib/extension/workspace.js",
    "lib/extension/monitor.js",
    "lib/extension/tree.js",
    "lib/extension/utils.js",
    "extension.js",
  ])("fires in %s, as do the other bans there", async (filePath) => {
    const found = await messages(
      "tree.findNode(`ws${i}`);\nsignals.set(ws.index(), ids);\nbox.set_vertical(true);\n",
      filePath
    );
    expect(found.map((m) => m.message)).toEqual([
      expect.stringMatching(/Nodes are found by object/),
      expect.stringMatching(/ws\{n\}/),
      expect.stringMatching(/key by the Meta.Workspace/),
      expect.stringMatching(/GNOME 51/),
    ]);
  });

  it.each([
    ["the Tree helpers", "tree.workspaceNode(ws);\ntree.monitorNode(ws, 0);\n"],
    ["a node found by its object", "tree.findNode(metaWindow);\n"],
    ["a map keyed by the workspace", "signals.set(workspace, ids);\n"],
    ["other template strings", "const s = `window-tilepreview-${layout}`;\n"],
    ["an index for GSettings", 'skipped.includes(`${ws.index()}`);\nlog("ws");\n'],
  ])("allows %s", async (_name, code) => {
    expect(await messages(code)).toEqual([]);
  });
});
