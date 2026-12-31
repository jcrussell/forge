import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LayoutScreen } from "../mocks/helpers/layoutScreen.js";

/**
 * forge-wryp: Move took a window into a container whose windows are all minimized, so
 * the key press did nothing that shows. Focus and swap step past such a container
 * (forge-mfno); Move does too.
 */
describe("forge-wryp: Move steps past a container that shows no tile", () => {
  let screen;

  beforeEach(() => {
    screen = new LayoutScreen();
  });

  afterEach(() => screen.cleanup());

  const move = (before, hidden, letter, direction, after) => {
    screen.build(before);
    for (const id of hidden) screen.minimize(id);
    screen.move(letter, direction);
    expect(screen.mismatch(after)).toBe(null);
  };

  it.each(["V", "T", "S"])("trades places with the tile beyond it (%s)", (kind) => {
    move(`H[A ${kind}[B C] D]`, "BC", "A", "Right", "H[D A]");
    screen.unminimize("B");
    screen.unminimize("C");
    expect(screen.mismatch(`H[D ${kind}[B C] A]`)).toBe(null);
  });

  it("goes into the container beyond it", () => {
    move("H[A V[B C] V[D E]]", "BC", "A", "Right", "H[V[A D E]]");
  });

  it("stays when there is nothing beyond it", () => {
    move("H[A V[B C]]", "BC", "A", "Right", "H[A]");
    screen.unminimize("B");
    screen.unminimize("C");
    expect(screen.mismatch("H[A V[B C]]")).toBe(null);
  });
});
