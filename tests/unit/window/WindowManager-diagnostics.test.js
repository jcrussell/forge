import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import {
  createMockWindow,
  createTiledWindow,
  createWindowManagerFixture,
} from "../../mocks/helpers/index.js";
import { WindowType } from "../../mocks/gnome/Meta.js";

describe("WindowManager diagnostics", () => {
  let ctx;
  const bundledTile = { wmClass: "Google-chrome", mode: "tile" };
  const userFloat = { wmTitle: "Microsoft Teams", mode: "float" };

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    const wm = ctx.windowManager;
    wm.windowProps = { overrides: [bundledTile, userFloat] };
    wm.ext.configMgr.bundledWindowRules = [bundledTile];
    wm.ext.configSync = {
      settingsProps: () => ({ other: { "launch-app-command": "ssh me@host" } }),
      keybindingsProps: () => ({ bindings: {} }),
    };
    vi.mocked(Main.notify).mockClear();
  });

  afterEach(() => ctx.cleanup());

  const windowsIn = (node) =>
    (node.window ? [node.window] : []).concat(node.children.flatMap(windowsIn));

  it("collects each tiled window's facts and the decision Forge acts on", () => {
    const { metaWindow } = createTiledWindow(ctx, {
      id: 41,
      wm_class: "Google-chrome",
      title: "Standup | Microsoft Teams",
      allows_resize: false,
    });

    const facts = ctx.windowManager.collectDiagnostics();
    const [win] = windowsIn(facts.tree);

    expect(win).toMatchObject({
      id: 41,
      wmClass: "Google-chrome",
      title: "Standup | Microsoft Teams",
      windowType: "NORMAL",
      clientType: "WAYLAND",
      fixedSize: true,
      validWindow: true,
      decision: { exempt: true, reason: "specific-float-rule" },
    });
    expect(win.decision).toEqual(ctx.windowManager._floatDecision(metaWindow));
    expect(facts.bundledRules).toEqual([bundledTile]);
    expect(facts.monitors.length).toBeGreaterThan(0);
  });

  it("lists each window the tree does not hold once", () => {
    const { metaWindow: tiled } = createTiledWindow(ctx, { id: 41 });
    const stray = createMockWindow({ id: 99, title: "x", window_type: WindowType.DIALOG });
    // A window on all workspaces is in every workspace's list.
    Object.defineProperty(ctx.windowManager, "windowsAllWorkspaces", {
      get: () => [tiled, stray, stray],
    });

    const facts = ctx.windowManager.collectDiagnostics();

    expect(facts.untrackedWindows.map((w) => w.id)).toEqual([99]);
  });

  it("DiagnosticsDump saves the redacted snapshot and its private map, then notifies", () => {
    createTiledWindow(ctx, {
      id: 41,
      wm_class: "Google-chrome",
      title: "Standup | Microsoft Teams",
    });
    const saveDiagnostics = vi.fn(() => ({
      snapshotPath: "/c/forge-diagnostics-1.json",
      privateDir: "/c/private",
      failedPath: null,
    }));
    ctx.windowManager.ext.configMgr.saveDiagnostics = saveDiagnostics;

    ctx.windowManager.command({ name: "DiagnosticsDump" });

    const [stamp, snapshot, privateMap] = saveDiagnostics.mock.calls[0];
    expect(stamp).toMatch(/^\d{8}-\d{6}$/);
    const json = JSON.stringify(snapshot);
    expect(json).not.toContain("Standup");
    expect(json).not.toContain("Microsoft Teams");
    expect(json).not.toContain("ssh me@host");
    expect(privateMap).toEqual({
      windowTitles: { 41: "Standup | Microsoft Teams" },
      ruleTitles: { "rule-title-1": "Microsoft Teams" },
    });
    const [title, body] = vi.mocked(Main.notify).mock.calls[0];
    expect(title).toBe("Forge diagnostics saved");
    expect(body).toContain("/c/forge-diagnostics-1.json");
    expect(body).toContain("/c/private");
  });

  it("DiagnosticsDump says so when the files could not be written", () => {
    ctx.windowManager.ext.configMgr.saveDiagnostics = () => ({
      snapshotPath: "/c/forge-diagnostics-1.json",
      privateDir: "/c/private",
      failedPath: "/c/private/forge-titles-1.json",
    });

    ctx.windowManager.command({ name: "DiagnosticsDump" });

    const [title, body] = vi.mocked(Main.notify).mock.calls[0];
    expect(title).toBe("Forge diagnostics not saved");
    expect(body).toContain("/c/private/forge-titles-1.json");
  });
});
