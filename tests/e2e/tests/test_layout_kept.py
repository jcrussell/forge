"""What a command leaves as the user had it: the sizes of the other windows, and the focus in a container.
Layouts are written as in layout_notation.py."""

import pytest
from framework.wait import wait_for

from .layout_notation import Screen


@pytest.fixture
def screen(shell_proxy, restore_settings, launch_window):
    return Screen(shell_proxy, restore_settings, launch_window)


def _expect_focus(screen, letter):
    title = screen.titles[letter]
    wait_for(
        lambda: screen.sp.eval("global.display.get_focus_window()?.title ?? ''"),
        predicate=lambda focused: focused == title,
        message=f"{letter} does not have the focus",
    )


def test_a_move_keeps_the_sizes_of_the_other_windows(screen):
    """A window that moves out of a split takes an equal share where it lands; the windows there
    keep their proportions."""
    screen.build("H[A B V[C D]]")
    screen.command("A", "WindowResizeRight", amount=200)
    a, b = (screen.frames()[w][2] + 8 for w in "AB")
    assert a - b > 300, "precondition: A and B differ"
    c = 1912 - a - b
    screen.move("D", "Left")
    screen.check(f"H[A:{a * 3 / 4} B:{b * 3 / 4} D:{1912 / 4} C:{c * 3 / 4}]", tolerance=2)


def test_focus_enters_a_split_where_it_was_last(screen):
    screen.build("H[A V[B C]]")
    for last in "CB":
        screen.focus(last)
        screen.command("A", "Focus", direction="Right")
        _expect_focus(screen, last)


def test_a_resize_leaves_the_neighbour_100_px(screen):
    """Or its own minimum, which GNOME 50 and later tell. Before, the window itself may be
    wider than what is left, so this looks at the edge."""
    screen.build("H[A B C]")
    for _ in range(6):
        screen.command("B", "WindowExpand", amount=150)
    frames = screen.frames()
    x, _y, width, _height = frames["B"]
    left = 1912 - (x + width + 8)
    if left > 101:
        assert screen.sp.get_shell_major_version() >= 50, frames
        assert left == frames["C"][2], f"C has more than its minimum: {frames}"
    assert left >= 99, frames
