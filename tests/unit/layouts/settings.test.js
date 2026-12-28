import { describe, it, expect, afterEach } from "vitest";
import { LayoutScreen, WORK_AREA } from "../../mocks/helpers/layoutScreen.js";

/**
 * What a setting does to the open windows when it is written, with no other event, and
 * to the next window (docs/user/layouts.md, theming.md).
 */
describe("settings that place windows", () => {
  let screen;
  const start = (settings) => (screen = new LayoutScreen(settings));
  afterEach(() => screen.cleanup());

  const check = (layout) => expect(screen.mismatch(layout)).toBeNull();
  const FULL = [WORK_AREA.x, WORK_AREA.y, WORK_AREA.width, WORK_AREA.height];

  it("the gap is the size times the multiplier, at once", () => {
    start();
    screen.build("H[A V[B C]]");
    for (const [key, value, x] of [
      ["window-gap-size", 10, 20],
      ["window-gap-size-increment", 3, 60],
      ["window-gap-size", 5, 30],
      ["window-gap-size-increment", 0, 0],
    ]) {
      screen.set(key, value);
      check("H[A V[B C]]");
      expect(screen.frames().A[0], `${key} = ${value}`).toBe(x);
    }
  });

  it("window-gap-hidden-on-single is for a lone tile, with a float open too", () => {
    start({ "window-gap-size": 20, "window-gap-hidden-on-single": true });
    screen.build("H[A B]");
    expect(screen.frames().A[0]).toBe(40);
    screen.float("B");
    expect(screen.frames().A).toEqual(FULL);
    screen.close("B");
    expect(screen.frames().A).toEqual(FULL);
    screen.set("window-gap-hidden-on-single", false);
    check("H[A]");
    screen.set("window-gap-hidden-on-single", true);
    expect(screen.frames().A).toEqual(FULL);
  });

  it("each margin reserves its edge, at once", () => {
    start();
    screen.build("H[A V[B C]]");
    const before = screen.frames();
    for (const [edge, value] of Object.entries({ top: 30, bottom: 50, left: 70, right: 90 })) {
      screen.set(`window-margin-${edge}`, value);
      check("H[A V[B C]]");
    }
    const { A, C } = screen.frames();
    expect([A[0], A[1]]).toEqual([before.A[0] + 70, before.A[1] + 30]);
    expect(C[0] + C[2]).toBe(before.C[0] + before.C[2] - 90);
    expect(C[1] + C[3]).toBe(before.C[1] + before.C[3] - 50);
  });

  it("the height and the place of the title bars, and none", () => {
    start();
    screen.build("H[A V[S[B C] T[D E]]]");
    for (const [key, value] of [
      ["stacked-tab-bar-height", 60],
      ["tab-position", "bottom"],
      ["showtab-decoration-enabled", false],
      ["showtab-decoration-enabled", true],
      ["tab-position", "top"],
    ]) {
      screen.set(key, value);
      expect(screen.mismatch("H[A V[S[B C] T[D E]]]"), `${key} = ${value}`).toBeNull();
    }
  });

  it.each([true, false])("auto-exit-tabbed %s when one tab is left", (exits) => {
    start({ "auto-exit-tabbed": exits });
    screen.build("H[A T[B C]]");
    screen.close("C");
    check(exits ? "H[A B]" : "H[A T[B]]");
  });

  it("tiling-mode-enabled off leaves the windows, on tiles them in their places", () => {
    start();
    screen.build("H[A V[B C]]");
    screen.command("A", "WindowResizeRight", { amount: 200 });
    const before = screen.frames();
    screen.set("tiling-mode-enabled", false);
    expect(screen.frames()).toEqual(before);
    screen.windows.get("B").move_resize_frame(true, 300, 200, 500, 400);
    screen.command("A", "Swap", { direction: "Right" });
    expect(screen.frames()).toEqual({ ...before, B: [300, 200, 500, 400] });
    screen.set("tiling-mode-enabled", true);
    expect(screen.frames()).toEqual(before);
  });

  it("workspace-skip-tile leaves the windows and does not tile a new one", () => {
    start();
    screen.build("H[A B]");
    const before = screen.frames();
    screen.set("workspace-skip-tile", "0");
    screen.open("C");
    const { C, ...rest } = screen.frames();
    expect(rest).toEqual(before);
    expect([C[2], C[3]]).toEqual([800, 600]);
    screen.set("workspace-skip-tile", "");
    check("H[A B C]");
  });

  it("window-maximize-on-single: each time one tile is left, and only then", () => {
    start();
    screen.build("H[A B]");
    const maximized = (letter) => screen.windows.get(letter).is_maximized();
    screen.set("window-maximize-on-single", true);
    expect(maximized("A")).toBe(false);
    for (const [leave, back] of [
      ["float", "float"],
      ["minimize", "unminimize"],
    ]) {
      screen[leave]("B");
      expect(maximized("A"), leave).toBe(true);
      screen[back]("B");
      expect(maximized("A"), back).toBe(false);
      check("H[A B]");
    }
    // A tabbed group of two is not one window
    screen.command("A", "LayoutTabbedToggle");
    screen.close("B");
    expect(maximized("A")).toBe(true);
    screen.open("C");
    check("H[T[A C]]");
    expect(maximized("A")).toBe(false);
    screen.close("C");
    screen.set("window-maximize-on-single", false);
    expect(maximized("A")).toBe(false);
  });

  it.each([
    ["swap", "H[B A C]"],
    ["stacked", "H[S[B A] C]"],
    ["tabbed", "H[T[B A] C]"],
    // Any other value is the default (forge-w9f0)
    ["split", "H[T[B A] C]"],
    ["", "H[T[B A] C]"],
  ])("dnd-center-layout %s, with and without the preview", (layout, expected) => {
    for (const preview of [true, false]) {
      screen?.cleanup();
      start({ "dnd-center-layout": layout, "preview-hint-enabled": preview });
      screen.build("H[A B C]");
      screen.drop("A", "B", "center");
      expect(screen.preview !== null).toBe(preview);
      check(expected);
    }
  });

  it("the gap keys step and stop at none and at 32", () => {
    start({ "window-gap-size-increment": 31 });
    screen.build("H[A B]");
    for (const [amount, stops] of [
      [1, [32, 32]],
      [-1, [31, 30]],
    ]) {
      for (const value of stops) {
        screen.command("A", "GapSize", { amount });
        expect(screen.ctx.settings.get_uint("window-gap-size-increment")).toBe(value);
      }
    }
    screen.set("window-gap-size-increment", 0);
    screen.command("A", "GapSize", { amount: -1 });
    expect(screen.ctx.settings.get_uint("window-gap-size-increment")).toBe(0);
  });
});
