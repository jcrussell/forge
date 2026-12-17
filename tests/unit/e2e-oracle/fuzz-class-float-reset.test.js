import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  createWindowNode,
} from "../../mocks/helpers/index.js";

/**
 * forge-7r9r: between fuzz sessions the harness removes the class float rules
 * a session's FloatClassToggle left (removeClassFloatOverride). It wrote
 * rules.json behind the window manager's back: its cached rules kept the
 * class rule, the next session's windows of that class floated by it, and the
 * first float toggle or close of the session re-read the file and dropped the
 * rule without deciding them again (mode-rules). The helper reloads the rules,
 * as ConfigReload does after a hand edit.
 */
const BRIDGE_JS = fileURLToPath(new URL("../../e2e/framework/bridge.js", import.meta.url));

describe("forge-7r9r: the fuzz's class rule reset reaches the window manager", () => {
  let ctx, wm, file;

  beforeEach(() => {
    ctx = createWindowManagerFixture({ settings: { "tiling-mode-enabled": true } });
    wm = ctx.windowManager;
    // rules.json: each read parses the file again, as settings.js does
    file = JSON.stringify({ overrides: [{ wmClass: "Leaked", mode: "float" }] });
    Object.defineProperty(ctx.configMgr, "windowProps", {
      get: () => JSON.parse(file),
      set: (props) => (file = JSON.stringify(props)),
      configurable: true,
    });
    wm.reloadWindowOverrides(false);
    delete globalThis._forgeTestBridge;
    globalThis.Main = {
      extensionManager: { lookup: () => ({ stateObj: { extWm: wm, configMgr: ctx.configMgr } }) },
    };
    globalThis.imports = { gi: {} };
    (0, eval)(readFileSync(BRIDGE_JS, "utf8"));
  });

  afterEach(() => {
    delete globalThis._forgeTestBridge;
    delete globalThis.Main;
    delete globalThis.imports;
    ctx.cleanup();
  });

  it("tiles the class's windows the rule floated", () => {
    const { monitor } = getWorkspaceAndMonitor(ctx);
    const { nodeWindow } = createWindowNode(ctx.tree, monitor, {
      windowOverrides: { wm_class: "Leaked", workspace: ctx.workspaces[0] },
    });
    wm.processFloats();
    expect(nodeWindow.isFloat()).toBe(true);

    expect(globalThis._forgeTestBridge.removeClassFloatOverride("Leaked")).toBe("1");

    expect(wm.windowProps.overrides).toEqual([]);
    expect(nodeWindow.isTile()).toBe(true);
  });
});
