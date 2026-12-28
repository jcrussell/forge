"""
Pointer Resize Tests for Forge.

Each test drags a window's edge with a real Mutter grab (framework/pointer_grab.py).
"""

import os
import signal

import pytest
from framework.constants import IS_WAYLAND
from framework.pointer_grab import pointer_grab
from framework.wait import wait_for

pytestmark = pytest.mark.pointer

TOLERANCE = 3  # pixels a landed edge may be off by rounding


@pytest.fixture
def columns(restore_settings, launch_window):
    """A function that opens one tile per argument (its app arguments), side by side."""
    restore_settings.set("auto-split-enabled", False)
    return lambda *apps: [launch_window(app_args=list(args)) for args in apps]


def _rects(window_helper, windows):
    return [window_helper.rect_of(w) for w in windows]


@pytest.mark.parametrize("edge, dx, neighbour", [("right", 90, 2), ("left", -90, 0)])
def test_neighbour_follows_the_dragged_edge(
    shell_proxy, window_helper, columns, edge, dx, neighbour
):
    """The middle tile grows by the drag at its neighbour's cost, already while the
    button is down, and the tile on its other side stays as it is."""
    tiles = columns([], [], [])
    middle, other = 1, 2 - neighbour
    before = _rects(window_helper, tiles)

    def widths_moved():
        now = _rects(window_helper, tiles)
        grown = [now[i][2] - before[i][2] for i in range(3)]
        return (
            abs(grown[middle] - 90) <= TOLERANCE
            and abs(grown[neighbour] + 90) <= TOLERANCE
            and now[other] == before[other]
        )

    with pointer_grab(shell_proxy, tiles[middle], edge) as pointer:
        pointer.move_by(dx)
        wait_for(widths_moved, message="the neighbour did not follow the edge")
    shell_proxy.wait_for_layout_landed()

    assert widths_moved(), (before, _rects(window_helper, tiles))


def test_escape_puts_the_edge_back(shell_proxy, window_helper, columns):
    """Escape during an edge drag gives both tiles their widths back."""
    if IS_WAYLAND:
        pytest.skip("X11 only: Mutter leaves the window at its new size, with or without Forge")
    tiles = columns([], [])
    before = _rects(window_helper, tiles)

    with pointer_grab(shell_proxy, tiles[0], "right") as pointer:
        pointer.move_by(90)
        wait_for(
            lambda: window_helper.rect_of(tiles[1])[2] < before[1][2] - 80,
            message="the neighbour did not follow the edge",
        )
        pointer.cancel()
    shell_proxy.wait_for_layout_landed()

    for now, was in zip(_rects(window_helper, tiles), before):
        assert now == pytest.approx(was, abs=TOLERANCE)


def test_escape_puts_the_edge_back_after_a_tile_left(shell_proxy, window_helper, columns):
    """Escape during an edge drag gives the tiles equal widths back when a third one
    minimized while the edge was held."""
    if IS_WAYLAND:
        pytest.skip("X11 only: Mutter leaves the window at its new size, with or without Forge")
    tiles = columns([], [], [])
    before = _rects(window_helper, tiles)

    with pointer_grab(shell_proxy, tiles[0], "right") as pointer:
        pointer.move_by(200)
        wait_for(
            lambda: window_helper.rect_of(tiles[1])[2] < before[1][2] - 180,
            message="the neighbour did not follow the edge",
        )
        shell_proxy.on_window(tiles[2], "win.minimize()")
        shell_proxy.wait_for_layout_landed()
        pointer.cancel()
    shell_proxy.wait_for_layout_landed()

    left, right = _rects(window_helper, tiles[:2])
    assert abs(left[2] - right[2]) <= TOLERANCE, (before, left, right)
    assert left[2] > before[0][2] + 100, (before, left, right)


