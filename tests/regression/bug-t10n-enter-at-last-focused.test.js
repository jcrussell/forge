import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LayoutScreen } from "../mocks/helpers/layoutScreen.js";
import {
  createWindowManagerFixture,
  createWindowNode,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";
import { MotionDirection } from "../mocks/gnome/Meta.js";

/**
 * One rule for where focus enters a container: at the window last focused in it, as in
 * i3 (con_descend_focused). Only tabbed and stacked groups remembered it.
 *
 * forge-t10n: a split was entered at its first window from the entry side.
 * forge-mxb8: a click on the title bar of a group in a stacked one went to its first tab.
 * forge-iu3l: a monitor with a minimized tile and a float was entered or not by their order.
 */
describe("focus enters where it was last", () => {
  describe("on one monitor", () => {
    let screen;

    beforeEach(() => {
      screen = new LayoutScreen();
    });

    afterEach(() => screen.cleanup());

    const focused = () => screen.focused.get_title();
    const press = (direction) => {
      screen.wm.command({ name: "Focus", direction });
      screen.settle();
    };
    const node = (id) => screen.tree.findNode(screen.windows.get(id));

    it.each(["B", "C", "D"])("a split, at %s (forge-t10n)", (last) => {
      screen.build("H[A V[B C D] E]");
      for (const [from, direction] of [
        ["A", "Right"],
        ["E", "Left"],
      ]) {
        screen.focus(last);
        screen.focus(from);
        press(direction);
        expect(focused()).toBe(last);
      }
    });

    it("a split in a split, and a group in it", () => {
      screen.build("H[A V[B H[C T[D E]]]]");
      screen.focus("D");
      screen.focus("A");
      press("Right");
      expect(focused()).toBe("D");
    });

    it("from the entry side once that window is minimized", () => {
      screen.build("H[A V[B C D]]");
      screen.focus("C");
      screen.focus("A");
      screen.minimize("C");
      press("Right");
      expect(focused()).toBe("B");
    });

    it("from the entry side once that window has moved out", () => {
      screen.build("H[A V[B C D] E]");
      screen.focus("C");
      screen.drop("C", "E", "right");
      screen.focus("A");
      press("Right");
      expect(focused()).toBe("B");
    });

    it("a click on the title bar of a nested group (forge-mxb8)", () => {
      screen.build("H[A S[B T[C D E]]]");
      screen.focus("D");
      screen.focus("B");
      const [, title] = screen.tree.titleBars.tabOf(node("D").parentNode).get_children();
      title.emit("clicked");
      screen.settle();
      expect(focused()).toBe("D");
    });
  });

  it.each([
    ["TILE", "FLOAT"],
    ["FLOAT", "TILE"],
  ])("a monitor of a minimized tile and a float (%s, %s; forge-iu3l)", (...modes) => {
    const ctx = createWindowManagerFixture({ globals: { display: { monitorCount: 2 } } });
    const add = (monitor, id, mode) =>
      createWindowNode(ctx.tree, getWorkspaceAndMonitor(ctx, 0, monitor).monitor, {
        windowOverrides: {
          id,
          monitor,
          workspace: ctx.workspaces[0],
          minimized: monitor === 1 && mode === "TILE",
        },
        mode,
      }).nodeWindow;
    const a = add(0, "A", "TILE");
    modes.forEach((mode) => add(1, mode, mode));
    const target = ctx.tree.focus(a, MotionDirection.RIGHT);
    expect(target?.nodeValue.get_id()).toBe("FLOAT");
    ctx.cleanup();
  });
});
