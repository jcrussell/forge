"""Forge's settings in GNOME Shell itself: the quick settings menu, the tray icon, GNOME's own
settings that Forge overrides, the app shortcut, and a start with every setting changed."""

import json
import os
import uuid

import pytest
from framework.wait import wait_for

from .settings_screen import (
    assert_frames,
    border_kinds,
    columns,
    landed,
    near,
    on_top_titles,
    screen,
    set_forge_enabled,
    write_while_disabled,
)

GAP = 4

# --- The quick settings menu --------------------------------------------------------------------

# Where `find` is in the open menu: [x, y] of its center, or null while it is not on screen
_CENTER_JS = r"""
(() => {
  const menu = Main.panel.statusArea.quickSettings.menu;
  const all = [];
  const walk = (a) => { all.push(a); a.get_children().forEach(walk); };
  walk(menu.actor);
  if (menu._overlay) walk(menu._overlay);
  const tile = all.find((a) => a.title === "Tiling" && a.menu);
  const found = (%s)(tile);
  if (!menu.isOpen || !found?.mapped) return JSON.stringify({at: null});
  const [x, y] = found.get_transformed_position();
  const [w, h] = found.get_transformed_size();
  return JSON.stringify({at: [Math.round(x + w / 2), Math.round(y + h / 2)],
                         on: found.state ?? found.checked ?? null});
})()
"""
_TILE = "(tile) => tile"
_ARROW = "(tile) => tile?._menuButton"


def _switch(label):
    return (
        f"(tile) => tile?.menu._getMenuItems().find((i) => i.label?.text === {json.dumps(label)})"
    )


class _QuickSettings:
    """The quick settings menu, opened and clicked as a user does."""

    def __init__(self, shell_proxy):
        self._sp = shell_proxy

    def open(self):
        self._sp.eval("Main.panel.statusArea.quickSettings.menu.open(false); 'ok'")
        wait_for(
            lambda: self._sp.eval("String(Main.panel.statusArea.quickSettings.menu.isOpen)"),
            predicate=lambda v: v == "true" or v is True,
            message="the quick settings menu did not open",
        )

    def close(self):
        self._sp.eval("Main.panel.statusArea.quickSettings.menu.close(false); 'ok'")
        self._sp.wait_for_forge_settled()

    def look(self, find):
        """{'at': center or None, 'on': the state of a switch} of what `find` finds."""
        return self._sp.eval(_CENTER_JS % find)

    def click(self, find):
        seen = []

        def still():
            # Its place once the menu has been laid out: the same twice in a row
            seen.append(self.look(find)["at"])
            return len(seen) > 1 and seen[-1] is not None and seen[-1] == seen[-2]

        wait_for(still, message=f"{find} is not in the menu")
        self._sp.simulate_click(*seen[-1])


@pytest.fixture
def quick_settings(shell_proxy, clean_workspace):
    menu = _QuickSettings(shell_proxy)
    yield menu
    menu.close()


def _wait_for_setting(settings, key, value):
    wait_for(
        lambda: settings.get(key),
        predicate=lambda v: v is value,
        message=f"{key} did not become {value}",
    )


