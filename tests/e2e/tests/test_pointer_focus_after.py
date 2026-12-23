"""Where the focus goes when a window closes, is minimized, or asks for attention, and
that the border and the tabs go with it (Desk.expect_focus checks all of them).
"""

import signal

import pytest
from framework.constants import IS_WAYLAND
from framework.wait import wait_for

from .pointer_helpers import Desk

pytestmark = pytest.mark.focus


@pytest.fixture
def desk(shell_proxy):
    return Desk(shell_proxy)


@pytest.fixture
def column(desk, two_windows, restore_settings, launch_window):
    """A function that opens a tile and beside it `count` windows in one container."""
    restore_settings.set("auto-split-enabled", False)
    restore_settings.set_tabbed_tiling_mode_enabled(True)
    restore_settings.set_stacked_tiling_mode_enabled(True)

    def build(layout, count=3):
        beside, first = two_windows
        if layout == "Split":
            desk.command("Split", orientation="vertical")
        else:
            desk.command(f"Layout{layout}Toggle")
        desk.settle()
        members = [first] + launch_window.many(count - 1)
        desk.settle()
        assert len({desk.rect(w)[0] for w in members}) == 1, "precondition: one container"
        assert desk.rect(beside)[0] < desk.rect(first)[0], "precondition: a tile beside it"
        return beside, members

    return build


@pytest.mark.parametrize("layout", ["Split", "Tabbed"])
def test_closed_window_gives_the_focus_to_its_container(desk, column, layout):
    """The window of the same container focused most recently has the focus next, even if
    one elsewhere had it later; after the last one, the last window focused anywhere."""
    beside, (first, second, third) = column(layout)
    for window in (first, third, beside, second):
        desk.activate(window)
        desk.expect_focus(window)
    desk.close(second)
    desk.expect_focus(third, "it was the last one focused in the container")
    desk.close(third)
    desk.expect_focus(first, "it is the last one of the container")
    desk.close(first)
    desk.expect_focus(beside, "it is the last window")


def test_closed_window_in_another_container_keeps_the_focus(desk, column):
    """A window that closes without the focus moves it nowhere, in every container."""
    beside, (first, second, third) = column("Tabbed")
    desk.activate(beside)
    for window in (first, third):
        desk.close(window)
        desk.expect_focus(beside, "another window closed")
    desk.activate(second)
    desk.close(beside)
    desk.expect_focus(second, "another window closed")


def test_closed_dialog_and_float(desk, column, input_sim):
    """A closed dialog gives the focus back to its window, a closed float to the window
    focused last beside it."""
    beside, (first, second, third) = column("Tabbed")
    desk.activate(first)
    desk.activate(third)
    dialog = desk.open_dialog(third)
    desk.expect_focus(dialog, "it opened")
    desk.signal(third, signal.SIGUSR2)
    desk.wait_gone(dialog)
    desk.expect_focus(third, "its dialog closed")

    desk.activate(second)
    input_sim.toggle_float()
    desk.settle()
    desk.expect_focus(second, "it floats")
    desk.close(second)
    desk.expect_focus(third, "a float closed")


def test_minimized_windows_are_stepped_over(desk, restore_settings, launch_window):
    """Keyboard focus and a closed window pass a minimized one by; restored, it has the
    focus and its place again."""
    restore_settings.set("auto-split-enabled", False)
    first, second, third, fourth = (launch_window() for _ in range(4))
    places = desk.rects(first, second, third, fourth)
    desk.activate(second)
    desk.activate(first)
    desk.sp.on_window(second, "win.minimize()")
    desk.settle()
    desk.expect_focus(first, "another window was minimized")
    desk.command("Focus", direction="Right")
    desk.expect_focus(third, "the window between is minimized")
    desk.command("Focus", direction="Left")
    desk.expect_focus(first, "the window between is minimized")

    desk.activate(second)
    desk.expect_focus(second, "it was restored")
    for now, was in zip(desk.rects(first, second, third, fourth), places):
        assert now == pytest.approx(was, abs=2)

    desk.activate(fourth)
    desk.sp.on_window(second, "win.minimize()")
    desk.settle()
    desk.close(fourth)
    focus = desk.look()["focus"]
    assert focus in (first["title"], third["title"])
    desk.expect_focus({"title": focus}, "the focused window closed")


