import { describe, it, expect, afterEach } from "vitest";
import { MotionDirection } from "../mocks/gnome/Meta.js";
import { createTreeFixture, getMonitors, createWindowNode } from "../mocks/helpers/index.js";

/**
 * forge-6awr, forge-9qi6: directional focus steps past a minimized window by
 * looking again from it. Across monitors the neighbour came from the monitor a
 * window reports, not the one the tree has it on, so a minimized window that
 * still reported the monitor the focus came from sent the search back to
 * itself, until the stack overflowed.
 */
describe("directional focus past a minimized window on another monitor", () => {
  let ctx;

  afterEach(() => ctx.cleanup());

  it("ends at the last monitor when the windows it steps past report another", () => {
    ctx = createTreeFixture({ fullExtWm: true, globals: { display: { monitorCount: 2 } } });
    const [left, right] = getMonitors(ctx);
    const window = (parent, overrides) =>
      createWindowNode(ctx.tree, parent, {
        windowOverrides: { workspace: ctx.workspaces[0], ...overrides },
      }).nodeWindow;
    const from = window(left, { id: "from", monitor: 0 });
    window(left, { id: "minimized-left", monitor: 0, minimized: true });
    // On the right monitor in the tree, but Mutter has not moved it there yet
    window(right, { id: "minimized-right", monitor: 0, minimized: true });

    expect(ctx.tree.focus(from, MotionDirection.RIGHT)).toBeNull();
  });

  it("crosses from the monitor the tree has a window on, not the one it reports", () => {
    ctx = createTreeFixture({ fullExtWm: true, globals: { display: { monitorCount: 2 } } });
    const [left, right] = getMonitors(ctx);
    const window = (parent, overrides) =>
      createWindowNode(ctx.tree, parent, {
        windowOverrides: { workspace: ctx.workspaces[0], ...overrides },
      }).nodeWindow;
    const target = window(left, { id: "left", monitor: 0 });
    // On the right monitor in the tree, but Mutter has not moved it there yet
    const from = window(right, { id: "from", monitor: 0 });

    expect(ctx.tree.focus(from, MotionDirection.LEFT)).toBe(target);
  });
});
