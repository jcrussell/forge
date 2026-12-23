import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LayoutScreen } from "../../mocks/helpers/layoutScreen.js";

/**
 * Bugs Forge has, each with its bead. `it.fails` passes while the bug is there and
 * fails once it is fixed: then make it a plain `it` and move it beside its feature.
 */
describe("known layout bugs", () => {
  const WIDTH = 1912;
  let screen;
  beforeEach(() => {
    screen = new LayoutScreen();
  });
  afterEach(() => screen.cleanup());

  const check = (layout, tolerance = 0) => expect(screen.mismatch(layout, tolerance)).toBeNull();

  it.fails("equal tiles differ by a pixel at most (forge-oq4z)", () => {
    for (const letter of "ABCDEF") screen.open(letter);
    const widths = Object.values(screen.frames()).map(([, , width]) => width);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
  });

  it.fails("a held expand key stops at the neighbour (forge-n25a)", () => {
    screen.build("H[A B C]");
    const { A } = screen.frames();
    for (let i = 0; i < 12; i++) screen.command("B", "WindowExpand", { amount: 60 });
    expect(screen.frames().A).toEqual(A);
  });

  it.fails.each(["swap", "move"])("%s goes past a minimized window (forge-m74h)", (verb) => {
    screen.build("H[A B C]");
    screen.minimize("B");
    screen[verb]("A", "Right");
    check("H[C A]");
  });

  it.fails("a move at the edge leaves a float its place (forge-m74h)", () => {
    screen.build("H[A B C]");
    screen.float("C");
    screen.move("B", "Right");
    check("H[A B]");
    screen.float("C");
    check("H[A B C]");
  });

  it.fails.each(["minimize", "float"])(
    "resize and expand beside a window that does not tile (%s, forge-zyqo)",
    (leave) => {
      screen.build("H[A B C]");
      screen[leave]("B");
      screen.command("A", "WindowExpand", { amount: 80 });
      check(`H[A:${WIDTH / 2 + 80} C:${WIDTH / 2 - 80}]`, 3);
    }
  );
});
