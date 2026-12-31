import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Cheatsheet } from "../../../lib/extension/cheatsheet.js";
import Clutter from "gi://Clutter";
import St from "gi://St";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { installGnomeGlobals, addSignalSupport } from "../../mocks/helpers/index.js";

/**
 * Cheatsheet behavioral tests.
 *
 * Covers two lifecycle bugs:
 *  - forge-v3y3: show() must not re-parent an overlay that is still a child of
 *    uiGroup (fast toggle within the 100ms hide ease) — Clutter double-parent.
 *  - forge-k5m6: an open overlay must re-center on monitors-changed, and the
 *    signal must be disconnected on hide()/destroy().
 */
describe("Cheatsheet", () => {
  let ctx;
  let uiGroup;
  let cheatsheet;
  let mockExt;

  beforeEach(() => {
    ctx = installGnomeGlobals({ display: { monitorCount: 1 } });

    // uiGroup that tracks parenting like Clutter: add_child sets child._parent,
    // remove_child clears it. add_child throws if the actor already has a parent
    // (mirrors clutter_actor_add_child's g_return_if_fail).
    uiGroup = {
      children: [],
      add_child: vi.fn(function (child) {
        if (child._parent != null) {
          throw new Error("The actor already has a parent");
        }
        child._parent = this;
        this.children.push(child);
      }),
      remove_child: vi.fn(function (child) {
        const i = this.children.indexOf(child);
        if (i !== -1) this.children.splice(i, 1);
        if (child._parent === this) child._parent = null;
      }),
      set_child_above_sibling: vi.fn(),
    };
    // Main.layoutManager emits monitors-changed (the real source the cheatsheet
    // connects to), so give it signal support alongside the uiGroup.
    // The work area defaults to the whole monitor; a test overrides it to
    // model the top bar.
    const layoutManager = {
      uiGroup,
      getWorkAreaForMonitor: vi.fn((index) => global.display.get_monitor_geometry(index)),
    };
    Main.layoutManager = addSignalSupport(layoutManager, "LayoutManager");

    mockExt = {
      kbdSettings: {
        list_keys: vi.fn(() => []),
        get_strv: vi.fn(() => []),
        // Real Gio.Settings.get_default_value(key) returns a GVariant; the cheatsheet
        // reads its type string to skip non-"as" keys. Default every key to "as".
        get_default_value: vi.fn(() => ({ get_type_string: () => "as" })),
        // Descriptions are read from the keybindings schema <summary>; mirror the
        // real Gio.Settings.settingsSchema -> get_key(name).get_summary() chain.
        settingsSchema: {
          get_key: vi.fn((name) => ({ get_summary: () => `summary:${name}` })),
        },
      },
    };

    cheatsheet = new Cheatsheet(mockExt);
  });

  afterEach(() => {
    delete Main.layoutManager;
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  describe("fast double-toggle (forge-v3y3)", () => {
    it("does not re-parent an overlay still parented during the hide ease", () => {
      cheatsheet.show();
      const overlay = cheatsheet._overlay;
      expect(overlay._parent).toBe(uiGroup);

      // Reproduce the window where hide() has set _visible=false but the 100ms
      // ease onComplete has NOT run, so the overlay is still parented.
      // Override ease to defer onComplete instead of running it synchronously.
      overlay.ease = vi.fn();
      cheatsheet.hide();
      expect(cheatsheet.visible).toBe(false);
      expect(overlay._parent).toBe(uiGroup); // still parented

      uiGroup.add_child.mockClear();

      // Toggling back on must not re-parent the already-parented overlay (a
      // fresh backdrop may be re-added, but never the overlay).
      expect(() => cheatsheet.show()).not.toThrow();
      expect(uiGroup.add_child).not.toHaveBeenCalledWith(overlay);
    });

    it("adds the overlay exactly once on a normal show", () => {
      cheatsheet.show();
      const overlayAdds = uiGroup.add_child.mock.calls.filter((c) => c[0] === cheatsheet._overlay);
      expect(overlayAdds).toHaveLength(1);
      expect(cheatsheet._overlay._parent).toBe(uiGroup);
    });
  });

  describe("dismiss affordances (forge-0rb6)", () => {
    it("closes on Escape", () => {
      cheatsheet.show();
      const overlay = cheatsheet._overlay;
      expect(cheatsheet.visible).toBe(true);

      overlay.emit("key-press-event", overlay, { get_key_symbol: () => Clutter.KEY_Escape });

      expect(cheatsheet.visible).toBe(false);
    });

    it("ignores non-Escape keys", () => {
      cheatsheet.show();
      const overlay = cheatsheet._overlay;

      overlay.emit("key-press-event", overlay, { get_key_symbol: () => 0x61 /* 'a' */ });

      expect(cheatsheet.visible).toBe(true);
    });

    it("closes on a click outside the panel (backdrop)", () => {
      cheatsheet.show();
      const backdrop = cheatsheet._backdrop;
      expect(backdrop).toBeTruthy();

      backdrop.emit("button-press-event", {});

      expect(cheatsheet.visible).toBe(false);
    });

    it("closes when the close button is clicked", () => {
      cheatsheet.show();
      // headerRow is the first child; its close button is the last child.
      const headerRow = cheatsheet._overlay.get_children()[0];
      const closeButton = headerRow.get_children()[headerRow.get_children().length - 1];

      closeButton.emit("clicked");

      expect(cheatsheet.visible).toBe(false);
    });

    it("removes the backdrop on hide", () => {
      cheatsheet.show();
      expect(cheatsheet._backdrop).toBeTruthy();
      cheatsheet.hide();
      expect(cheatsheet._backdrop).toBeNull();
    });

    it("never strands a parented overlay/backdrop if show() throws (forge-0rb6)", () => {
      // The real bug: a step threw mid-show, AFTER parenting the reactive
      // backdrop+panel but BEFORE _visible was set, leaving an input-grabbing
      // overlay that no dismiss path could clear. show() must catch any such
      // throw and tear down. Throw from the first step after both are parented.
      let parentedAtThrow = 0;
      uiGroup.set_child_above_sibling = vi.fn(() => {
        parentedAtThrow = uiGroup.children.length;
        throw new Error("set_child_above_sibling failed");
      });

      expect(() => cheatsheet.show()).not.toThrow();
      expect(parentedAtThrow).toBe(2);

      expect(cheatsheet.visible).toBe(false);
      // Nothing cheatsheet-owned may remain parented in the uiGroup.
      expect(uiGroup.children).toHaveLength(0);
      expect(cheatsheet._backdrop).toBeNull();
    });
  });

  describe("keybinding grouping (schema-sourced descriptions)", () => {
    it("groups by prefix and takes descriptions from the schema summary", () => {
      mockExt.kbdSettings.list_keys = vi.fn(() => [
        "window-focus-left",
        "window-snap-center",
        "totally-made-up-key",
      ]);
      mockExt.kbdSettings.get_strv = vi.fn(() => ["<Super>x"]);
      const summaries = {
        "window-focus-left": "Focus window left",
        "window-snap-center": "Snap center",
        "totally-made-up-key": "", // no summary -> fall back to key-derived text
      };
      mockExt.kbdSettings.settingsSchema.get_key = vi.fn((name) => ({
        get_summary: () => summaries[name],
      }));

      const groups = new Map(cheatsheet._getGroupedKeybindings());

      // Prefix "window-focus" -> "Focus" category; description from schema summary.
      expect(groups.get("Focus")).toEqual([
        { shortcut: "Super+X", description: "Focus window left" },
      ]);
      expect(groups.get("Snap")).toEqual([{ shortcut: "Super+X", description: "Snap center" }]);
      // Unknown prefix -> "Other"; empty summary -> _keyToDescription fallback.
      expect(groups.get("Other")).toEqual([
        { shortcut: "Super+X", description: "Totally Made Up Key" },
      ]);
    });

    it("names keys the way the keyboard labels them", () => {
      expect(cheatsheet._formatShortcut("<Super>h")).toBe("Super+H");
      expect(cheatsheet._formatShortcut("<Shift><Super>slash")).toBe("Shift+Super+/");
      expect(cheatsheet._formatShortcut("<Primary><Super>bracketright")).toBe("Ctrl+Super+]");
      expect(cheatsheet._formatShortcut("<Ctrl><Super><Shift>plus")).toBe("Ctrl+Super+Shift+Plus");
      expect(cheatsheet._formatShortcut("<Ctrl><Super>KP_Subtract")).toBe("Ctrl+Super+Num\u00a0-");
      // The default preferences binding, and Mutter's other spellings.
      expect(cheatsheet._formatShortcut("<Super>Period")).toBe("Super+.");
      expect(cheatsheet._formatShortcut("<control><shft><mod1>comma")).toBe("Ctrl+Shift+Alt+,");
      expect(cheatsheet._formatShortcut("<Super>Left")).toBe("Super+\u2190");
      expect(cheatsheet._formatShortcut("<Super>Return")).toBe("Super+Enter");
    });

    it("gives every shortcut in a column the width of the widest, up to a cap", () => {
      mockExt.kbdSettings.list_keys = vi.fn(() => ["window-focus-left", "window-focus-right"]);
      mockExt.kbdSettings.get_strv = vi.fn(() => ["<Super>x"]);
      cheatsheet._buildOverlay();
      const [column] = cheatsheet._keyColumns;
      expect(column).toHaveLength(2);
      column[0].width = 120;
      column[1].width = 180;

      cheatsheet.show();
      expect(column.map((l) => l.get_preferred_width(-1)[1])).toEqual([180, 180]);
      expect(column.every((l) => l.clutter_text.line_wrap && l.clutter_text.ellipsize === 0)).toBe(
        true
      );

      // A list wider than the cap wraps at the cap.
      cheatsheet.hide();
      cheatsheet._buildOverlay();
      const [wide] = cheatsheet._keyColumns;
      wide[0].width = 120;
      wide[1].width = 500;
      cheatsheet.show();
      expect(wide.map((l) => l.get_preferred_width(-1)[1])).toEqual([240, 240]);
    });

    it("caps the column in physical pixels and follows a new scale factor", () => {
      mockExt.kbdSettings.list_keys = vi.fn(() => ["window-focus-left", "window-focus-right"]);
      mockExt.kbdSettings.get_strv = vi.fn(() => ["<Super>x"]);
      St.__setScaleFactor(2);
      try {
        cheatsheet._buildOverlay();
        const [column] = cheatsheet._keyColumns;
        column[0].width = 120;
        column[1].width = 1000;
        cheatsheet.show();
        expect(column[0].get_preferred_width(-1)[1]).toBe(480);

        St.__setScaleFactor(1);
        Main.layoutManager.emit("monitors-changed");
        expect(column[0].get_preferred_width(-1)[1]).toBe(240);
      } finally {
        St.__resetScaleFactor();
      }
    });

    it("skips non-'as' keys so get_strv never trips a GLib CRITICAL (forge-u7t0)", () => {
      mockExt.kbdSettings.list_keys = vi.fn(() => ["window-focus-left", "mod-mask-mouse-tile"]);
      // mod-mask-mouse-tile is type "s"; every other shortcut key is "as".
      mockExt.kbdSettings.get_default_value = vi.fn((key) => ({
        get_type_string: () => (key === "mod-mask-mouse-tile" ? "s" : "as"),
      }));
      const getStrv = vi.fn(() => ["<Super>x"]);
      mockExt.kbdSettings.get_strv = getStrv;

      const groups = new Map(cheatsheet._getGroupedKeybindings());

      // The string-typed key is never passed to get_strv (which would log a CRITICAL).
      expect(getStrv).not.toHaveBeenCalledWith("mod-mask-mouse-tile");
      expect(getStrv).toHaveBeenCalledWith("window-focus-left");
      // ...and it does not appear in any rendered group.
      const allShortcuts = [...groups.values()].flat();
      expect(allShortcuts).toEqual([
        { shortcut: "Super+X", description: "summary:window-focus-left" },
      ]);
    });
  });

  describe("re-center on monitors-changed (forge-k5m6)", () => {
    it("connects monitors-changed on show and re-centers when geometry changes", () => {
      cheatsheet.show();
      expect(Main.layoutManager.hasHandlers("monitors-changed")).toBe(true);

      const overlay = cheatsheet._overlay;
      // Give the overlay a known size so centering math is deterministic.
      overlay.width = 400;
      overlay.height = 300;
      const beforeX = overlay.x;

      // Simulate a resolution/monitor change to a different geometry.
      global.display.get_monitor_geometry.mockReturnValue({
        x: 0,
        y: 0,
        width: 800,
        height: 600,
      });
      const setPosSpy = vi.spyOn(overlay, "set_position");
      Main.layoutManager.emit("monitors-changed");

      expect(setPosSpy).toHaveBeenCalled();
      // New center: (800-400)/2 = 200, (600-300)/2 = 150.
      expect(overlay.x).toBe(200);
      expect(overlay.y).toBe(150);
      expect(overlay.x).not.toBe(beforeX);
    });

    it("caps a sheet taller than the work area to it and lets the rows scroll (forge-5kb9)", () => {
      global.display.get_monitor_geometry.mockReturnValue({
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
      });
      Main.layoutManager.getWorkAreaForMonitor.mockReturnValue({
        x: 0,
        y: 32,
        width: 1920,
        height: 1048,
      });
      cheatsheet._buildOverlay();
      const overlay = cheatsheet._overlay;
      // The natural size with the default keybindings on GNOME 48.
      overlay.width = 912;
      overlay.height = 1488;

      cheatsheet.show();

      expect(overlay.get_preferred_height(-1)[1]).toBe(1048);
      expect(overlay.x).toBe(504);
      expect(overlay.y).toBe(32);
      const scroll = overlay.children.find((c) => c instanceof St.ScrollView);
      expect(scroll?.child).toBeInstanceOf(St.BoxLayout);
    });

    it("drops the cap when the sheet fits a new work area", () => {
      global.display.get_monitor_geometry.mockReturnValue({
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
      });
      Main.layoutManager.getWorkAreaForMonitor.mockReturnValue({
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
      });
      cheatsheet._buildOverlay();
      const overlay = cheatsheet._overlay;
      overlay.width = 912;
      overlay.height = 1488;
      cheatsheet.show();
      expect(overlay.get_preferred_height(-1)[1]).toBe(1080);

      global.display.get_monitor_geometry.mockReturnValue({
        x: 0,
        y: 0,
        width: 2560,
        height: 1600,
      });
      Main.layoutManager.getWorkAreaForMonitor.mockReturnValue({
        x: 0,
        y: 0,
        width: 2560,
        height: 1600,
      });
      Main.layoutManager.emit("monitors-changed");

      expect(overlay.get_preferred_height(-1)[1]).toBe(1488);
      expect(overlay.y).toBe(56);
    });

    it("recentres in a work area that changes while it is shown", () => {
      global.display.get_monitor_geometry.mockReturnValue({
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
      });
      Main.layoutManager.getWorkAreaForMonitor.mockReturnValue({
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
      });
      cheatsheet._buildOverlay();
      const overlay = cheatsheet._overlay;
      overlay.width = 912;
      overlay.height = 1488;
      cheatsheet.show();

      // A top bar appears.
      Main.layoutManager.getWorkAreaForMonitor.mockReturnValue({
        x: 0,
        y: 32,
        width: 1920,
        height: 1048,
      });
      global.display.emit("workareas-changed");

      expect(overlay.get_preferred_height(-1)[1]).toBe(1048);
      expect(overlay.y).toBe(32);

      cheatsheet.hide();
      expect(global.display.hasHandlers("workareas-changed")).toBe(false);
    });

    it("does not throw or move the overlay when geometry is unavailable (forge-fhen.10)", () => {
      cheatsheet.show();
      const overlay = cheatsheet._overlay;
      const setPosSpy = vi.spyOn(overlay, "set_position");

      // get_monitor_geometry returns null for an invalid index (e.g. a -1 current
      // monitor mid monitors-changed). _recenter must bail, not crash on .x/.width.
      global.display.get_monitor_geometry.mockReturnValue(null);
      expect(() => Main.layoutManager.emit("monitors-changed")).not.toThrow();
      expect(setPosSpy).not.toHaveBeenCalled();
    });

    it("disconnects monitors-changed on hide", () => {
      cheatsheet.show();
      const disconnectSpy = vi.spyOn(Main.layoutManager, "disconnect");
      cheatsheet.hide();
      expect(disconnectSpy).toHaveBeenCalled();
      expect(Main.layoutManager.hasHandlers("monitors-changed")).toBe(false);
    });

    it("stops re-centering once hidden", () => {
      cheatsheet.show();
      const overlay = cheatsheet._overlay;
      overlay.ease = vi.fn(); // keep the fading overlay alive
      cheatsheet.hide();
      const setPosSpy = vi.spyOn(overlay, "set_position");
      Main.layoutManager.emit("monitors-changed");
      expect(setPosSpy).not.toHaveBeenCalled();
      expect(Main.layoutManager.getHandlerCount("monitors-changed")).toBe(0);
    });

    it("keeps exactly one handler across show/hide/show", () => {
      cheatsheet.show();
      cheatsheet.hide();
      cheatsheet.show();
      expect(Main.layoutManager.getHandlerCount("monitors-changed")).toBe(1);
    });

    it("keeps exactly one handler when re-shown during the hide ease", () => {
      cheatsheet.show();
      // Defer the ease so the overlay outlives hide() and is reused by show().
      cheatsheet._overlay.ease = vi.fn();
      cheatsheet.hide();
      cheatsheet.show();
      expect(Main.layoutManager.getHandlerCount("monitors-changed")).toBe(1);
    });

    it("disconnects monitors-changed on destroy", () => {
      cheatsheet.show();
      // Keep the overlay parented (defer ease) so destroy exercises the live path.
      cheatsheet._overlay.ease = vi.fn();
      const disconnectSpy = vi.spyOn(Main.layoutManager, "disconnect");
      cheatsheet.destroy();
      expect(disconnectSpy).toHaveBeenCalled();
      expect(Main.layoutManager.hasHandlers("monitors-changed")).toBe(false);
    });
  });
});

/**
 * GNOME 51 removed St's `vertical` property (gjs.guide "Port Extensions to GNOME
 * Shell 51"); constructing `new St.BoxLayout({ vertical: true })` there throws
 * "No property vertical on StBoxLayout", so the overlay never builds. Below 48 the
 * `orientation` prop does not exist yet, so `vertical` is still the only option.
 */
describe("Cheatsheet layout orientation per GNOME version", () => {
  afterEach(() => {
    vi.doUnmock("resource:///org/gnome/shell/misc/config.js");
    vi.resetModules();
  });

  async function buildOverlay(packageVersion) {
    vi.resetModules();
    vi.doMock("resource:///org/gnome/shell/misc/config.js", () => ({
      PACKAGE_VERSION: packageVersion,
    }));
    const { Cheatsheet: FreshCheatsheet } = await import("../../../lib/extension/cheatsheet.js");
    const sheet = new FreshCheatsheet({
      kbdSettings: {
        list_keys: vi.fn(() => ["window-focus-left"]),
        get_strv: vi.fn(() => ["<Super>h"]),
        get_default_value: vi.fn(() => ({ get_type_string: () => "as" })),
        settingsSchema: { get_key: vi.fn(() => ({ get_summary: () => "Focus left" })) },
      },
    });
    sheet._buildOverlay();
    return sheet._overlay;
  }

  function boxLayouts(actor, out = []) {
    if (actor?.constructParams) out.push(actor);
    for (const child of [...(actor?.children ?? []), actor?.child])
      if (child) boxLayouts(child, out);
    return out;
  }

  it("GNOME 51: never passes `vertical` and lays out via orientation", async () => {
    const overlay = await buildOverlay("51.0");
    const boxes = boxLayouts(overlay);
    // overlay, header row, content row, 2 columns, 1 category section (+ its rows)
    expect(boxes.length).toBeGreaterThanOrEqual(6);
    for (const box of boxes) expect(box.constructParams).not.toHaveProperty("vertical");

    const [headerRow, { child: contentBox }] = overlay.children;
    const [leftColumn, rightColumn] = contentBox.children;
    expect(overlay.orientation).toBe(Clutter.Orientation.VERTICAL);
    expect(headerRow.orientation).toBe(Clutter.Orientation.HORIZONTAL);
    expect(contentBox.orientation).toBe(Clutter.Orientation.HORIZONTAL);
    expect(leftColumn.orientation).toBe(Clutter.Orientation.VERTICAL);
    expect(rightColumn.orientation).toBe(Clutter.Orientation.VERTICAL);
    expect(leftColumn.children[0].orientation).toBe(Clutter.Orientation.VERTICAL);
  });

  it("GNOME 47: keeps the legacy `vertical` prop (orientation not available yet)", async () => {
    const overlay = await buildOverlay("47.0");
    const [, { child: contentBox }] = overlay.children;
    expect(overlay.constructParams).toMatchObject({ vertical: true });
    expect(overlay.constructParams).not.toHaveProperty("orientation");
    expect(contentBox.constructParams).toMatchObject({ vertical: false });
    expect(contentBox.children[0].constructParams).toMatchObject({ vertical: true });
  });
});
