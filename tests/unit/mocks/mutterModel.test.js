import { describe, it, expect, vi, afterEach } from "vitest";
import { installGnomeGlobals } from "../../mocks/helpers/globalSetup.js";
import { createMockWindow } from "../../mocks/helpers/mockWindow.js";

/**
 * The mocks emit the signals Mutter emits from inside a call, in its order,
 * or a handler Forge binds never runs in a unit test (forge-dvfh).
 */
describe("signals the mocks emit from inside a Mutter call", () => {
  let globals;

  afterEach(() => globals.cleanup());

  it("remove_workspace adds each window to the neighbour (window-added), then workspace-changed", () => {
    globals = installGnomeGlobals({ workspaceManager: { workspaceCount: 2 } });
    const [ws0, ws1] = globals.workspaces;
    const win = createMockWindow({ workspace: ws1 });
    ws1._windows.push(win);
    const order = [];
    ws0.connect("window-added", (ws, w) => order.push(["window-added", ws, w, w.get_workspace()]));
    win.connect("workspace-changed", () => order.push(["workspace-changed"]));

    globals.workspaceManager.remove_workspace(ws1, 0);

    expect(order).toEqual([["window-added", ws0, win, ws0], ["workspace-changed"]]);
  });

  it("move_to_monitor emits window-entered-monitor on the display when the monitor changes", () => {
    globals = installGnomeGlobals({ display: { monitorCount: 2 } });
    const win = createMockWindow({ monitor: 0 });
    const entered = vi.fn();
    global.display.connect("window-entered-monitor", entered);

    win.move_to_monitor(0);
    expect(entered).not.toHaveBeenCalled();

    win.move_to_monitor(1);
    expect(entered.mock.calls).toEqual([[global.display, 1, win]]);
    expect(win.get_monitor()).toBe(1);
  });

  it("make_above and unmake_above notify above only when the value changes", () => {
    globals = installGnomeGlobals();
    const win = createMockWindow();
    const notified = vi.fn();
    win.connect("notify::above", notified);

    win.make_above();
    win.make_above();
    expect(notified).toHaveBeenCalledTimes(1);
    expect(win.is_above()).toBe(true);

    win.unmake_above();
    win.unmake_above();
    expect(notified).toHaveBeenCalledTimes(2);
    expect(win.is_above()).toBe(false);
  });
});
