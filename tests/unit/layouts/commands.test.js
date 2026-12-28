import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LayoutScreen } from "../../mocks/helpers/layoutScreen.js";

/** What the focus, swap and window commands do to a layout and to the focus. */
describe("commands", () => {
  let screen;
  beforeEach(() => {
    screen = new LayoutScreen();
  });
  afterEach(() => {
    screen.cleanup();
    vi.restoreAllMocks();
  });

  const check = (layout) => expect(screen.mismatch(layout)).toBeNull();
  const focused = () => screen.focused?.get_title() ?? null;
  /** Run a command on whatever has the focus. */
  const press = (name, action = {}) => {
    screen.wm.command({ name, ...action });
    screen.settle();
  };

  it("next and previous go around the container", () => {
    screen.build("H[A B C]");
    screen.focus("B");
    for (const [name, order] of [
      ["FocusNext", "CABC"],
      ["FocusPrev", "BACB"],
    ]) {
      for (const letter of order) {
        press(name);
        expect(focused()).toBe(letter);
      }
    }
    screen.focus("B");
    for (const [name, layout] of [
      ["SwapNext", "H[A C B]"],
      ["SwapNext", "H[B C A]"],
      ["SwapPrev", "H[A C B]"],
      ["SwapPrev", "H[A B C]"],
    ]) {
      press(name);
      check(layout);
      expect(focused()).toBe("B");
    }
  });

  it("next and previous stay in a group, and enter a split at its last focused window", () => {
    screen.build("H[A T[B C D]]");
    screen.focus("C");
    for (const [name, letter] of [
      ["FocusNext", "D"],
      ["FocusNext", "B"],
      ["FocusPrev", "D"],
    ]) {
      press(name);
      expect(focused()).toBe(letter);
    }
    for (const letter of "ABCD") screen.close(letter);
    screen.build("H[A V[B C]]");
    for (const letter of "BC") {
      screen.focus(letter);
      for (const name of ["FocusNext", "FocusPrev"]) {
        screen.focus("A");
        press(name);
        expect(focused()).toBe(letter);
      }
    }
  });

  it("directional focus in nested splits stops at the edges", () => {
    screen.build("H[A V[B C]]");
    screen.focus("C");
    const steps =
      "Down C, Up B, Up B, Left A, Left A, Up A, Down A, Right B, Right B, Down C, Left A";
    for (const step of steps.split(", ")) {
      const [direction, letter] = step.split(" ");
      press("Focus", { direction });
      expect(focused(), step).toBe(letter);
    }
    check("H[A V[B C]]");
  });

  it("directional swap in nested splits", () => {
    screen.build("H[A V[B C]]");
    screen.focus("C");
    for (const [direction, layout] of [
      ["Down", "H[A V[B C]]"], // nothing below
      ["Up", "H[A V[C B]]"],
      ["Left", "H[C V[A B]]"],
      ["Up", "H[C V[A B]]"], // nothing above the left column
      ["Right", "H[A V[C B]]"],
      ["Down", "H[A V[B C]]"],
    ]) {
      press("Swap", { direction });
      check(layout);
      expect(focused()).toBe("C");
    }
  });

  it.each(["swap", "move"])("%s goes past a minimized window (forge-m74h)", (verb) => {
    screen.build("H[A B C]");
    screen.minimize("B");
    screen[verb]("A", "Right");
    check("H[C A]");
  });

  it("swap with the last active window trades places, and a second press undoes it", () => {
    screen.build("H[A V[B C]]");
    for (const letter of "BAC") screen.focus(letter);
    press("WindowSwapLastActive");
    check("H[C V[B A]]");
    press("WindowSwapLastActive");
    check("H[A V[B C]]");
  });

  it("monocle groups the tiles, not the floats", () => {
    screen.build("H[A V[B C] D]");
    screen.float("D");
    const float = screen.frames().D;
    screen.command("B", "WorkspaceMonocleToggle");
    check("H[T[A B C]]");
    expect(screen.frames().D).toEqual(float);
  });

  describe("with nothing to do", () => {
    const DIRECTIONS = ["Left", "Right", "Up", "Down"];
    const PLACING = [
      ...["Focus", "Swap", "Move"].flatMap((name) =>
        DIRECTIONS.map((direction) => [name, { direction }])
      ),
      ...["FocusNext", "FocusPrev", "SwapNext", "SwapPrev", "WindowSwapLastActive"].map((n) => [n]),
      ...["WindowGoldenRatio", "WindowResetSizes"].map((n) => [n]),
      ...["Left", "Right", "Top", "Bottom"].flatMap((edge) =>
        [60, -60].map((amount) => [`WindowResize${edge}`, { amount }])
      ),
      ["WindowExpand", { amount: 60 }],
      ["WindowShrink", { amount: 60 }],
    ];
    const FLOAT = { mode: "float", x: "center", y: "center", width: 0.3, height: 0.3 };
    const LAYOUT = [
      ["FloatToggle", FLOAT],
      ["FloatClassToggle", FLOAT],
      ["Split", { orientation: "vertical" }],
      ["Split", { orientation: "horizontal" }],
      ...["LayoutToggle", "LayoutStackedToggle", "LayoutTabbedToggle"].map((n) => [n]),
      ...["Left", "Right", "Center"].map((direction) => [
        "SnapLayoutMove",
        { direction, amount: 1 / 3 },
      ]),
      ["WorkspaceMonocleToggle"],
      ["MovePointerToFocus"],
    ];

    it("a lone window stays as it is", () => {
      screen.open("A");
      for (const [name, action] of PLACING) {
        press(name, action);
        expect(screen.mismatch("H[A]"), name).toBeNull();
        expect(focused(), name).toBe("A");
      }
    });

    it("no window, or none that has the focus: every command does nothing", () => {
      for (const [name, action] of [...PLACING, ...LAYOUT]) press(name, action);
      screen.build("H[A V[B C]]");
      for (const letter of "ABC") screen.windows.get(letter).minimized = true;
      screen._giveFocus(null);
      for (const [name, action] of [...PLACING, ...LAYOUT]) press(name, action);
      for (const letter of "ABC") screen.windows.get(letter).minimized = false;
      screen.wm.renderTree("test");
      screen.settle();
      check("H[A V[B C]]");
    });

    it("the last window in a direction keeps its place and size", () => {
      screen.build("H[A B C]");
      screen.command("A", "WindowResizeRight", { amount: 90 });
      const before = screen.frames();
      for (const name of ["Focus", "Swap", "Move"]) {
        for (const direction of ["Left", "Up", "Down"]) {
          press(name, { direction });
          expect(screen.frames(), `${name} ${direction}`).toEqual(before);
          expect(focused()).toBe("A");
        }
      }
    });

    it("a float has no place to trade", () => {
      screen.build("H[A B C]");
      screen.float("B");
      const before = screen.frames();
      const tileOnly = PLACING.filter(
        ([name]) => !/^(Focus|WindowResize|WindowResetSizes)/.test(name)
      );
      for (const [name, action] of [...tileOnly, ["Split", { orientation: "vertical" }]]) {
        press(name, action);
        expect(screen.frames(), name).toEqual(before);
      }
    });
  });
});