def test_minimized_tab(desk, column):
    """The tab of a minimized window is gone from the bar and the group shows another;
    restored, it is back in its place and shown."""
    beside, (first, second, third) = column("Stacked")
    titles = [w["title"] for w in (first, second, third)]
    desk.activate(first)
    desk.activate(second)
    desk.sp.on_window(second, "win.minimize()")
    desk.settle()
    assert desk.tabs() == [[titles[0], titles[2]]]
    focus = desk.look()["focus"]
    assert focus == first["title"], "the window focused before it has the focus"
    desk.expect_focus(first, "the shown tab was minimized")
    desk.activate(second)
    desk.expect_focus(second, "it was restored")
    assert desk.tabs() == [titles]


@pytest.fixture
def alt_tab_windows(shell_proxy):
    """Alt+Tab switches windows, most recently focused first. By default it switches apps,
    ordered by a time of last use that this fast typing does not tell apart."""
    keys = "imports.gi.Gio.Settings.new('org.gnome.desktop.wm.keybindings')"
    shell_proxy.eval(
        f"{keys}.set_strv('switch-applications', []);"
        f"{keys}.set_strv('switch-windows', ['<Alt>Tab'])"
    )
    shell_proxy.wait_for_forge_settled()
    yield
    shell_proxy.eval(f"{keys}.reset('switch-windows'); {keys}.reset('switch-applications')")


def test_alt_tab_to_a_hidden_tab(desk, column, alt_tab_windows):
    """Alt+Tab to a window that is a hidden tab shows it; again goes back."""
    beside, (first, second, third) = column("Tabbed")
    desk.activate(first)
    desk.activate(third)
    desk.activate(beside)
    desk.activate(third)
    desk.activate(first)
    for window in (third, first):
        desk.sp.simulate_key_combo("alt+Tab")
        wait_for(
            lambda: desk.look()["focus"],
            predicate=lambda t: t == window["title"],
            message="Alt+Tab did not switch to the last window",
        )
        desk.expect_focus(window, "Alt+Tab")
    desk.activate(beside)
    desk.sp.simulate_key_combo("alt+Tab")
    desk.expect_focus(first, "Alt+Tab from outside the group")


def test_hidden_tab_that_asks_for_attention(desk, column):
    """A hidden tab whose app asks for attention stays hidden and takes no focus, until
    the user goes to it."""
    if not IS_WAYLAND:
        pytest.skip("Wayland only: on X11 the window gets the focus it asks for")
    beside, (first, second, third) = column("Stacked")
    for window in (first, second, beside):
        desk.activate(window)
    desk.signal(first, signal.SIGWINCH)
    wait_for(lambda: _asks(desk, first), message="the window does not ask for attention")
    desk.expect_focus(beside, "another window asks for attention")
    desk.stays(lambda: desk.look()["stack"])
    tabs = desk.look()["bars"][0]["tabs"]
    assert [t["title"] for t in tabs if t["active"]] == []

    desk.sp.on_window(first, "Main.activateWindow(win)")
    desk.expect_focus(first, "the user went to it")
    assert not _asks(desk, first)


def _asks(desk, window):
    asking = desk.sp.eval(
        "JSON.stringify(global.display.list_all_windows()"
        ".filter((w) => w.demands_attention).map((w) => w.title))"
    )
    return window["title"] in asking


def test_borders_follow_layout_and_settings(desk, column, restore_settings):
    """The focus border is off and on with its setting, and the split border is there in
    a split and not in a group."""
    beside, (first, second) = column("Split", count=2)
    desk.activate(second)
    desk.expect_focus(second)
    assert "window-split-vertical" in desk.look()["splits"][0]["cls"]
    desk.activate(beside)
    desk.expect_focus(beside)
    assert "window-split-horizontal" in desk.look()["splits"][0]["cls"]
    desk.activate(second)
    desk.command("LayoutTabbedToggle")
    desk.settle()
    desk.expect_focus(second, "its container is tabbed")
    assert desk.look()["splits"] == []
    desk.command("LayoutTabbedToggle")
    desk.settle()
    desk.expect_focus(second, "its container is a split again")
    assert len(desk.look()["splits"]) == 1

    restore_settings.set("split-border-toggle", False)
    desk.settle()
    wait_for(lambda: desk.look()["splits"], predicate=lambda s: s == [])
    assert desk.focus_errors(second) == []
    restore_settings.set_focus_border_toggle(False)
    desk.settle()
    wait_for(lambda: desk.look()["borders"], predicate=lambda b: b == [])
    desk.activate(beside)
    assert desk.look()["borders"] == []
    restore_settings.set_focus_border_toggle(True)
    desk.settle()
    desk.expect_focus(beside, "the borders are on")
