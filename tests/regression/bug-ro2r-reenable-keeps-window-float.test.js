import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createWindowManagerFixture, createMockWindow } from "../mocks/helpers/index.js";

/**
 * forge-ro2r: enabling Forge drops a per-window (wmId) override only when its
 * window is not open. A re-enable in the same shell process (a screen lock can
 * cause one) keeps the float the user set with Super+c.
 */
describe("forge-ro2r: enable keeps the per-window override of an open window", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
  });

  afterEach(() => ctx.cleanup());

  it("keeps the override of an open window and drops the one of a closed window", () => {
    const open = createMockWindow({ id: 7, wm_class: "Open" });
    global.get_window_actors.mockReturnValue([{ meta_window: open }]);
    ctx.windowManager.ext.configMgr.windowProps = {
      overrides: [
        { wmClass: "Open", wmId: 7, mode: "float" },
        { wmClass: "Closed", wmId: 99, mode: "float" },
        { wmClass: "Rule", mode: "float" },
      ],
    };

    ctx.windowManager.reloadWindowOverrides(true);

    expect(ctx.windowManager.windowProps.overrides).toEqual([
      { wmClass: "Open", wmId: 7, mode: "float" },
      { wmClass: "Rule", mode: "float" },
    ]);
  });
});