@pytest.mark.settings
class TestQuickSettings:
    def test_tiling_tile_turns_tiling_off_and_on(
        self, shell_proxy, restore_settings, two_windows, quick_settings
    ):
        """A click on Forge's tile floats the windows and takes the tray icon away."""
        first, second = two_windows
        restore_settings.set("tiling-mode-enabled", True)
        shell_proxy.activate_window(first["title"])
        area = shell_proxy.get_workspace_rect()
        assert screen(shell_proxy)["tray"] is True

        quick_settings.open()
        quick_settings.click(_TILE)
        _wait_for_setting(restore_settings, "tiling-mode-enabled", False)
        quick_settings.close()
        shell_proxy.activate_window(first["title"])
        shell_proxy.wait_for_forge_settled()
        assert border_kinds(shell_proxy) == [] and screen(shell_proxy)["tray"] is False
        shell_proxy.move_window_frame(second["title"], area["x"] + 300, area["y"] + 200)
        assert landed(shell_proxy, second)[0][:2] == (area["x"] + 300, area["y"] + 200)

        quick_settings.open()
        quick_settings.click(_TILE)
        _wait_for_setting(restore_settings, "tiling-mode-enabled", True)
        quick_settings.close()
        assert_frames(landed(shell_proxy, first, second), columns(area, 2, GAP), "tiled again")
        assert screen(shell_proxy)["tray"] is True

    def test_switches_of_the_submenu(
        self, shell_proxy, restore_settings, test_window, quick_settings
    ):
        """Each switch writes its setting, which shows on the window; the menu closes. It
        also follows a write made elsewhere."""
        labels = {
            "Gaps Hidden when Single": "window-gap-hidden-on-single",
            "Show Focus Hint Border": "focus-border-toggle",
            "Move Pointer with the Focus": "move-pointer-focus-enabled",
        }
        for key in labels.values():
            restore_settings.set(key, restore_settings.get(key))
        for label, key in labels.items():
            switch = _switch(label)
            before = restore_settings.get(key)

            quick_settings.open()
            quick_settings.click(_ARROW)
            wait_for(lambda switch=switch: quick_settings.look(switch)["at"], message=label)
            assert quick_settings.look(switch)["on"] is before, label
            for value in (not before, before):
                restore_settings.set(key, value)
                assert quick_settings.look(switch)["on"] is value, f"{label} is stale"
            quick_settings.click(switch)
            _wait_for_setting(restore_settings, key, not before)
        quick_settings.close()

        shell_proxy.activate_window(test_window["title"])
        shell_proxy.wait_for_layout_landed()
        area = shell_proxy.get_workspace_rect()
        assert_frames(landed(shell_proxy, test_window), columns(area, 1, 0), "no gap")
        assert border_kinds(shell_proxy) == []


# --- GNOME's own settings -----------------------------------------------------------------------

# (schema, key, a value of the user's, the value while Forge is enabled)
OVERRIDDEN = [
    ("org.gnome.mutter", "edge-tiling", True, False),
    ("org.gnome.mutter", "auto-maximize", True, False),
    ("org.gnome.mutter.keybindings", "toggle-tiled-left", ["<Super>F1"], []),
    ("org.gnome.mutter.keybindings", "toggle-tiled-right", ["<Super>F2"], []),
    ("org.gnome.desktop.wm.keybindings", "maximize", ["<Super>F3"], []),
    ("org.gnome.desktop.wm.keybindings", "unmaximize", ["<Super>F4"], []),
    ("org.gnome.desktop.wm.keybindings", "minimize", ["<Super>F5"], []),
    ("org.gnome.shell.keybindings", "toggle-message-tray", ["<Super>F6"], []),
    (
        "org.gnome.settings-daemon.plugins.media-keys",
        "screensaver",
        ["<Super>F7"],
        [],
    ),
]


def _gnome(shell_proxy, body, *args):
    """Run `body` (an expression of `s`, `key` and `value`) for each [schema, key, value]
    whose schema is installed; returns {key: result}."""
    return shell_proxy.eval(
        "(() => { const { Gio, GLib } = imports.gi; const out = {};"
        " for (const [schema, key, value] of %s) {"
        "   const found = Gio.SettingsSchemaSource.get_default().lookup(schema, true);"
        "   if (!found?.has_key(key)) continue;"
        "   const s = new Gio.Settings({ schema_id: schema });"
        "   out[key] = %s; }"
        " return JSON.stringify(out); })()" % (json.dumps(args), body)
    )


_READ = "s.get_value(key).deep_unpack()"
_WRITE = "s.set_value(key, new GLib.Variant(s.get_value(key).get_type_string(), value))"
_READ_USER = "s.get_user_value(key)?.deep_unpack() ?? null"
_RESTORE = f"value === null ? s.reset(key) : {_WRITE}"


