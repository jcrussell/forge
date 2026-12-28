import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LayoutScreen } from "../mocks/helpers/layoutScreen.js";

/**
 * forge-o7wv: a top or bottom drop on a tabbed or stacked group went to the left or
 * right of it when the group was in a row, while the preview covered its top or
 * bottom half. The drop only took "before" or "after" from the edge, and the
 * direction from the container around the group. It now takes both from the edge,
 * as i3 does: the group and the window share a split of that direction.
 */
describe("forge-o7wv: an edge drop on a group lands on that edge", () => {
  let screen;

  beforeEach(() => {
    screen = new LayoutScreen();
  });

  afterEach(() => screen.cleanup());

  it.each([
    ["top", "H[A T[B C] D]", "H[V[A T[B C]] D]"],
    ["bottom", "H[A T[B C] D]", "H[V[T[B C] A] D]"],
    ["top", "H[A S[B C] D]", "H[V[A S[B C]] D]"],
    ["left", "V[A T[B C] D]", "V[H[A T[B C]] D]"],
    ["right", "V[A S[B C] D]", "V[H[S[B C] A] D]"],
    // Only the group is left: its container turns
    ["top", "H[A T[B C]]", "V[A T[B C]]"],
    // The container around the two is gone once A leaves it
    ["top", "V[H[A T[B C]] D]", "V[A T[B C] D]"],
    ["bottom", "H[V[A S[B C]] D]", "H[V[S[B C] A] D]"],
  ])("%s, in %s", (zone, before, after) => {
    screen.build(before);
    screen.drop("A", "C", zone);
    expect(screen.mismatch(after)).toBe(null);
  });

  it.each([
    ["top", "H[A V[B T[C D]]]"],
    ["left", "H[A B T[C D]]"],
  ])("%s, a tab dropped on its own group leaves it", (zone, after) => {
    screen.build("H[A T[B C D]]");
    screen.drop("B", "D", zone);
    expect(screen.mismatch(after)).toBe(null);
  });

  it("beside a tile of a split in a monitor that is a group", () => {
    screen.build("H[A V[B C]]");
    const node = (id) => screen.tree.findNode(screen.windows.get(id));
    const monitor = node("A").parentNode;
    monitor.layout = "TABBED";
    screen.wm.renderTree("test");
    screen.settle();
    screen.drop("B", "C", "right");
    expect(screen.tree.verifyIntegrity()).toEqual([]);
    expect(node("B").parentNode === node("C").parentNode).toBe(true);
    expect(node("B").parentNode.layout).toBe("HSPLIT");
    expect(monitor.layout).toBe("TABBED");
  });

  it("previews the half of the group it lands on", () => {
    screen.build("H[A T[B C] D]");
    const { x, y, width, height } = screen.windows.get("C").get_frame_rect();
    screen.drop("A", "C", "top");
    expect([screen.preview.x, screen.preview.y]).toEqual([x, y]);
    expect([screen.preview.width, screen.preview.height]).toEqual([width, Math.floor(height / 2)]);
  });
});
