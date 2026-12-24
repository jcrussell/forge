import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import St from "../../mocks/gnome/St.js";
import { createTreeFixture } from "../../mocks/helpers/index.js";

/** The e2e fuzz oracle for actors left in window_group (bridge.js fuzzOrphanActors). */
const BRIDGE_JS = fileURLToPath(new URL("../../e2e/framework/bridge.js", import.meta.url));

describe("fuzz oracle: orphaned actors in window_group", () => {
  let ctx;

  afterEach(() => {
    ctx.cleanup();
    delete globalThis._forgeTestBridge;
    delete globalThis.Main;
    delete globalThis.imports;
  });

  it("reports a title bar strip left once Forge is disabled", () => {
    ctx = createTreeFixture();
    globalThis.Main = { extensionManager: { lookup: () => ({ stateObj: {} }) } };
    globalThis.imports = { gi: { St } };
    (0, eval)(readFileSync(BRIDGE_JS, "utf8"));
    const strip = new St.BoxLayout({ style_class: "window-tabbed-bg" });
    global.get_window_actors = () => [];
    global.window_group = { get_children: () => [strip] };

    const { violations } = JSON.parse(globalThis._forgeTestBridge.fuzzOrphanActors());

    expect(violations.map((v) => v.detail)).toEqual(["strip of no node in the tree"]);
  });
});
