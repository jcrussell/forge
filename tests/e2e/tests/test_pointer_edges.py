"""Edges and corners dragged with real Mutter resizes: nested splits, groups, floats and
windows with a minimum size. test_pointer_resize.py has the edge between two columns.
"""

import pytest
from framework.pointer_grab import pointer_grab
from framework.wait import wait_for

from .pointer_helpers import Desk

pytestmark = pytest.mark.pointer

SLOP = 3  # pixels an edge may be off by rounding
GAP = 4  # the default gap


@pytest.fixture
def desk(shell_proxy):
    return Desk(shell_proxy)


@pytest.fixture
def nested(desk, two_windows, restore_settings, launch_window):
    """A tile, and right of it a column of two: [left | upper over lower]."""
    restore_settings.set("auto-split-enabled", False)
    left, upper = two_windows
    desk.command("Split", orientation="vertical")
    lower = launch_window()
    desk.settle()
    a, b, c = desk.rects(left, upper, lower)
    assert a[0] < b[0] == c[0] and b[1] < c[1], "precondition: the column"
    return left, upper, lower


def _edges(rect):
    x, y, width, height = rect
    return {"left": x, "top": y, "right": x + width, "bottom": y + height}


def _moved(before, now):
    """How far each edge of a window moved: {} for a window that stayed."""
    was, is_ = _edges(before), _edges(now)
    return {side: is_[side] - was[side] for side in was if abs(is_[side] - was[side]) > SLOP}


def _drag_edge(desk, windows, window, grab, dx, dy, live=True):
    """Drag `grab` of `window` by (dx, dy). Return how far the edges of each of `windows`
    moved; what moved while the button was down is what is there after."""
    before = desk.rects(*windows)

    def moved():
        return [_moved(b, n) for b, n in zip(before, desk.rects(*windows))]

    with pointer_grab(desk.sp, window, grab) as pointer:
        pointer.move_by(dx, dy)
        wait_for(lambda: any(moved()), message="nothing moved during the drag")
        desk.settle()
        during = moved()
    desk.settle()
    after = moved()
    if live:
        assert [set(m) for m in during] == [set(m) for m in after], (during, after)
    return after


def _expect(moved, wanted):
    """`moved` has the edges of `wanted`, by as much."""
    assert [set(m) for m in moved] == [set(m) for m in wanted], (moved, wanted)
    for m, w in zip(moved, wanted):
        for side in w:
            assert abs(m[side] - w[side]) <= SLOP, (moved, wanted)


def test_edges_and_corners_between_tiles(desk, nested):
    """The row on the other side of a dragged top or bottom edge follows it. A dragged
    corner moves the split's edge one way and the row's edge the other."""
    left, upper, lower = nested
    for window, grab, dx, dy in (
        (upper, "bottom", 0, 120),
        (lower, "top", 0, -90),
        (upper, "bottom-left", -120, 90),
        (lower, "top-left", 100, -80),
    ):
        moved = _drag_edge(desk, nested, window, grab, dx, dy)
        across = {"left": dx} if dx else {}
        beside = {"right": dx} if dx else {}
        _expect(moved, [beside, {**across, "bottom": dy}, {**across, "top": dy}])
        desk.expect_focus(window, "its edge was dragged")


def test_edge_at_the_side_of_the_screen(desk, nested):
    """An edge with nothing beyond it cannot move: the window is back in its place when
    the button is let go."""
    left, upper, lower = nested
    before = desk.rects(*nested)
    for window, grab, dx, dy in (
        (lower, "right", -200, 0),
        (left, "left", 150, 0),
        (left, "bottom", 0, -150),
    ):
        with pointer_grab(desk.sp, window, grab) as pointer:
            pointer.move_by(dx, dy)
            wait_for(
                lambda: desk.rect(window) != before[nested.index(window)],
                message="the window did not follow the pointer",
            )
        desk.settle()
        for now, was in zip(desk.rects(*nested), before):
            assert now == pytest.approx(was, abs=SLOP), (window["title"], grab)


def test_edge_of_a_group_moves_the_group(desk, restore_settings, launch_window):
    """The edge of the window a group shows is the group's: its hidden windows and its
    title bar follow, and the tile beside it."""
    restore_settings.set("auto-split-enabled", False)
    restore_settings.set("stacked-tiling-mode-enabled", True)
    beside, hidden = launch_window.many(2)
    desk.command("LayoutStackedToggle")
    desk.settle()
    shown = launch_window()
    windows = beside, hidden, shown
    bar = desk.look()["bars"][0]["rect"]

    moved = _drag_edge(desk, windows, shown, "left", -140, 0)
    _expect(moved, [{"right": -140}, {"left": -140}, {"left": -140}])
    _expect([_moved(bar, desk.look()["bars"][0]["rect"])], [{"left": -140}])
    assert desk.tabs() == [[hidden["title"], shown["title"]]]
    desk.expect_focus(shown, "its edge was dragged")

    moved = _drag_edge(desk, windows, beside, "right", 60, 0)
    _expect(moved, [{"right": 60}, {"left": 60}, {"left": 60}])


