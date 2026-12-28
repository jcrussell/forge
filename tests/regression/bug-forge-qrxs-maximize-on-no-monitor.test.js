import { describe, it, expect, vi, afterEach } from "vitest";
import { MaximizeFlags, Window } from "../mocks/gnome/Meta.js";

/**
 * forge-ff96, forge-qrxs: a window is on no monitor while it plays its close animation, and when
 * the last monitor is gone. Mutter crashes the shell when it is asked to maximize the first
 * (before 49) or to unmaximize the second (before 49.6 and 50.2).
 */
describe.each(["45.0", "48.8", "50.0"])("GNOME %s: a window on no monitor", (version) => {
  const load = async () => {
    vi.resetModules();
    vi.doMock("resource:///org/gnome/shell/misc/config.js", () => ({ PACKAGE_VERSION: version }));
    return await import("../../lib/extension/compat.js");
  };

  afterEach(() => vi.doUnmock("resource:///org/gnome/shell/misc/config.js"));

  it("is not maximized (forge-ff96)", async () => {
    const Compat = await load();
    const window = new Window();
    vi.spyOn(window, "get_monitor").mockReturnValue(-1);

    Compat.maximize(window);

    expect(Compat.getMaximizeFlags(window)).toBe(0);
  });

  it("is not unmaximized (forge-qrxs)", async () => {
    const Compat = await load();
    const window = new Window();
    Compat.maximize(window);
    vi.spyOn(window, "get_monitor").mockReturnValue(-1);

    Compat.unmaximize(window);

    expect(Compat.getMaximizeFlags(window)).toBe(MaximizeFlags.BOTH);
  });
});
