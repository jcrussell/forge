import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LayoutScreen } from "../mocks/helpers/layoutScreen.js";

/**
 * A tab that is a split of one window (its other window closed) leaves that split
 * when it moves or drops next to the other tab. The group was settled in between,
 * with one tab left, so auto-exit-tabbed ended it although it keeps two tabs.
 */
describe("a tabbed group a window moves or drops within stays a group", () => {
  let screen;

  beforeEach(() => {
    screen = new LayoutScreen();
    screen.build("H[X T[A V[B C]]]");
    screen.close("C");
  });

  afterEach(() => screen.cleanup());

  it("on a move beside the other tab", () => {
    screen.move("B", "Left");
    expect(screen.mismatch("H[X T[A B]]")).toBeNull();
  });

  it("on a drop on the middle of the other tab", () => {
    screen.drop("B", "A", "center");
    expect(screen.mismatch("H[X T[A B]]")).toBeNull();
  });

  it("but not when the window leaves the group", () => {
    screen.drop("B", "X", "left");
    expect(screen.mismatch("H[B X H[A]]")).toBeNull();
  });
});
