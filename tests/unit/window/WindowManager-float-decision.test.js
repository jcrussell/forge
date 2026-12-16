import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createMockWindow, createWindowManagerFixture } from "../../mocks/helpers/index.js";
import { WindowType } from "../../mocks/gnome/Meta.js";

// _floatDecision reports which step of the float/tile decision settled a window
// and the rules that matched it; isFloatingExempt is its boolean.
describe("WindowManager._floatDecision", () => {
  let ctx;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
  });

  afterEach(() => ctx.cleanup());

  const wm = () => ctx.windowManager;
  const setRules = (overrides) => {
    wm().windowProps = { overrides };
  };
  const chrome = (props = {}) =>
    createMockWindow({
      wm_class: "Google-chrome",
      title: "Standup | Microsoft Teams",
      window_type: WindowType.NORMAL,
      ...props,
    });

  it("returns the reason and the matched rules, and agrees with isFloatingExempt", () => {
    const classTile = { wmClass: "Google-chrome", mode: "tile" };
    const titleFloat = { wmTitle: "Microsoft Teams", mode: "float" };
    const unrelated = { wmClass: "Firefox", mode: "float" };
    setRules([classTile, titleFloat, unrelated]);
    const win = chrome();

    const decision = wm()._floatDecision(win);

    expect(decision).toEqual({
      exempt: true,
      reason: "specific-float-rule",
      matchedRules: [classTile, titleFloat],
    });
    expect(wm().isFloatingExempt(win)).toBe(true);
  });

  it.each([
    ["specific-tile-rule", [{ wmTitle: "Standup", mode: "tile" }], {}, false],
    ["class-tile-rule", [{ wmClass: "Google-chrome", mode: "tile" }], {}, false],
    ["role", [], { window_type: WindowType.DIALOG }, true],
    ["fixed-size", [], { allows_resize: false }, true],
    ["float-rule", [{ wmClass: "Google-chrome", mode: "float" }], {}, true],
    ["default-tile", [], {}, false],
  ])("reports %s", (reason, rules, props, exempt) => {
    setRules(rules);
    const win = chrome(props);

    expect(wm()._floatDecision(win)).toMatchObject({ exempt, reason });
    expect(wm().isFloatingExempt(win)).toBe(exempt);
  });

  it("matches tile titles case-sensitively and float titles case-insensitively", () => {
    const tile = { wmTitle: "microsoft teams", mode: "tile" };
    const float = { wmClass: "Google-chrome", wmTitle: "microsoft teams", mode: "float" };
    setRules([tile, float]);

    expect(wm()._floatDecision(chrome()).matchedRules).toEqual([float]);
  });
});
