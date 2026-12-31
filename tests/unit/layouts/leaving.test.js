import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LayoutScreen } from "../../mocks/helpers/layoutScreen.js";

/**
 * What is left when windows leave containers: closed, moved or dropped out, down to one
 * window and to none, and where the next window opens (docs/user/layouts.md).
 */
describe("windows that leave", () => {
  let screen;
  const start = (settings) => {
    screen?.cleanup();
    screen = new LayoutScreen(settings);
  };
  beforeEach(() => start());
  afterEach(() => {
    screen.cleanup();
    screen = null;
  });

  const check = (layout) => expect(screen.mismatch(layout)).toBeNull();

  describe("by closing", () => {
    it("leaves its space to the windows beside it", () => {
      screen.build("H[A V[B H[C D]]]");
      screen.close("B");
      check("H[A H[C D]]");
      screen.close("A");
      check("H[C D]");
      screen.close("C");
      check("H[D]");
      screen.close("D");
      expect(screen.frames()).toEqual({});
      screen.open("E");
      screen.open("F");
      check("H[E F]");
    });

    it("an empty monitor forgets its direction", () => {
      screen.build("V[A B]");
      screen.close("A");
      screen.open("C");
      check("V[B C]");
      screen.close("B");
      screen.close("C");
      screen.open("D");
      screen.open("E");
      check("H[D E]");
    });

    it("a split stays one tab while it has a window, and the group ends with its last tab", () => {
      screen.build("H[A T[B V[C D]]]");
      screen.close("C");
      check("H[A T[B V[D]]]");
      screen.close("D");
      check("H[A B]");
    });

    it("a group left with only a split ends", () => {
      screen.build("H[A T[B V[C D]]]");
      screen.close("B");
      check("H[A V[C D]]");
    });

    it("a stack of one stays a stack", () => {
      screen.build("H[A S[B C]]");
      screen.close("B");
      check("H[A S[C]]");
      screen.close("A");
      check("H[S[C]]");
    });

    it("without auto-exit-tabbed a lone tab stays a tab", () => {
      start({ "auto-exit-tabbed": false });
      screen.build("H[A T[B C]]");
      screen.close("B");
      check("H[A T[C]]");
      screen.open("D");
      check("H[A T[C D]]");
    });

    it("with tiling off the group stays for when it is on again", () => {
      screen.build("H[T[V[A B] D E] C]");
      screen.set("tiling-mode-enabled", false);
      screen.close("A");
      screen.set("tiling-mode-enabled", true);
      check("H[T[V[B] D E] C]");
    });

    it("auto-reorient-on-close turns a split to its shape", () => {
      start({ "auto-reorient-on-close": true });
      screen.build("H[A H[B C D]]");
      screen.close("D");
      check("H[A V[B C]]");
    });

    it("focus goes to the window's own container, not to one focused later elsewhere", () => {
      screen.build("H[A V[B C]]");
      for (const letter of "BAC") screen.focus(letter);
      screen.close("C");
      expect(screen.focused).toBe(screen.windows.get("B"));
    });
  });

  describe("by a move", () => {
    it("goes up and out one container at a time", () => {
      screen.build("H[A V[B H[C D]]]");
      screen.move("D", "Up");
      check("H[A V[B D H[C]]]");
      screen.move("D", "Up");
      check("H[A V[D B H[C]]]");
      screen.move("D", "Left");
      check("H[A D V[B H[C]]]");
    });

    it("takes a container it empties along", () => {
      screen.build("H[A V[B C]]");
      screen.move("B", "Left");
      check("H[A B V[C]]");
      screen.move("C", "Left");
      check("H[A B C]");
    });

    it("keeps the direction chosen for the monitor (forge-mnpn)", () => {
      screen.open("A");
      screen.command("A", "LayoutToggle");
      screen.command("A", "LayoutStackedToggle");
      check("V[S[A]]");
      screen.move("A", "Up");
      check("V[A]");
      screen.open("B");
      check("V[A B]");
    });

    it("at the edge leaves a float its place (forge-m74h)", () => {
      screen.build("H[A B C]");
      screen.float("C");
      screen.move("B", "Right");
      check("H[A B]");
      screen.float("C");
      check("H[A B C]");
    });

    it("leaves a tabbed group of the rest", () => {
      screen.build("V[A T[B C D]]");
      screen.move("C", "Up");
      check("V[A C T[B D]]");
      screen.move("B", "Up");
      check("V[A C B D]");
    });

    it("trades places inside a column, leaves it and enters it again", () => {
      screen.build("H[A V[B C]]");
      screen.move("C", "Up");
      check("H[A V[C B]]");
      screen.move("C", "Left");
      check("H[A C V[B]]");
      screen.move("C", "Right");
      check("H[A V[C B]]");
    });
  });

  describe("by a drop", () => {
    it.each([
      ["left", "H[B A C]"],
      ["right", "H[B C A]"],
      ["top", "H[B V[A C]]"],
      ["bottom", "H[B V[C A]]"],
      ["center", "H[B T[C A]]"],
    ])("on the %s of a tile", (zone, layout) => {
      screen.build("H[A B C]");
      screen.drop("A", "C", zone);
      expect(screen.preview).not.toBeNull();
      check(layout);
    });

    it("out of a nested split, and beside a tile of it again", () => {
      screen.build("H[A V[B C D]]");
      screen.drop("C", "A", "left");
      check("H[C A V[B D]]");
      screen.drop("C", "D", "top");
      check("H[A V[B C D]]");
    });

    it("of the last window of a container", () => {
      screen.build("H[A V[B C] D]");
      screen.drop("C", "A", "left");
      check("H[C A V[B] D]");
      screen.drop("B", "D", "bottom");
      check("H[C A V[D B]]");
    });

    it.each(["T", "S"])("beside and into a group (%s)", (kind) => {
      screen.build(`H[A ${kind}[B C] D]`);
      screen.drop("A", "C", "right");
      check(`H[${kind}[B C] A D]`);
      screen.drop("A", "C", "left");
      check(`H[A ${kind}[B C] D]`);
      screen.drop("A", "C", "center");
      check(`H[${kind}[B C A] D]`);
      screen.drop("B", "D", "bottom");
      check(`H[${kind}[C A] V[D B]]`);
    });

    it.each(["LayoutTabbedToggle", "LayoutToggle"])(
      "a group it made becomes a row (%s, forge-7w97)",
      (name) => {
        screen.build("H[A B C]");
        screen.drop("A", "C", "center");
        check("H[B T[C A]]");
        screen.command("A", name);
        check("H[B H[C A]]");
      }
    );

    it("the last tab of a group it made has the next window beside it (forge-7w97)", () => {
      screen.build("H[A B]");
      screen.drop("A", "B", "center");
      check("H[T[B A]]");
      screen.close("A");
      check("H[B]");
      screen.open("C");
      check("H[B C]");
    });

    it("the next window opens beside the dropped one (forge-hz5s)", () => {
      screen.build("H[A B C]");
      screen.drop("A", "C", "top");
      check("H[B V[A C]]");
      screen.open("D");
      check("H[B V[A D C]]");
    });

    it.each([
      ["right", "V[H[A T[B C]] D]", "V[H[T[B C] A] D]"],
      ["left", "V[H[A T[B C]] D]", "V[H[A T[B C]] D]"],
      ["bottom", "H[V[A S[B C]] D]", "H[V[S[B C] A] D]"],
    ])("beside the group it shares a container with (%s)", (zone, before, after) => {
      screen.build(before);
      screen.drop("A", "C", zone);
      check(after);
    });

    it("on the other tab of its group leaves it tabbed", () => {
      screen.set("dnd-center-layout", "stacked");
      screen.build("H[A T[B C]]");
      screen.drop("C", "B", "center");
      check("H[A T[B C]]");
    });

    it("on itself or put back changes nothing", () => {
      screen.build("H[A T[B C]]");
      screen.drop("B", "A", "left", { cancel: true });
      check("H[A T[B C]]");
      screen.close("A");
      screen.close("B");
      screen.drop("C", "C", "left");
      check("H[C]");
    });
  });
});