def test_corner_of_a_float(desk, nested, input_sim):
    """A float takes any size at any corner and keeps it; the tiles stay as they are."""
    left, upper, lower = nested
    desk.activate(left)
    input_sim.toggle_float()
    desk.sp.on_window(left, "win.move_resize_frame(true, 400, 250, 800, 500)")
    desk.settle()
    assert desk.rect(left) == (400, 250, 800, 500)
    desk.expect_focus(left, "it floats")
    moved = _drag_edge(desk, nested, left, "bottom-right", 90, -70, live=False)
    _expect(moved, [{"right": 90, "bottom": -70}, {}, {}])
    moved = _drag_edge(desk, nested, left, "top-left", -60, 50, live=False)
    _expect(moved, [{"left": -60, "top": 50}, {}, {}])
    assert desk.stays(lambda: desk.rect(left)) == (340, 300, 950, 380)


def test_edge_after_the_tiles_were_dragged_apart(desk, nested, launch_window):
    """Sizes set with the pointer last: they are kept through focus, a float and back,
    and "equal sizes" evens them out."""
    left, upper, lower = nested
    even = desk.rects(*nested)
    _drag_edge(desk, nested, left, "right", 200, 0)
    dragged = desk.rects(*nested)
    for window in (lower, left):
        desk.activate(window)
    desk.sp.activate_workspace(1)
    desk.sp.activate_workspace(0)
    desk.settle()
    assert desk.rects(*nested) == dragged
    desk.activate(left)
    desk.command("WindowResetSizes")
    desk.settle()
    for now, was in zip(desk.rects(*nested), even):
        assert now == pytest.approx(was, abs=SLOP)


class TestMinimumSize:
    """From GNOME 50 Mutter tells a window's minimum size, and Forge keeps to it."""

    @pytest.fixture(autouse=True)
    def _needs_minimum_sizes(self, shell_proxy, restore_settings):
        if shell_proxy.get_shell_major_version() < 50:
            pytest.skip("Mutter has no minimum size to read before GNOME 50")
        restore_settings.set("auto-split-enabled", False)

    @staticmethod
    def _no_overlap(desk, *windows):
        rects = sorted(desk.rects(*windows))
        for a, b in zip(rects, rects[1:]):
            assert a[0] + a[2] <= b[0], f"tiles overlap: {rects}"
        work = desk.sp.get_workspace_rect()
        assert rects[0][0] <= work["x"] + 2 * GAP, rects
        assert rects[-1][0] + rects[-1][2] >= work["x"] + work["width"] - 2 * GAP, rects
        assert rects[-1][0] + rects[-1][2] <= work["x"] + work["width"], rects

    def test_tiles_share_what_a_wide_window_leaves(self, desk, launch_window):
        """A window wider than its share gets its minimum; the others share the rest, and
        no window is over another. When one closes they have their share again."""
        a = launch_window()
        wide = launch_window(app_args=["--min-size", "1000x300"])
        self._no_overlap(desk, a, wide)
        assert desk.rect(wide)[2] >= 1000
        c = launch_window()
        self._no_overlap(desk, a, wide, c)
        ra, rwide, rc = desk.rects(a, wide, c)
        assert rwide[2] >= 1000 and abs(ra[2] - rc[2]) <= 2, (ra, rwide, rc)
        desk.close(wide)
        ra, rc = desk.rects(a, c)
        assert abs(ra[2] - rc[2]) <= SLOP, (ra, rc)

    def test_edge_stops_at_the_neighbours_minimum(self, desk, launch_window):
        """An edge dragged into a window with a minimum size leaves it that size."""
        a = launch_window()
        wide = launch_window(app_args=["--min-size", "700x300"])
        before = desk.rect(wide)
        assert before[2] > 750, "precondition: it is as small as it gets"
        with pointer_grab(desk.sp, a, "right") as pointer:
            pointer.move_by(500, steps=10)
            desk.settle()
        desk.settle()
        self._no_overlap(desk, a, wide)
        now = desk.rect(wide)
        assert 700 <= now[2] < before[2] - 50, (before, now)
        small = now
        # Back the other way it grows again
        with pointer_grab(desk.sp, a, "right") as pointer:
            pointer.move_by(-200)
            desk.settle()
        desk.settle()
        assert desk.rect(wide)[2] == pytest.approx(small[2] + 200, abs=SLOP)
        self._no_overlap(desk, a, wide)

    def test_edge_stops_at_the_minimum_of_a_window_in_a_column(self, desk, launch_window):
        """The minimum of any window of a column is the column's: an edge dragged into it
        stops there, and the rows of the column keep the minimum heights."""
        a, upper = launch_window.many(2)
        desk.command("Split", orientation="vertical")
        lower = launch_window(app_args=["--min-size", "700x400"])
        desk.settle()
        with pointer_grab(desk.sp, a, "right") as pointer:
            pointer.move_by(500, steps=10)
            desk.settle()
        desk.settle()
        ra, ru, rl = desk.rects(a, upper, lower)
        assert rl[2] >= 700 and ru[2] == rl[2] and ra[0] + ra[2] <= rl[0], (ra, ru, rl)
        with pointer_grab(desk.sp, upper, "bottom") as pointer:
            pointer.move_by(0, 300, steps=10)
            desk.settle()
        desk.settle()
        ra, ru, rl = desk.rects(a, upper, lower)
        assert rl[3] >= 400 and ru[1] + ru[3] <= rl[1], (ru, rl)
        assert rl[3] < 450, "precondition: the edge was not dragged to the minimum"
        work = desk.sp.get_workspace_rect()
        assert rl[1] + rl[3] <= work["y"] + work["height"], (rl, work)
