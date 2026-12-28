import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LayoutScreen } from "../../mocks/helpers/layoutScreen.js";

/**
 * How much of a split each window has, after whatever changes it (docs/user/layouts.md).
 * Every test makes the shares uneven first, so that a share kept, scaled or evened out by
 * the step under test shows. The weights are pixels, or shares of them.
 */
describe("shares", () => {
  // What the tiles share with a 4 px gap
  const WIDTH = 1912;
  const HEIGHT = 1040;
  const THIRD = WIDTH / 3;

  let screen;
  beforeEach(() => {
    screen = new LayoutScreen();
  });
  afterEach(() => screen.cleanup());

  // The first shares are off by a pixel or two, and so is what they are scaled to
  const check = (layout) => expect(screen.mismatch(layout, 3)).toBeNull();

  /** A, B and C side by side, 837, 437 and 638 px wide with their gaps. */
  const buildUneven = () => {
    screen.build("H[A B C]");
    screen.command("A", "WindowResizeRight", { amount: 200 });
    check("H[A:837 B:437 C:638]");
  };

  /** A 1156 px wide beside a column of 756. */
  const buildColumn = (column) => {
    screen.build(`H[A ${column}]`);
    screen.command("A", "WindowResizeRight", { amount: 200 });
    check(`H[A:1156 ${column}:756]`);
  };

  describe("open and close", () => {
    it("gives a new window an equal share and scales the others", () => {
      buildUneven();
      screen.focus("A");
      screen.open("D");
      check(`H[A:${(837 * 3) / 4} D:${WIDTH / 4} B:${(437 * 3) / 4} C:${(638 * 3) / 4}]`);
    });

    it.each([
      ["A", "H[B:437 C:638]"],
      ["B", "H[A:837 C:638]"],
      ["C", "H[A:837 B:437]"],
    ])("keeps the others' proportions when %s closes", (gone, left) => {
      buildUneven();
      screen.close(gone);
      check(left);
    });

    it("changes only the split a window closes in", () => {
      screen.build("H[A V[B C D] E]");
      screen.command("A", "WindowResizeRight", { amount: 150 });
      screen.command("B", "WindowResizeBottom", { amount: 120 });
      const column = THIRD - 150;
      check(`H[A:${THIRD + 150} V[B:467 C:227 D:347]:${column} E:${THIRD}]`);
      screen.close("C");
      check(`H[A:${THIRD + 150} V[B:467 D:347]:${column} E:${THIRD}]`);
      // Its last window takes the column with it
      screen.close("B");
      screen.close("D");
      check(`H[A:${THIRD + 150} E:${THIRD}]`);
    });
  });

  describe("windows that stop tiling", () => {
    it.each(
      ["A", "B", "C"].flatMap((window) => [
        [window, "float", "float"],
        [window, "minimize", "unminimize"],
      ])
    )("%s: %s and %s takes an equal share in its place", (window, leave, back) => {
      const px = { A: 837, B: 437, C: 638 };
      buildUneven();
      screen[leave](window);
      const rest = Object.entries(px).filter(([w]) => w !== window);
      check(`H[${rest.map(([w, n]) => `${w}:${n}`).join(" ")}]`);

      screen[back](window);
      // A third for it, two thirds for the others in proportion
      const scale = ((2 / 3) * WIDTH) / rest.reduce((sum, [, n]) => sum + n, 0);
      const shares = Object.entries(px).map(([w, n]) => `${w}:${w === window ? THIRD : n * scale}`);
      check(`H[${shares.join(" ")}]`);
    });

    it("gives two that come back an equal share each", () => {
      buildUneven();
      screen.float("A");
      screen.float("B");
      check("H[C]");
      screen.float("B");
      check("H[B C]");
      screen.command("B", "WindowResizeRight", { amount: 100 });
      screen.float("A");
      check(`H[A:${THIRD} B:${(1056 * 2) / 3} C:${(856 * 2) / 3}]`);
    });

    it("takes a container's space when all in it float or are minimized", () => {
      buildColumn("V[B C]");
      screen.float("B");
      screen.minimize("C");
      check("H[A]");
      screen.unminimize("C");
      check("H[A C]");
      screen.float("B");
      check("H[A V[B C]]");
    });
  });

  describe("rearranging", () => {
    it("a swap leaves the places their sizes", () => {
      buildUneven();
      screen.swap("A", "Right");
      check("H[B:837 A:437 C:638]");
      screen.swap("C", "Left");
      check("H[B:837 C:437 A:638]");
      screen.command("B", "SwapPrev"); // round the end
      check("H[A:837 C:437 B:638]");
    });

    it("a move past a neighbour trades places", () => {
      buildUneven();
      screen.move("A", "Right");
      check("H[B:837 A:437 C:638]");
      screen.move("A", "Right");
      check("H[B:837 C:437 A:638]");
    });

    it("a move with nowhere to go changes nothing", () => {
      buildUneven();
      for (const [letter, direction] of [
        ["A", "Left"],
        ["C", "Right"],
        ["B", "Up"],
        ["B", "Down"],
      ]) {
        screen.move(letter, direction);
        check("H[A:837 B:437 C:638]");
      }
    });

    it("a swap between containers trades the places", () => {
      buildColumn("V[B C]");
      screen.command("B", "WindowResizeBottom", { amount: 100 });
      check("H[A:1156 V[B:620 C:420]:756]");
      screen.swap("A", "Right"); // with the window that had focus last in the column
      check("H[B:1156 V[A:620 C:420]:756]");
    });

    it("a split keeps the place of the window", () => {
      buildUneven();
      screen.split("B", "vertical");
      check("H[A:837 V[B]:437 C:638]");
      screen.open("D");
      check("H[A:837 V[B D]:437 C:638]");
    });

    it("the layout toggle keeps the shares", () => {
      buildUneven();
      screen.command("B", "LayoutToggle");
      check("V[A:837 B:437 C:638]");
      screen.command("B", "LayoutToggle");
      check("H[A:837 B:437 C:638]");
    });

    // forge-f0ci: as when a window closes there and one opens here
    it("a move into a container and out keeps the others' proportions", () => {
      screen.build("H[A B V[C D]]");
      screen.command("A", "WindowResizeRight", { amount: 200 });
      screen.command("C", "WindowResizeBottom", { amount: 100 });
      check("H[A:837 B:437 V[C:620 D:420]:638]");
      screen.move("B", "Right"); // to the top of the column: it comes from the left
      check(`H[A:837 V[B:${HEIGHT / 3} C:${(620 * 2) / 3} D:${(420 * 2) / 3}]:638]`);
      screen.move("B", "Left");
      const scale = ((2 / 3) * WIDTH) / (837 + 638);
      check(`H[A:${837 * scale} B:${THIRD} V[C:620 D:420]:${638 * scale}]`);
    });

    it.each([
      // Along its own row: it leaves, and the others make room for it again
      ["C", "A", "left", (w) => `H[C:${THIRD} A:${w * 837} B:${w * 437}]`],
      ["C", "A", "top", () => "H[V[C A]:837 B:437]"],
      ["C", "A", "center", () => "H[T[A C]:837 B:437]"],
    ])("a drop of %s on %s, %s, keeps the others' proportions", (letter, target, zone, after) => {
      buildUneven();
      screen.drop(letter, target, zone);
      check(after((2 * THIRD) / (837 + 437)));
    });

    it("a swap drop leaves the places their sizes, as a swap does", () => {
      screen.set("dnd-center-layout", "swap");
      buildUneven();
      screen.drop("A", "B", "center");
      check("H[B:837 A:437 C:638]");
    });

    it("reset evens out the split and the one around it", () => {
      buildColumn("V[B C]");
      screen.command("B", "WindowResizeBottom", { amount: 100 });
      check("H[A:1156 V[B:620 C:420]:756]");
      screen.command("A", "WindowResetSizes");
      check("H[A V[B:620 C:420]]");
      screen.command("A", "WindowResizeRight", { amount: 200 });
      screen.command("B", "WindowResetSizes");
      check("H[A V[B C]]");
    });

    it("the golden ratio is against one neighbour", () => {
      screen.build("H[A B C]");
      const [large, small] = [2 * THIRD * 0.618, 2 * THIRD * 0.382];
      screen.command("B", "WindowGoldenRatio");
      check(`H[A:${THIRD} B:${large} C:${small}]`);
      screen.command("B", "WindowGoldenRatio");
      check(`H[A:${THIRD} B:${large} C:${small}]`);
      screen.command("C", "WindowResetSizes");
      screen.command("C", "WindowGoldenRatio"); // the last one: with the one before it
      check(`H[A:${THIRD} B:${small} C:${large}]`);
    });
  });

  describe("resize", () => {
    it("moves one edge, in a row and in a column inside it", () => {
      screen.build("H[A V[B C D] E]");
      screen.command("B", "WindowResizeRight", { amount: 150 });
      check(`H[A:${THIRD} V[B C D]:${THIRD + 150} E:${THIRD - 150}]`);
      screen.command("C", "WindowResizeTop", { amount: 90 });
      const row = HEIGHT / 3;
      const column = `V[B:${row - 90} C:${row + 90} D:${row}]`;
      check(`H[A:${THIRD} ${column}:${THIRD + 150} E:${THIRD - 150}]`);
      screen.command("A", "WindowResizeRight", { amount: -80 });
      check(`H[A:${THIRD - 80} ${column}:${THIRD + 230} E:${THIRD - 150}]`);
      screen.command("D", "WindowResizeLeft", { amount: 80 });
      check(`H[A:${THIRD - 160} ${column}:${THIRD + 310} E:${THIRD - 150}]`);
    });

    it("does nothing at the edge of the screen", () => {
      buildUneven();
      screen.command("A", "WindowResizeLeft", { amount: 100 });
      screen.command("C", "WindowResizeRight", { amount: 100 });
      screen.command("B", "WindowResizeBottom", { amount: 100 });
      check("H[A:837 B:437 C:638]");
    });

    it("of a group moves the group's edge", () => {
      screen.build("H[A T[B C] D]");
      screen.command("C", "WindowResizeLeft", { amount: 120 });
      check(`H[A:${THIRD - 120} T[B C]:${THIRD + 120} D:${THIRD}]`);
      screen.command("C", "WindowResizeLeft", { amount: -120 });
      screen.command("B", "WindowExpand", { amount: 60 });
      check(`H[A:${THIRD} T[B C]:${THIRD + 60} D:${THIRD - 60}]`);
    });

    it("expand and shrink move both edges a nested window has", () => {
      screen.build("H[A V[B C]]");
      const half = WIDTH / 2;
      screen.command("C", "WindowExpand", { amount: 60 });
      check(`H[A:${half - 60} V[B:460 C:580]:${half + 60}]`);
      screen.command("C", "WindowShrink", { amount: 60 });
      check("H[A V[B C]]");
      screen.command("C", "WindowShrink", { amount: 60 });
      check(`H[A:${half + 60} V[B:580 C:460]:${half - 60}]`);
    });

    it("expand trades with the next window, and the last one with the one before", () => {
      screen.build("H[A B C]");
      screen.command("B", "WindowExpand", { amount: 60 });
      check(`H[A:${THIRD} B:${THIRD + 60} C:${THIRD - 60}]`);
      screen.command("B", "WindowResetSizes");
      screen.command("C", "WindowExpand", { amount: 60 });
      check(`H[A:${THIRD} B:${THIRD - 60} C:${THIRD + 60}]`);
    });

    it("a held expand key stops at the neighbour (forge-n25a)", () => {
      screen.build("H[A B C]");
      const { A } = screen.frames();
      for (let i = 0; i < 12; i++) screen.command("B", "WindowExpand", { amount: 60 });
      expect(screen.frames().A).toEqual(A);
    });

    it.each(["minimize", "float"])(
      "expand beside a window that does not tile trades with the next one (%s, forge-zyqo)",
      (leave) => {
        screen.build("H[A B C]");
        screen[leave]("B");
        screen.command("A", "WindowExpand", { amount: 80 });
        check(`H[A:${WIDTH / 2 + 80} C:${WIDTH / 2 - 80}]`);
      }
    );
  });

  describe("groups", () => {
    it.each([
      ["T", "LayoutTabbedToggle"],
      ["S", "LayoutStackedToggle"],
    ])("%s: grouping and ungrouping evens out the group, not its place", (kind, name) => {
      buildColumn("V[B C D]");
      screen.command("B", "WindowResizeBottom", { amount: 100 });
      screen.command("C", name);
      check(`H[A:1156 ${kind}[B C D]:756]`);
      screen.command("C", name);
      check("H[A:1156 V[B C D]:756]");
    });

    it("opening and closing in a group leaves its place", () => {
      buildColumn("T[B C]");
      screen.focus("B");
      screen.open("D");
      check("H[A:1156 T[B C D]:756]");
      screen.close("B");
      screen.close("D"); // one tab is no group (auto-exit-tabbed)
      check("H[A:1156 C:756]");
    });

    it("a window that leaves a group takes an equal share where it lands", () => {
      buildColumn("T[B C D]");
      screen.move("C", "Up");
      check(`H[C:${THIRD} A:${(1156 * 2) / 3} T[B D]:${(756 * 2) / 3}]`);
    });

    it("monocle and back leaves one even column", () => {
      buildColumn("V[B C]");
      screen.command("B", "WorkspaceMonocleToggle");
      check("H[T[A B C]]");
      screen.command("B", "WorkspaceMonocleToggle");
      check("V[B C A]");
    });
  });
});
