import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import St from "../../mocks/gnome/St.js";
import { LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import {
  createContainerNode,
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
  stripOf,
} from "../../mocks/helpers/index.js";

/**
 * The e2e fuzz oracle for actors left in window_group (bridge.js
 * fuzzOrphanActors) reports each kind of leftover, planted here, and none of
 * Forge's own.
 */
const BRIDGE_JS = fileURLToPath(new URL("../../e2e/framework/bridge.js", import.meta.url));

describe("fuzz oracle: orphaned actors in window_group", () => {
  let ctx;
  let bridge;
  let group;
  let window;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    const { monitor } = getWorkspaceAndMonitor(ctx);
    group = createContainerNode(monitor, LAYOUT_TYPES.TABBED);
    window = createMockWindow({ workspace: ctx.workspaces[0] });
    ctx.tree.attachNode = group;
    ctx.windowManager.trackWindow(null, window);
    const actor = window.get_compositor_private();
    actor.get_meta_window = () => window;
    global.get_window_actors.mockReturnValue([actor]);
    ctx.windowManager.processFloats();
    if (ctx.tree.findNode(window).parentNode !== group) {
      ctx.tree.rehome([ctx.tree.findNode(window)], group);
    }
    ctx.tree.processNode(ctx.tree);

    delete globalThis._forgeTestBridge;
    globalThis.Main = {
      extensionManager: { lookup: () => ({ stateObj: { extWm: ctx.windowManager } }) },
    };
    globalThis.imports = { gi: { St } };
    (0, eval)(readFileSync(BRIDGE_JS, "utf8"));
    bridge = globalThis._forgeTestBridge;
  });

  afterEach(() => {
    ctx.cleanup();
    delete globalThis._forgeTestBridge;
    delete globalThis.Main;
    delete globalThis.imports;
  });

  const probe = () => JSON.parse(bridge.fuzzOrphanActors());

  it("reports nothing for Forge's own strip and border", () => {
    expect(probe()).toEqual({ violations: [], decorations: 1, borders: 1 });
  });

  it.each([
    [
      "a strip no container owns",
      () => global.window_group.add_child(new St.BoxLayout({ style_class: "window-tabbed-bg" })),
      /strip of no node/,
    ],
    [
      "a strip whose container is a split",
      () => (group.layout = LAYOUT_TYPES.HSPLIT),
      /strip of a CON HSPLIT/,
    ],
    [
      "a strip whose container left the tree",
      () => group.parentNode.removeChild(group),
      /strip of no node/,
    ],
    [
      "a tab of no child on a strip",
      () => stripOf(ctx.tree, group).add_child(new St.BoxLayout()),
      /1 tab\(s\) on a strip/,
    ],
    [
      "a border no window owns",
      () => global.window_group.add_child(new St.Bin({ style_class: "window-tiled-border" })),
      /owned by no window actor/,
    ],
    [
      "a border of a window that left the tree",
      () => {
        ctx.tree.removeNode(ctx.tree.findNode(window));
        ctx.tree.processNode(ctx.tree);
      },
      /the tree no longer tracks/,
    ],
  ])("reports %s", (_name, plant, detail) => {
    plant();
    const { violations } = probe();
    expect(violations.map((v) => v.detail)).toContainEqual(expect.stringMatching(detail));
  });

  it("reports every actor left once Forge is disabled", () => {
    ctx.windowManager._tree = null;
    globalThis.Main.extensionManager.lookup = () => ({ stateObj: {} });
    expect(probe().violations).toHaveLength(2);
  });
});
