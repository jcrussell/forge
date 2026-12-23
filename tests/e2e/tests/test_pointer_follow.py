"""The pointer follows the focus (move-pointer-focus-enabled): "Move the pointer when
focusing or swapping via kbd" (lib/extension/focus.js movePointerWith).

With animations on, as users have them and unlike the rest of the suite: a window that is
still sliding or fading is where a pointer warp goes wrong.
"""

import pytest
from framework.wait import WaitTimeoutError, wait_for

from .pointer_helpers import Desk, animations_on

pytestmark = pytest.mark.pointer


@pytest.fixture
def desk(shell_proxy):
    with animations_on(shell_proxy):
        yield Desk(shell_proxy)


@pytest.fixture
def tiles(three_windows, restore_settings, desk):
    """Three tiles side by side, the first one focused with the pointer in it."""
    restore_settings.set("auto-split-enabled", False)
    windows = list(three_windows)
    desk.activate(windows[0])
    desk.hover(windows[0], 0.3, 0.6)
    restore_settings.set("move-pointer-focus-enabled", True)
    return windows


def _pointer(desk):
    return tuple(desk.look()["pointer"])


def _inside(pointer, rect):
    x, y, width, height = rect
    return x <= pointer[0] < x + width and y <= pointer[1] < y + height


def _expect_pointer_in(desk, window, why):
    """`window` has the focus and the pointer comes to it, and stays."""
    desk.expect_focus(window, why)

    def seen():
        return _pointer(desk), desk.rect(window)

    try:
        wait_for(seen, predicate=lambda s: _inside(*s), timeout=3)
    except WaitTimeoutError:
        raise AssertionError(f"{why}: the pointer did not follow, {seen()}") from None
    desk.settle()
    assert _inside(*seen()), f"{why}: {seen()}"
    desk.stays(lambda: _pointer(desk), 0.2)


def test_pointer_goes_with_keyboard_focus_and_back(desk, tiles):
    """Keyboard focus takes the pointer into the window, and back to where it was in the
    window it left."""
    left, middle, right = tiles
    start = _pointer(desk)
    desk.command("Focus", direction="Right")
    _expect_pointer_in(desk, middle, "focus right")
    desk.command("Focus", direction="Right")
    _expect_pointer_in(desk, right, "focus right")
    desk.command("Focus", direction="Left")
    _expect_pointer_in(desk, middle, "focus left")
    desk.command("Focus", direction="Left")
    _expect_pointer_in(desk, left, "focus left")
    assert _pointer(desk) == pytest.approx(start, abs=1)


def test_pointer_goes_with_a_move(desk, tiles):
    """A window that is moved takes the pointer along."""
    left, middle, right = tiles
    places = desk.rects(*tiles)
    desk.command("Move", direction="Right")
    desk.settle()
    assert [r[0] for r in desk.rects(middle, left, right)] == [r[0] for r in places]
    _expect_pointer_in(desk, left, "move right")
    desk.command("Move", direction="Right")
    desk.settle()
    assert [r[0] for r in desk.rects(middle, right, left)] == [r[0] for r in places]
    _expect_pointer_in(desk, left, "move right")


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="forge-nx43",
)
def test_pointer_goes_with_a_swap(desk, tiles):
    """A window that is swapped takes the pointer along."""
    left, middle, right = tiles
    places = desk.rects(*tiles)
    desk.command("Swap", direction="Right")
    desk.settle()
    assert [r[0] for r in desk.rects(middle, left, right)] == [r[0] for r in places]
    _expect_pointer_in(desk, left, "swap right")


def test_pointer_goes_to_new_windows_and_after_closed_ones(desk, tiles, launch_window):
    """A new window that takes the focus gets the pointer; when it closes, or is
    minimized, the pointer goes on to the window that has the focus then."""
    opened = launch_window()
    _expect_pointer_in(desk, opened, "a new window")
    desk.close(opened)
    focused = {"title": desk.look()["focus"]}
    assert focused["title"] in {w["title"] for w in tiles}, "precondition: no window has the focus"
    _expect_pointer_in(desk, focused, "the focused window closed")

    desk.sp.on_window(focused, "win.minimize()")
    after = wait_for(
        lambda: desk.look()["focus"],
        predicate=lambda t: t and t != focused["title"],
        message="the minimized window kept the focus",
    )
    _expect_pointer_in(desk, {"title": after}, "the focused window was minimized")
    desk.activate(focused)
    _expect_pointer_in(desk, focused, "it was restored")


def test_pointer_over_a_group_stays_for_its_tabs(desk, tiles, restore_settings):
    """The pointer over a tabbed group, its title bar included, stays where it is while
    the focus goes from tab to tab; focus that enters the group from outside brings it."""
    left, middle, right = tiles
    desk.activate(right)
    desk.command("LayoutTabbedToggle")
    desk.activate(middle)
    desk.command("Move", direction="Right")
    desk.settle()
    assert [set(t) for t in desk.tabs()] == [{middle["title"], right["title"]}], "precondition"
    order = desk.tabs()[0]
    first, second = ({"title": t} for t in order)

    desk.activate(second)
    bar = desk.look()["bars"][0]["rect"]
    desk.move_pointer(bar[0] + 5, bar[1] + bar[3] // 2)
    at = _pointer(desk)
    for window, direction in ((first, "Left"), (second, "Right")):
        desk.command("Focus", direction=direction)
        desk.expect_focus(window, f"focus {direction} in the group")
        assert desk.stays(lambda: _pointer(desk)) == at

    desk.activate(left)
    _expect_pointer_in(desk, left, "focus left of the group")
    desk.command("Focus", direction="Right")
    desk.settle()
    _expect_pointer_in(desk, second, "focus into the group")


def test_with_focus_on_hover(desk, tiles, restore_settings):
    """Both settings on do not chase each other: the keyboard moves focus and pointer
    together, and the pointer then moves the focus."""
    left, middle, right = tiles
    restore_settings.set("focus-on-hover-enabled", True)
    desk.command("Focus", direction="Right")
    _expect_pointer_in(desk, middle, "keyboard focus")
    desk.command("Move", direction="Right")
    desk.settle()
    _expect_pointer_in(desk, middle, "move right")
    desk.hover(left, 0.5, 0.5)
    at = _pointer(desk)
    desk.expect_focus(left, "the pointer moved onto it")
    assert desk.stays(lambda: _pointer(desk)) == at
    desk.hover(right)
    desk.expect_focus(right, "the pointer moved onto it")