@pytest.fixture
def gnome_settings(shell_proxy, clean_workspace, restore_settings):
    """The GNOME settings Forge overrides, with a value of the user's in each, and Forge
    disabled. What was there before, and Forge, are put back."""
    rows = [(schema, key, None) for schema, key, _, _ in OVERRIDDEN]
    restore_settings.set("disable-edge-tiling", True)
    set_forge_enabled(shell_proxy, False)
    original = _gnome(shell_proxy, _READ_USER, *rows)
    # This image has the schemas of a normal GNOME session, but for gnome-settings-daemon's
    assert len(original) >= 8, original
    _gnome(shell_proxy, _WRITE, *[(s, k, user) for s, k, user, _ in OVERRIDDEN])
    try:
        yield {
            "read": lambda: _gnome(shell_proxy, _READ, *rows),
            "user": {k: user for _, k, user, _ in OVERRIDDEN if k in original},
            "forge": {k: forge for _, k, _, forge in OVERRIDDEN if k in original},
        }
    finally:
        set_forge_enabled(shell_proxy, False)
        _gnome(shell_proxy, _RESTORE, *[(s, k, original.get(k)) for s, k, _ in rows])
        set_forge_enabled(shell_proxy, True)


@pytest.mark.settings
class TestGnomeOverrides:
    def test_overridden_while_enabled_and_restored(self, shell_proxy, gnome_settings):
        """All of them, both ways; one the user changes in GNOME meanwhile is left alone."""
        read, user, forge = (gnome_settings[k] for k in ("read", "user", "forge"))
        assert read() == user
        set_forge_enabled(shell_proxy, True)
        assert read() == forge
        set_forge_enabled(shell_proxy, False)
        assert read() == user

        set_forge_enabled(shell_proxy, True)
        mine = ["<Super>F9"]
        _gnome(shell_proxy, _WRITE, ("org.gnome.desktop.wm.keybindings", "minimize", mine))
        set_forge_enabled(shell_proxy, False)
        assert read() == {**user, "minimize": mine}

    def test_originals_survive_a_killed_shell(self, shell_proxy, gnome_settings):
        """A shell that ends without disabling Forge leaves the overrides in place; after the
        next start and a disable, the user's values are back."""
        read, user, forge = (gnome_settings[k] for k in ("read", "user", "forge"))
        set_forge_enabled(shell_proxy, True)
        snapshot = shell_proxy.eval(
            "JSON.stringify({text: Main.extensionManager.lookup('forge@jcrussell.github.io')"
            ".stateObj.settings.get_string('gnome-overrides-snapshot')})"
        )["text"]
        set_forge_enabled(shell_proxy, False)
        _gnome(shell_proxy, _WRITE, *[(s, k, value) for s, k, _, value in OVERRIDDEN])
        write_while_disabled(shell_proxy, {"gnome-overrides-snapshot": snapshot})
        assert read() == forge

        set_forge_enabled(shell_proxy, True)
        assert read() == forge
        set_forge_enabled(shell_proxy, False)
        assert read() == user


# --- The rest -----------------------------------------------------------------------------------


@pytest.mark.settings
def test_launch_app_command(shell_proxy, restore_settings, tmp_path, test_window):
    """Super+Shift+Return runs the command as it is set at the press."""
    for _ in range(2):
        path = tmp_path / uuid.uuid4().hex
        restore_settings.set("launch-app-command", f"touch {path}")
        shell_proxy.simulate_key_combo("shift+super+Return")
        wait_for(lambda path=path: os.path.exists(path), message=f"{path} was not created")


