"""Settings that turn a mode off and on with windows open: tiling, tabbed, stacked, Always on
Top for floats, and the reload of the window rules (docs/user/layouts.md, rules.md)."""

import contextlib
import json
import os
import signal

import pytest
from framework.wait import wait_for

from .settings_screen import (
    CLASS_B,
    assert_frames,
    border_kinds,
    columns,
    frames,
    is_above,
    landed,
    near,
    on_top_titles,
    screen,
)

GAP = 4


def _dialog_of(window):
    return {"title": f"{window['title']} (dialog)"}


def _open_dialog(shell_proxy, window):
    os.kill(window["pid"], signal.SIGUSR1)
    dialog = _dialog_of(window)
    wait_for(lambda: dialog["title"] in frames(shell_proxy), message="the dialog did not open")
    shell_proxy.wait_for_layout_landed()
    return dialog


def _tab_counts(shell_proxy):
    return sorted(len(s["tabs"]) for s in screen(shell_proxy)["strips"])


@pytest.mark.settings
class TestTilingMode:
    def test_off_and_on_with_tiles_a_float_and_a_dialog(
        self, shell_proxy, input_sim, restore_settings, three_windows, launch_window
    ):
        """Off: nothing moves, the borders go, a window goes where it is moved to and a new one
        does not tile. On: the tiles are back in their places, the new window takes one, and
        what floated for itself still does, where it was."""
        first, second, floated = three_windows
        shell_proxy.activate_window(floated["title"])
        input_sim.toggle_float()
        dialog = _open_dialog(shell_proxy, first)
        area = shell_proxy.get_workspace_rect()
        everything = (first, second, floated, dialog)
        before = landed(shell_proxy, *everything)
        assert_frames(before[:2], columns(area, 2, GAP), "two tiles")

        restore_settings.set("tiling-mode-enabled", False)
        assert landed(shell_proxy, *everything) == before
        assert border_kinds(shell_proxy) == []
        fourth = launch_window()
        shell_proxy.move_window_frame(second["title"], area["x"] + 300, area["y"] + 200)
        rects = landed(shell_proxy, *everything, fourth)
        assert rects[0] == before[0] and rects[2:4] == before[2:], (before, rects)
        assert rects[1][:2] == (area["x"] + 300, area["y"] + 200), rects[1]
        assert rects[4][3] < area["height"] * 0.8, f"the new window tiled: {rects[4]}"

        restore_settings.set("tiling-mode-enabled", True)
        rects = landed(shell_proxy, *everything, fourth)
        assert_frames(sorted([*rects[:2], rects[4]]), columns(area, 3, GAP), "three tiles")
        assert rects[0][0] < rects[1][0], "the two tiles changed places"
        assert rects[2] == before[2], "the float moved"
        assert rects[3][2:] == before[3][2:], "the dialog changed size"

    def test_off_and_on_with_a_group(
        self, shell_proxy, input_sim, restore_settings, two_windows, launch_window
    ):
        """A tab group: off, no tab bar is left on screen; on, the group is back."""
        _first, second = two_windows
        shell_proxy.activate_window(second["title"])
        input_sim.toggle_tabbed()
        third = launch_window()
        before = landed(shell_proxy, second, third)
        assert before[0] == before[1] and _tab_counts(shell_proxy) == [2]

        restore_settings.set("tiling-mode-enabled", False)
        assert _tab_counts(shell_proxy) == []
        restore_settings.set("tiling-mode-enabled", True)
        assert landed(shell_proxy, second, third) == before
        assert _tab_counts(shell_proxy) == [2]


