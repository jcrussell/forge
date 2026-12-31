"""Focus follows the pointer (focus-on-hover-enabled): only a pointer that moves onto
another window takes the focus there (lib/extension/focus.js _focusWindowUnderPointer).

The pointer is Clutter's virtual one; no Forge function is called to focus anything.
"""

import signal

import pytest
from framework.pointer_grab import pointer_grab
from framework.wait import wait_for

from .pointer_helpers import Desk, overview

pytestmark = pytest.mark.pointer

GAP = 4  # window-gap-size: a tile's frame is this far inside its slot


@pytest.fixture
def desk(shell_proxy):
    return Desk(shell_proxy)


@pytest.fixture
def tiles(three_windows, restore_settings, desk):
    """Three tiles side by side, the pointer on the first and focus follows it."""
    restore_settings.set("auto-split-enabled", False)
    windows = list(three_windows)
    restore_settings.set("focus-on-hover-enabled", True)
    desk.hover(windows[1])
    desk.hover(windows[0])
    desk.expect_focus(windows[0], "the pointer moved onto it")
    return windows


def _focus(desk):
    return lambda: desk.look()["focus"]


def test_focus_follows_the_pointer_only_while_on(desk, tiles, restore_settings):
    """The window the pointer moves onto takes the focus. Turned off, it does not; turned
    on again, it does."""
    left, middle, right = tiles
    for window in (middle, right, middle, left):
        desk.hover(window)
        desk.expect_focus(window, "the pointer moved onto it")

    restore_settings.set("focus-on-hover-enabled", False)
    for window in (middle, right):
        desk.hover(window)
        assert desk.stays(_focus(desk)) == left["title"]

    restore_settings.set("focus-on-hover-enabled", True)
    desk.hover(left)
    desk.hover(middle)
    desk.expect_focus(middle, "the pointer moved onto it")


