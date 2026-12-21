import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LayoutScreen } from "../../mocks/helpers/layoutScreen.js";

/**
 * Bugs Forge has, each with its bead. `it.fails` passes while the bug is there and
 * fails once it is fixed: then make it a plain `it` and move it beside its feature.
 */
describe("known layout bugs", () => {
  let screen;
  beforeEach(() => {
    screen = new LayoutScreen();
  });
  afterEach(() => screen.cleanup());

  const check = (layout, tolerance = 0) => expect(screen.mismatch(layout, tolerance)).toBeNull();

  it.fails.each(["swap", "move"])("%s goes past a minimized window (forge-m74h)", (verb) => {
    screen.build("H[A B C]");
    screen.minimize("B");
    screen[verb]("A", "Right");
    check("H[C A]");
  });
});