def test_edge_of_a_window_wider_than_its_slot_does_not_jump(shell_proxy, window_helper, columns):
    """One pixel of motion on the edge of a window held at its minimum size, wider than
    its slot, does not move the other tiles by more than that."""
    if shell_proxy.get_shell_major_version() >= 50:
        pytest.skip("Forge reads the minimum size there and gives the window a slot it fits")
    tiles = columns(["--min-size", "800x300"], [], [])
    shell_proxy.activate_window(tiles[0]["title"])  # over the tile it overlaps
    shell_proxy.wait_for_layout_landed()
    before = _rects(window_helper, tiles)

    with pointer_grab(shell_proxy, tiles[0], "right") as pointer:
        pointer.move_by(1, steps=1)
        shell_proxy.wait_for_layout_landed()
    shell_proxy.wait_for_layout_landed()

    for now, was in zip(_rects(window_helper, tiles)[1:], before[1:]):
        assert now == pytest.approx(was, abs=TOLERANCE)


def test_resize_of_a_tile_with_an_open_dialog(shell_proxy, window_helper, columns):
    """A tile whose modal dialog has the focus resizes like any other."""
    tiles = columns([], [])
    before = _rects(window_helper, tiles)
    os.kill(tiles[0]["pid"], signal.SIGUSR1)
    wait_for(
        lambda: shell_proxy.get_focused_window().get("title"),
        predicate=lambda title: title == f"{tiles[0]['title']} (dialog)",
        message="the dialog did not take the focus",
    )
    shell_proxy.wait_for_layout_landed()

    with pointer_grab(shell_proxy, tiles[0], "right") as pointer:
        pointer.move_by(90)
        shell_proxy.wait_for_layout_landed()
    shell_proxy.wait_for_layout_landed()

    left, right = _rects(window_helper, tiles)
    assert abs(left[2] - before[0][2] - 90) <= TOLERANCE, (before, left, right)
    assert abs(right[0] - before[1][0] - 90) <= TOLERANCE, (before, left, right)


def test_group_resize_starts_from_the_layout_at_the_first_motion(
    shell_proxy, window_helper, restore_settings, columns
):
    """A tile that comes back while a tab's edge is held gets its column, and the first
    pixel of motion leaves it that."""
    restore_settings.set_tabbed_tiling_mode_enabled(True)
    tab, middle, last = columns([], [], [])
    shell_proxy.activate_window(tab["title"])
    shell_proxy.invoke_forge_action({"name": "LayoutTabbedToggle"})
    shell_proxy.wait_for_layout_landed()
    before = _rects(window_helper, (middle, last))
    shell_proxy.on_window(last, "win.minimize()")
    shell_proxy.wait_for_layout_landed()
    shell_proxy.activate_window(tab["title"])
    wait_for(
        lambda: window_helper.rect_of(middle)[2] > before[0][2] + 100,
        message="the minimized tile kept its column",
    )

    with pointer_grab(shell_proxy, tab, "right") as pointer:
        shell_proxy.on_window(last, "win.unminimize()")
        shell_proxy.wait_for_layout_landed()
        pointer.move_by(1, steps=1)
        shell_proxy.wait_for_layout_landed()
    shell_proxy.wait_for_layout_landed()

    for now, was in zip(_rects(window_helper, (middle, last)), before):
        assert now == pytest.approx(was, abs=TOLERANCE)


def test_window_that_opens_during_a_resize_keeps_its_share(
    shell_proxy, window_helper, columns, launch_window
):
    """A window that opens beside a dragged tile gets a third, however long the drag goes on."""
    left, dragged = columns([], [])
    shell_proxy.activate_window(left["title"])
    shell_proxy.activate_window(dragged["title"])  # the new window opens beside it

    with pointer_grab(shell_proxy, dragged, "left") as pointer:
        pointer.move_by(-40)
        opened = launch_window()
        for _ in range(4):
            pointer.move_by(-60)
            pointer.move_by(60)
    shell_proxy.wait_for_layout_landed()

    third = window_helper.get_workspace_rect()["width"] / 3
    width = window_helper.rect_of(opened)[2]
    assert width > third * 0.8, f"the new window is {width} px wide, a third is {third:.0f}"