def test_gaps_and_panel_leave_the_focus_alone(desk, tiles):
    """The pointer over a gap between tiles or over the top bar takes the focus nowhere."""
    left, middle, _right = tiles
    x, y, width, height = desk.rect(left)
    in_gap = x + width + GAP
    assert in_gap < desk.rect(middle)[0], "precondition: no gap between the tiles"

    desk.move_pointer(in_gap, y + height // 2)
    assert desk.stays(_focus(desk)) == left["title"]
    desk.move_pointer(desk.point(middle)[0], 4)
    assert desk.stays(_focus(desk)) == left["title"]
    assert desk.focus_errors(left) == []

    desk.hover(middle)
    desk.expect_focus(middle, "the pointer moved onto it")


def _under(desk, x, y):
    """The title of the topmost window under (x, y)."""
    seen = desk.look()
    for title in reversed(seen["stack"]):
        window = seen["windows"][title]
        wx, wy, width, height = window["rect"]
        if window["onscreen"] and wx <= x < wx + width and wy <= y < wy + height:
            return title
    return None


def test_float_and_the_tiles_around_it(desk, tiles, input_sim):
    """A float takes the focus like a tile, and the tile the pointer goes on to comes over
    it. A minimized window, which keeps its place in Mutter, takes none."""
    left, middle, right = tiles
    desk.activate(right)
    input_sim.toggle_float()
    desk.sp.on_window(right, "win.move_resize_frame(true, 300, 300, 700, 400)")
    desk.settle()
    assert desk.rect(right) == (300, 300, 700, 400)

    x, y, _width, height = desk.rect(left)
    desk.move_pointer(x + 60, y + 60)
    desk.expect_focus(left, "the pointer moved onto it")
    # What sticks out of the float on the other tile is still on top
    float_end = (990, 500)
    assert _under(desk, *float_end) == right["title"], "precondition: the float is hidden there"
    desk.move_pointer(*float_end)
    desk.expect_focus(right, "the pointer moved onto the float")
    desk.move_pointer(x + 60, y + height - 60)
    desk.expect_focus(left, "the pointer moved off the float")

    desk.sp.on_window(right, "win.minimize()")
    desk.settle()
    desk.move_pointer(*float_end)
    desk.expect_focus(middle, "the pointer moved where a minimized window was")


def test_dialog_keeps_the_focus(desk, tiles):
    """A dialog that has the focus keeps it wherever the pointer goes; once it is closed
    the pointer moves the focus again."""
    left, middle, right = tiles
    dialog = desk.open_dialog(left)
    desk.expect_focus(dialog, "the dialog just opened")
    for window in (middle, right):
        desk.hover(window, fy=0.9)
        assert desk.stays(_focus(desk)) == dialog["title"]

    desk.hover(left)
    desk.signal(left, signal.SIGUSR2)
    desk.wait_gone(dialog)
    desk.expect_focus(left, "its dialog closed")
    desk.hover(middle)
    desk.expect_focus(middle, "the pointer moved onto it")


def test_overview_and_shell_menus_keep_the_focus(desk, tiles):
    """While the overview or a menu of the shell is open the pointer moves over windows
    without focusing them; the menu stays open."""
    left, middle, right = tiles
    menu = "Main.panel.statusArea.quickSettings.menu"
    desk.sp.eval(f"{menu}.open()")
    wait_for(lambda: desk.sp.eval(f"{menu}.isOpen") in (True, "true"), message="no menu opened")
    for window in (middle, left, middle):
        desk.hover(window, fy=0.9)
    assert desk.stays(_focus(desk)) != middle["title"]
    assert desk.sp.eval(f"{menu}.isOpen") in (True, "true"), "the menu closed"
    desk.sp.eval(f"{menu}.close()")
    desk.hover(left)
    desk.hover(middle)
    desk.expect_focus(middle, "the menu is closed")

    with overview(desk.sp):
        desk.hover(right)
        desk.hover(left)
        assert desk.stays(_focus(desk)) != left["title"]
        desk.hover(middle)
    assert desk.stays(_focus(desk)) == middle["title"]


def test_menu_of_an_app_stays_open(desk, tiles):
    """The part of an app's menu that lies over the next tile is the menu's: the pointer
    there focuses nothing, which would close the menu. On the tile itself it does."""
    left, middle, _right = tiles
    x, y, width, height = desk.rect(left)
    edge = (x + width - 30, y + height // 2)
    popups = (
        "JSON.stringify(global.get_window_actors().filter((a) => a.mapped).map((a) => a.meta_window)"
        ".filter((w) => w.is_override_redirect() || w.get_window_type() !== 0)"
        ".map((w) => { const r = w.get_frame_rect(); return [r.x, r.y, r.width, r.height]; }))"
    )
    desk.move_pointer(*edge)
    # Held until the pointer is in the menu: GTK closes one that opens at the pointer when the
    # button goes up outside it
    desk.sp.simulate_mouse_button(3, True)
    try:
        # Listed before it has a size on GNOME 45 to 47
        menu = wait_for(
            lambda: desk.sp.eval(popups),
            predicate=lambda p: p and p[-1][2] > 0,
            message="the app opened no menu",
        )[-1]
        inside = (desk.rect(middle)[0] + 40, menu[1] + menu[3] // 2)
        assert inside[0] < menu[0] + menu[2] - 10, f"precondition: {menu} is not over {middle}"
        desk.move_pointer(*inside)
    finally:
        desk.sp.simulate_mouse_button(3, False)
    assert desk.stays(_focus(desk)) == left["title"]
    assert desk.sp.eval(popups), "the menu closed"
    desk.sp.simulate_key_combo("Escape")
    wait_for(
        lambda: desk.sp.eval(popups), predicate=lambda p: not p, message="Escape left the menu open"
    )


def test_held_button_keeps_the_focus(desk, tiles):
    """A button pressed on one tile and held over the next, as when selecting text, leaves
    the focus, and so does its release. The next tile the pointer enters takes it."""
    left, middle, right = tiles
    desk.sp.simulate_mouse_button(1, True)
    try:
        desk.hover(middle)
        assert desk.stays(_focus(desk)) == left["title"]
    finally:
        desk.sp.simulate_mouse_button(1, False)
    assert desk.stays(_focus(desk)) == left["title"]
    desk.hover(right)
    desk.expect_focus(right, "the pointer moved onto it with no button down")


def test_workspace_switch_under_a_still_pointer(desk, tiles, restore_settings, launch_window):
    """After a workspace switch the window that had the focus there has it again, not the
    one under the pointer. Then the pointer moves on and focuses as before."""
    left, middle, right = tiles
    desk.command("Focus", direction="Right")
    desk.expect_focus(middle, "keyboard focus")
    desk.sp.activate_workspace(1)
    assert desk.stays(_focus(desk)) is None, "precondition: workspace 1 is empty"
    desk.sp.activate_workspace(0)
    desk.expect_focus(middle, "it had the focus on this workspace")
    assert desk.stays(_focus(desk)) == middle["title"]
    desk.hover(right)
    desk.expect_focus(right, "the pointer moved onto it")


def test_group_shows_what_it_showed(desk, tiles, restore_settings):
    """The pointer on a tabbed group focuses the tab it shows, never a hidden one."""
    left, middle, right = tiles
    restore_settings.set_tabbed_tiling_mode_enabled(True)
    desk.activate(right)
    desk.command("LayoutTabbedToggle")
    desk.activate(middle)
    desk.command("Move", direction="Right")
    desk.settle()
    assert [sorted(t) for t in desk.tabs()] == [sorted([middle["title"], right["title"]])]
    for shown in (middle, right):
        desk.activate(shown)
        desk.hover(right)
        assert desk.stays(_focus(desk), 0.1) == shown["title"]
        desk.hover(left)
        desk.expect_focus(left, "the pointer moved onto it")
        desk.hover(right)
        desk.expect_focus(shown, "the group shows it")


def test_hover_during_a_drag_keeps_the_dragged_window(desk, tiles):
    """A window that is dragged over others keeps the focus."""
    left, middle, right = tiles
    with pointer_grab(desk.sp, left, "move") as pointer:
        pointer.move_to(*desk.point(middle, 0.5, 0.9))
        pointer.move_to(*desk.point(right, 0.5, 0.9))
        assert desk.stays(_focus(desk)) == left["title"]
        pointer.cancel()
    desk.settle()
    assert desk.look()["focus"] == left["title"]