@pytest.mark.settings
class TestStart:
    def _start_with(self, shell_proxy, settings, values):
        """Write `values` while Forge is disabled, then enable it."""
        for key in values:
            settings.set(key, settings.get(key))  # registers it to be restored
        set_forge_enabled(shell_proxy, False)
        try:
            write_while_disabled(shell_proxy, values)
        finally:
            set_forge_enabled(shell_proxy, True)

    def test_start_with_changed_looks(
        self, shell_proxy, input_sim, restore_settings, two_windows, launch_window
    ):
        """Gaps, margins, borders, title bars and the menu are as set from the start."""
        margins = (30, 50, 70, 90)
        self._start_with(
            shell_proxy,
            restore_settings,
            {
                "window-gap-size": 6,
                "window-gap-size-increment": 2,
                **{
                    f"window-margin-{edge}": px
                    for edge, px in zip(("top", "bottom", "left", "right"), margins)
                },
                "split-border-toggle": False,
                "focus-border-radius": 5,
                "tabbed-tab-margin": 7,
                "stacked-tab-bar-height": 50,
                "tab-position": "bottom",
                "tray-icon-enabled": False,
            },
        )
        area = shell_proxy.get_workspace_rect()
        slots = columns(area, 2, 12, margins)
        assert_frames(sorted(landed(shell_proxy, *two_windows)), slots, "two tiles")
        shell_proxy.activate_window(two_windows[1]["title"])
        shell_proxy.wait_for_layout_landed()
        shown = screen(shell_proxy)
        assert [(b["kind"], b["radius"]) for b in shown["borders"]] == [("tiled", 5)], shown
        assert shown["tray"] is False

        input_sim.toggle_tabbed()
        third = launch_window()
        shell_proxy.activate_window(third["title"])
        x, y, width, height = landed(shell_proxy, third)[0]
        slot = next(s for s in slots if near(s[:1], (x,)))
        assert near((x, y, width, height), (*slot[:3], slot[3] - 50)), (slot, (x, y, width, height))
        (strip,) = screen(shell_proxy)["strips"]
        assert strip["rect"][1] >= y + height, strip
        (ax, _, aw, _), (bx, _, _, _) = strip["tabs"]
        assert abs(bx - (ax + aw) - 14) <= 1, strip

    def test_start_with_modes_off(
        self, shell_proxy, input_sim, restore_settings, two_windows, launch_window
    ):
        """Tiling off: the windows stay where they are until it is turned on. Tabbed off:
        its shortcut does nothing."""
        first, second = two_windows
        area = shell_proxy.get_workspace_rect()
        for key in ("tiling-mode-enabled", "tabbed-tiling-mode-enabled"):
            restore_settings.set(key, True)
        set_forge_enabled(shell_proxy, False)
        try:
            shell_proxy.move_window_frame(second["title"], area["x"] + 300, area["y"] + 200)
            write_while_disabled(
                shell_proxy,
                {"tiling-mode-enabled": False, "tabbed-tiling-mode-enabled": False},
            )
            before = landed(shell_proxy, first, second)
        finally:
            set_forge_enabled(shell_proxy, True)
        shell_proxy.activate_window(first["title"])
        shell_proxy.wait_for_forge_settled()
        assert landed(shell_proxy, first, second) == before
        shown = screen(shell_proxy)
        assert shown["borders"] == [] and shown["tray"] is False, shown

        restore_settings.set("tiling-mode-enabled", True)
        two = columns(area, 2, GAP)
        assert_frames(sorted(landed(shell_proxy, first, second)), two, "tiling on")
        input_sim.toggle_tabbed()
        assert_frames(sorted(landed(shell_proxy, first, second)), two, "the tabbed shortcut")
        assert screen(shell_proxy)["strips"] == []

    def test_start_with_floats_on_top(self, shell_proxy, input_sim, restore_settings, two_windows):
        """float-always-on-top-enabled off at the start pins nothing; on pins the float."""
        _first, second = two_windows
        shell_proxy.activate_window(second["title"])
        input_sim.toggle_float()
        for enabled in (False, True):
            self._start_with(
                shell_proxy, restore_settings, {"float-always-on-top-enabled": enabled}
            )
            shell_proxy.request_render()
            shell_proxy.wait_for_layout_landed()
            assert on_top_titles(shell_proxy) == ({second["title"]} if enabled else set())
