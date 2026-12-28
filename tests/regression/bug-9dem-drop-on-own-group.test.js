import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LayoutScreen } from "../mocks/helpers/layoutScreen.js";
import { NODE_TYPES } from "../../lib/extension/tree.js";
import { holdDrag, setPointer } from "../mocks/helpers/index.js";

/**
 * forge-9dem: a small drag of the shown tab, released where it began, is over the
 * next tab of its group, which was hidden behind it. That counted as a center drop on
 * that tab, and moved the dragged one to the end of its group. i3 ignores a drop of a
 * window on itself.
 *
 * forge-xtpk: on X11 a window that closed under a pointer that keeps still stayed in the
 * list of drop targets. It has no node, so the drop did nothing, although another tile
 * was under the pointer by then.
 */
describe("what a drop can land on", () => {
  let screen;

  beforeEach(() => {
    screen = new LayoutScreen();
  });

  afterEach(() => screen.cleanup());

  const group = () =>
    screen.tree
      .findNode(screen.windows.get("B"))
      .parentNode.getNodeByType(NODE_TYPES.WINDOW)
      .map((w) => w.nodeValue.get_id())
      .join("");

  describe.each(["T", "S"])("a member of its own group (%s)", (kind) => {
    it.each(["tabbed", "stacked", "swap"])("center, %s: nothing moves", (centerLayout) => {
      screen.set("dnd-center-layout", centerLayout);
      screen.build(`H[A ${kind}[B C D]]`);
      screen.drop("B", "D", "center");
      expect(group()).toBe("BCD");
      expect(screen.mismatch(`H[A ${kind}[B C D]]`)).toBe(null);
    });

    it("center: no preview either", () => {
      screen.build(`H[A ${kind}[B C D]]`);
      const [b, d] = ["B", "D"].map((id) => screen.tree.findNode(screen.windows.get(id)));
      holdDrag(screen.wm, b, d);
      const { x, y, width, height } = d.nodeValue.get_frame_rect();
      setPointer(x + width / 2, y + height / 2);
      const shown = vi.spyOn(screen.wm, "_showDropPreview");
      screen.wm.moveWindowToPointer(b, true);
      expect(shown.mock.calls.map(([, operation]) => operation)).toEqual([null]);
    });

    it("an edge takes it out of the group", () => {
      screen.build(`H[A ${kind}[B C D]]`);
      screen.drop("B", "D", "right");
      expect(screen.mismatch(`H[A ${kind}[C D] B]`)).toBe(null);
    });
  });

  it("center, when the group is the monitor: nothing moves", () => {
    screen.build("H[A B C]");
    const { parentNode: monitor } = screen.tree.findNode(screen.windows.get("B"));
    monitor.layout = "TABBED";
    screen.wm.renderTree("test");
    screen.settle();
    screen.drop("B", "C", "center");
    expect(group()).toBe("ABC");
  });

  it("the tile under a window that closed (forge-xtpk)", () => {
    screen.build("H[A B C]");
    const [a, b, c] = ["A", "B", "C"].map((id) => screen.tree.findNode(screen.windows.get(id)));
    const { x, y } = b.nodeValue.get_frame_rect();
    holdDrag(screen.wm, a, b);
    screen.wm.sortedWindows = [b.nodeValue, c.nodeValue];
    screen.tree.removeNode(b);
    c.nodeValue.move_frame(true, x, y);
    setPointer(x + 100, y + 500);
    expect(screen.wm.findNodeWindowAtPointer(a) === c).toBe(true);
  });
});
