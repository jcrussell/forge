import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Node, NODE_TYPES } from "../../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../../lib/extension/window.js";
import {
  createMockWindow,
  createTreeFixture,
  getWorkspaceAndMonitor,
} from "../../mocks/helpers/index.js";

/**
 * The e2e fuzz oracle (bridge.js fuzzCheckInvariants) reports the tree's own
 * invariants (Tree.verifyIntegrity) that its walk does not check itself, so
 * the fuzzer checks the share rule, workspace-sync and monitor-children in a
 * real shell after every step.
 */
const BRIDGE_JS = fileURLToPath(new URL("../../e2e/framework/bridge.js", import.meta.url));

describe("fuzz oracle: the tree's integrity rules", () => {
  let ctx;

  afterEach(() => {
    ctx.cleanup();
    delete globalThis._forgeTestBridge;
    delete globalThis.Main;
    delete globalThis.imports;
  });

  function check() {
    globalThis.Main = {
      extensionManager: { lookup: () => ({ stateObj: { extWm: { tree: ctx.tree } } }) },
    };
    // The oracle walk touches none of the GI namespaces bridge.js captures at load.
    globalThis.imports = { gi: {} };
    // bridge.js is a GJS Eval script (an IIFE that installs globalThis._forgeTestBridge).
    (0, eval)(readFileSync(BRIDGE_JS, "utf8"));
    const res = JSON.parse(globalThis._forgeTestBridge.fuzzCheckInvariants({ render: false }));
    return res.violations.map((v) => v.rule);
  }

  function tiles(monitor, shares) {
    return shares.map((share, i) => {
      const node = new Node(NODE_TYPES.WINDOW, createMockWindow({ id: 9300 + i }));
      node.settings = ctx.tree.settings;
      node.mode = WINDOW_MODES.TILE;
      node.percent = share;
      monitor.appendChild(node);
      return node;
    });
  }

  it("passes a tree that keeps the share rule", () => {
    ctx = createTreeFixture({ fullExtWm: true });
    tiles(getWorkspaceAndMonitor(ctx).monitor, [0.25, 0.75]);
    expect(check()).toEqual([]);
  });

  it("reports shares that do not sum to 1 where windows tile", () => {
    ctx = createTreeFixture({ fullExtWm: true });
    tiles(getWorkspaceAndMonitor(ctx).monitor, [0.7, 0.7]);
    expect(check()).toEqual(["share-sum"]);
  });

  it("reports a workspace whose monitor node is gone", () => {
    ctx = createTreeFixture({ fullExtWm: true });
    const { workspace, monitor } = getWorkspaceAndMonitor(ctx);
    workspace._nodes = workspace.childNodes.filter((n) => n !== monitor);
    expect(check()).toEqual(["monitor-children"]);
  });
});