@pytest.mark.settings
class TestLayoutModes:
    def test_off_and_on_with_both_kinds_of_group(
        self, shell_proxy, input_sim, restore_settings, two_windows, launch_window
    ):
        """Turning one mode off makes splits of its groups only, and its shortcut does
        nothing; turning it on brings them back as they were."""
        first, second = two_windows
        shell_proxy.activate_window(second["title"])
        input_sim.toggle_tabbed()
        tabs = (second, launch_window())
        shell_proxy.activate_window(first["title"])
        input_sim.toggle_stacked()
        stack = (first, launch_window())
        everything = (*stack, *tabs)
        before = landed(shell_proxy, *everything)
        assert before[0] == before[1] and before[2] == before[3], before
        assert _tab_counts(shell_proxy) == [2, 2]

        for key, group, other, toggle in [
            ("tabbed-tiling-mode-enabled", tabs, stack, input_sim.toggle_tabbed),
            ("stacked-tiling-mode-enabled", stack, tabs, input_sim.toggle_stacked),
        ]:
            shell_proxy.activate_window(group[1]["title"])
            restore_settings.set(key, False)
            a, b = landed(shell_proxy, *group)
            assert a[1] == b[1] and b[0] >= a[0] + a[2], f"{key} off: {a}, {b} not side by side"
            assert_frames(
                landed(shell_proxy, *other), [before[everything.index(w)] for w in other], key
            )
            assert _tab_counts(shell_proxy) == [2]
            toggle()
            assert landed(shell_proxy, *group) == [a, b], f"the shortcut of {key} did something"

            restore_settings.set(key, True)
            assert landed(shell_proxy, *everything) == before, f"{key} on again"
            assert _tab_counts(shell_proxy) == [2, 2]


@pytest.mark.settings
class TestFloatAlwaysOnTop:
    def test_on_and_off_with_a_window_the_user_keeps_on_top(
        self, shell_proxy, input_sim, restore_settings, three_windows
    ):
        """On, the open floats stay over the tile that has focus; off, they do not. The
        user's own Always on Top window is on top throughout."""
        tile, floated, own = three_windows
        shell_proxy.activate_window(floated["title"])
        input_sim.toggle_float()
        dialog = _open_dialog(shell_proxy, tile)
        shell_proxy.on_window(own, "win.make_above()")
        shell_proxy.wait_for_layout_landed()
        assert on_top_titles(shell_proxy) == {own["title"]}

        for enabled in (True, False, True):
            restore_settings.set("float-always-on-top-enabled", enabled)
            pinned = {floated["title"], dialog["title"]} if enabled else set()
            assert on_top_titles(shell_proxy) == {own["title"]} | pinned, enabled
            shell_proxy.activate_window(floated["title"])
            shell_proxy.activate_window(dialog["title"])
            shell_proxy.wait_for_layout_landed()
            assert is_above(shell_proxy, floated, tile) == enabled, enabled
            assert is_above(shell_proxy, own, tile), enabled

        # A float made while it is on is pinned, and tiling it takes the pin off
        shell_proxy.activate_window(floated["title"])
        input_sim.toggle_float()
        shell_proxy.wait_for_layout_landed()
        assert floated["title"] not in on_top_titles(shell_proxy)
        input_sim.toggle_float()
        shell_proxy.wait_for_layout_landed()
        assert floated["title"] in on_top_titles(shell_proxy)


@contextlib.contextmanager
def _float_rule(shell_proxy, wm_class):
    """A float rule for `wm_class` in the user's rules.json, without telling Forge."""
    path = os.path.join(shell_proxy.get_config_dir(), "rules.json")
    original = None
    with contextlib.suppress(FileNotFoundError), open(path, encoding="utf-8") as f:
        original = f.read()
    data = json.loads(original) if original else {"overrides": []}
    data["overrides"].append({"wmClass": wm_class, "mode": "float"})
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f)
    try:
        yield
    finally:
        if original is None:
            os.remove(path)
        else:
            with open(path, "w", encoding="utf-8") as f:
                f.write(original)


@pytest.mark.settings
def test_window_overrides_reload_trigger(shell_proxy, restore_settings, launch_window):
    """Preferences writes rules.json and then this key: the open windows follow the rules as
    they are in the file, when a rule is added and when it is removed."""
    first, ruled = launch_window(), launch_window(CLASS_B)
    area = shell_proxy.get_workspace_rect()
    two = columns(area, 2, GAP)
    assert_frames(landed(shell_proxy, first, ruled), two, "two tiles")
    try:
        with _float_rule(shell_proxy, CLASS_B):
            shell_proxy.request_render()
            assert_frames(landed(shell_proxy, first, ruled), two, "read before the key")
            restore_settings.set("window-overrides-reload-trigger", 1)
            assert near(landed(shell_proxy, first)[0], columns(area, 1, GAP)[0])
            shell_proxy.activate_window(ruled["title"])
            shell_proxy.wait_for_layout_landed()
            assert border_kinds(shell_proxy) == ["floated"]
    finally:
        restore_settings.set("window-overrides-reload-trigger", 2)
    assert_frames(landed(shell_proxy, first, ruled), two, "the rule removed")
