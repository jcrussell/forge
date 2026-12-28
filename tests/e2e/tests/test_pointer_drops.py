"""Where a dragged window lands, and what the drop preview shows, with real Mutter drags.

"Drag a window over another and a preview shows where it will land (left, right, top,
bottom or center); drop to tile it there" (docs/user/layouts.md). test_drag_drop_tiling.py
has the first cases; here are the others: all zones on a tile and on groups, the preview's
place, the settings, and drops that must do nothing.
"""

from contextlib import contextmanager

import pytest
from framework.pointer_grab import pointer_grab
from framework.wait import wait_for

from .pointer_helpers import Desk

pytestmark = [pytest.mark.pointer, pytest.mark.drag]

ZONES = {
    "left": (0.12, 0.5),
    "right": (0.88, 0.5),
    "top": (0.5, 0.12),
    "bottom": (0.5, 0.88),
    "center": (0.5, 0.5),
}
GAP = 4
MODIFIERS = {"Super": "super", "Alt": "alt", "Ctrl": "ctrl", "Shift": "shift"}


@pytest.fixture
def desk(shell_proxy):
    return Desk(shell_proxy)


@pytest.fixture
def tiles(three_windows, restore_settings):
    """Three tiles side by side, left to right."""
    restore_settings.set("auto-split-enabled", False)
    return list(three_windows)


@pytest.fixture
def beside_group(desk, restore_settings, launch_window):
    """A function that opens two tiles and, right of them, a group of two."""
    restore_settings.set("auto-split-enabled", False)
    restore_settings.set_tabbed_tiling_mode_enabled(True)
    restore_settings.set_stacked_tiling_mode_enabled(True)

    def build(layout):
        dragged, other, hidden = (launch_window() for _ in range(3))
        desk.command(f"Layout{layout}Toggle")
        desk.settle()
        shown = launch_window()
        assert desk.tabs() == [[hidden["title"], shown["title"]]], "precondition: the group"
        return dragged, other, hidden, shown

    return build


@contextmanager
def _over(desk, dragged, target, zone):
    """Drag `dragged` over `zone` of `target`; leaving the block drops it."""
    point = desk.point(target, *ZONES[zone])
    with pointer_grab(desk.sp, dragged, "move") as pointer:
        pointer.move_to(*point)
        yield pointer
    desk.settle()


def _previews(desk):
    return desk.look()["previews"]


def _expect_preview(desk, rect):
    """Wait for one preview, at `rect`."""
    seen = wait_for(
        lambda: _previews(desk),
        predicate=lambda p: len(p) == 1 and p[0]["rect"] == pytest.approx(list(rect), abs=2),
        message=f"no preview at {rect}",
    )
    return seen[0]["cls"]


def _expect_no_preview(desk):
    wait_for(lambda: _previews(desk), predicate=lambda p: p == [], message="a preview is shown")


def _half(rect, zone):
    x, y, width, height = rect
    return {
        "left": (x, y, width / 2, height),
        "right": (x + width / 2, y, width / 2, height),
        "top": (x, y, width, height / 2),
        "bottom": (x, y + height / 2, width, height / 2),
        "center": rect,
    }[zone]


def _drop(desk, dragged, target, zone):
    """Drop `dragged` on `zone` of `target` once the preview shows."""
    with _over(desk, dragged, target, zone):
        wait_for(lambda: _previews(desk), message=f"no preview over {zone}")
    assert _previews(desk) == [], "the preview outlived the drag"


def _columns(rects):
    """Whether the rects are full-height columns of one width, left to right."""
    return (
        all(abs(a[2] - b[2]) <= 2 for a in rects for b in rects)
        and all(a[0] + a[2] < b[0] for a, b in zip(rects, rects[1:]))
        and len({(r[1], r[3]) for r in rects}) == 1
    )


# --- the preview ---


def test_preview_shows_where_the_window_will_land(desk, tiles):
    """The preview is the half of the tile the pointer is near the edge of, or all of it
    from the center. It goes when the pointer leaves for a gap or the dragged window's own
    place, and with Escape."""
    dragged, target, _other = tiles
    rects = desk.rects(*tiles)
    with pointer_grab(desk.sp, dragged, "move") as pointer:
        classes = {}
        for zone in ZONES:
            pointer.move_to(*desk.point(target, *ZONES[zone]), steps=3)
            classes[zone] = tuple(_expect_preview(desk, _half(rects[1], zone)))
        assert len({classes[z] for z in ZONES if z != "center"}) == 1
        assert classes["center"] != classes["left"], "center looks like a side"

        x, y, width, height = rects[1]
        pointer.move_to(x + width + GAP, y + height // 2)
        _expect_no_preview(desk)
        pointer.move_to(*desk.point(target))
        _expect_preview(desk, rects[1])
        pointer.cancel()
        _expect_no_preview(desk)
    desk.settle()
    assert desk.rects(*tiles) == rects


# --- drops on a tile ---


@pytest.mark.parametrize("center", ["swap", "stacked", "tabbed"])
def test_center_drop_does_what_the_setting_says(desk, tiles, restore_settings, center):
    """dnd-center-layout: a drop on the center swaps the two windows, or puts both in a
    stacked or tabbed container in the target's place."""
    restore_settings.set("dnd-center-layout", center)
    first, second, third = tiles
    before = desk.rects(*tiles)
    _drop(desk, first, third, "center")
    desk.expect_focus(first, "it was dropped")
    if center == "swap":
        for now, was in zip(desk.rects(third, second, first), before):
            assert now == pytest.approx(was, abs=2)
        assert desk.tabs() == []
        return
    bars = desk.look()["bars"]
    assert [[t["title"] for t in b["tabs"]] for b in bars] == [[third["title"], first["title"]]]
    vertical = bars[0]["tabs"][0]["rect"][0] == bars[0]["tabs"][1]["rect"][0]
    assert vertical == (center == "stacked")
    assert desk.rect(first) == desk.rect(third)
    assert abs(desk.rect(second)[2] - desk.rect(first)[2]) <= 2, "the two columns differ"


@pytest.mark.parametrize("layout", ["Tabbed", "Stacked"])
@pytest.mark.parametrize("zone", ["top", "bottom"])
def test_drop_above_or_below_a_group(desk, beside_group, layout, zone):
    """A drop on the top or bottom edge of a group lands there, over the group's whole
    width, and the group keeps its windows."""
    dragged, other, hidden, shown = beside_group(layout)
    _drop(desk, dragged, shown, zone)
    assert desk.tabs() == [[hidden["title"], shown["title"]]]
    x, y, width, _height = desk.rect(shown)
    dropped = desk.rect(dragged)
    assert (dropped[0], dropped[2]) == (x, width), "not one column"
    assert (dropped[1] < y) == (zone == "top")
    assert abs(desk.rect(other)[2] - width) <= 2, "the columns differ"


def test_drops_that_do_nothing(desk, tiles):
    """A tile let go over its own place, a gap or the top bar goes back where it was, and
    so does one put back on itself after it was over another."""
    first, second, _third = tiles
    before = desk.rects(*tiles)
    x, y, width, height = before[0]

    for route in (
        [(x + width // 2 + 40, y + height // 2 + 40)],
        [(x + width + GAP, y + height // 2)],
        [(x + width // 2, 5)],
        [desk.point(second), (x + width // 2 + 30, y + height // 2)],
    ):
        with pointer_grab(desk.sp, first, "move") as pointer:
            for point in route:
                pointer.move_to(*point)
            _expect_no_preview(desk)
            assert desk.rect(first) != before[0], "precondition: the window did not move"
        desk.settle()
        assert desk.rects(*tiles) == before, route
        assert _previews(desk) == []
        desk.expect_focus(first, "it was dragged")


def test_lone_tile_goes_back(desk, restore_settings, launch_window):
    """The only window of the workspace goes back to its place wherever it is let go."""
    window = launch_window()
    before = desk.rect(window)
    with pointer_grab(desk.sp, window, "move") as pointer:
        pointer.move_by(300, 200)
        _expect_no_preview(desk)
        wait_for(lambda: desk.rect(window) != before, message="the window did not move")
    desk.settle()
    assert desk.rect(window) == before


def test_drop_looks_through_a_float(desk, tiles, input_sim):
    """A float is no place to tile: over one, the drop is on the tile that lies under it,
    and the float stays as it is."""
    first, second, third = tiles
    desk.activate(third)
    input_sim.toggle_float()
    desk.sp.on_window(third, "win.move_resize_frame(true, 1000, 300, 600, 500)")
    desk.settle()
    desk.activate(first)
    desk.sp.on_window(third, "win.raise()")
    desk.sp.wait_for_forge_settled()
    under, over = desk.rects(second, third)
    assert over == (1000, 300, 600, 500)
    # The center of the tile, at the edge of the float
    x, y = under[0] + under[2] // 2, over[1] + 20
    assert desk.look()["stack"][-1] == third["title"], "precondition: the float is on top"

    with pointer_grab(desk.sp, first, "move") as pointer:
        pointer.move_to(x, y)
        _expect_preview(desk, _half(under, "top"))
        pointer.move_to(x, over[1] + over[3] // 2)
        _expect_preview(desk, under)
    desk.settle()
    assert desk.tabs() == [[second["title"], first["title"]]]
    assert desk.rect(third) == over


# --- groups ---


def test_preview_on_a_group(desk, beside_group):
    """Over a group the preview is a side of the window it shows, or all of it from the
    center."""
    dragged, _other, _hidden, shown = beside_group("Stacked")
    rect = desk.rect(shown)
    with pointer_grab(desk.sp, dragged, "move") as pointer:
        for zone in ZONES:
            pointer.move_to(*desk.point(shown, *ZONES[zone]), steps=3)
            _expect_preview(desk, _half(rect, zone))
        pointer.cancel()


def test_member_dragged_out_and_put_back(desk, beside_group):
    """The window a group shows can be dragged out: it leaves its tab, the group shows
    what is left. Let go over the group it came from, it stays a member."""
    first, other, hidden, shown = beside_group("Tabbed")
    before = desk.rects(first, other, hidden, shown)
    with pointer_grab(desk.sp, shown, "move") as pointer:
        pointer.move_to(*desk.point(other))
        wait_for(lambda: _previews(desk), message="no preview")
        pointer.cancel()
    desk.settle()
    assert desk.rects(first, other, hidden, shown) == before
    assert desk.tabs() == [[hidden["title"], shown["title"]]]

    _drop(desk, shown, first, "left")
    assert shown["title"] not in sum(desk.tabs(), [])
    a, b = desk.rects(shown, first)
    assert a[0] < b[0] and a[1] == b[1] and a[3] == b[3], (a, b)
    desk.expect_focus(shown, "it was dropped")


# --- the modifier key ---


def _wiggle(desk, pointer):
    """Move the pointer there and back; return the previews there are then."""
    pointer.move_by(12, 0, steps=2)
    pointer.move_by(-12, 0, steps=2)
    return _previews(desk)


def test_modifier_key_says_when_a_drag_tiles(desk, tiles, restore_settings):
    """mod-mask-mouse-tile: the preview shows only while that key is held, whichever it
    is; without it the window goes back. With "None" every drag tiles."""
    first, second, third = tiles
    before = desk.rects(*tiles)
    x, y = desk.point(second)
    x += 20  # Exactly on a tile of its width it gets no preview (forge-dav1)

    with pointer_grab(desk.sp, first, "move") as pointer:
        for name, key in MODIFIERS.items():
            restore_settings.set_keybinding_string("mod-mask-mouse-tile", name)
            pointer.move_to(x, y, steps=2)
            _expect_no_preview(desk)
            wrong = next(k for k in MODIFIERS.values() if k != key)
            for held in (key, wrong):
                desk.sp.simulate_key(held, True)
                try:
                    if held == key:
                        # The preview follows the motion, so keep moving as a hand does
                        wait_for(
                            lambda: _wiggle(desk, pointer),
                            message=f"no preview with {held} held for {name}",
                        )
                        _expect_preview(desk, before[1])
                    else:
                        _wiggle(desk, pointer)
                        _expect_no_preview(desk)
                finally:
                    # A key left down would reach the tests that follow
                    desk.sp.simulate_key(held, False)
    desk.settle()
    assert desk.rects(*tiles) == before, "it dropped without the key"
    assert desk.tabs() == []

    restore_settings.set_keybinding_string("mod-mask-mouse-tile", "Ctrl")
    desk.sp.wait_for_forge_settled()
    try:
        with pointer_grab(desk.sp, first, "move") as pointer:
            desk.sp.simulate_key("ctrl", True)
            pointer.move_to(*desk.point(third))
            wait_for(lambda: _previews(desk), message="no preview with the key held")
    finally:
        desk.sp.simulate_key("ctrl", False)
    desk.settle()
    assert desk.tabs() == [[third["title"], first["title"]]]


# --- windows that close during a drag ---


def test_target_closes_during_the_drag(desk, tiles):
    """The window under a dragged tile closes: no preview is left of it, and the drop
    goes where the pointer is then."""
    first, second, third = tiles
    with pointer_grab(desk.sp, first, "move") as pointer:
        pointer.move_to(*desk.point(second))
        wait_for(lambda: _previews(desk), message="no preview")
        desk.sp.on_window(second, "win.delete(global.get_current_time())")
        wait_for(lambda: second["title"] not in desk.look()["windows"], message="it did not close")
        pointer.move_to(*desk.point(third, *ZONES["right"]))
        wait_for(lambda: _previews(desk), message="no preview")
    desk.settle()
    a, b = desk.rects(third, first)
    assert _columns([a, b]), (a, b)
    assert _previews(desk) == []
    desk.expect_focus(first, "it was dropped")


@pytest.mark.parametrize("closes", ["dragged", "other"])
def test_a_window_closes_during_the_drag(desk, tiles, closes):
    """The dragged window closes while it is over another, or one that is not part of the
    drag does: what is left fills the workspace and no preview stays."""
    first, second, third = tiles
    gone = first if closes == "dragged" else third
    left = [w for w in tiles if w is not gone]
    with pointer_grab(desk.sp, first, "move") as pointer:
        pointer.move_to(*desk.point(second))
        wait_for(lambda: _previews(desk), message="no preview")
        desk.sp.on_window(gone, "win.delete(global.get_current_time())")
        wait_for(lambda: gone["title"] not in desk.look()["windows"], message="it did not close")
        if closes == "other":
            pointer.cancel()
    desk.settle()
    assert _columns(desk.rects(*left)), desk.rects(*left)
    assert sum(r[2] for r in desk.rects(*left)) > 0.9 * desk.sp.get_workspace_rect()["width"]
    assert _previews(desk) == []


def test_drag_of_a_float_shows_no_preview(desk, tiles, input_sim):
    """A float dragged over tiles shows no preview and stays where it is let go, focused
    and over them."""
    first, second, third = tiles
    desk.activate(first)
    input_sim.toggle_float()
    desk.settle()
    before = desk.rects(second, third)
    x, y, width, height = desk.rect(first)
    cx, cy = desk.point(first)
    tx, ty = desk.point(third)
    with pointer_grab(desk.sp, first, "move") as pointer:
        pointer.move_to(tx, ty)
        assert desk.stays(lambda: _previews(desk)) == []
    desk.settle()
    assert desk.rect(first)[2:] == (width, height)
    assert desk.rect(first)[0] == pytest.approx(x + tx - cx, abs=2)
    assert desk.rects(second, third) == before
    desk.expect_focus(first, "it was dragged")


@pytest.mark.multimonitor
def test_drag_to_an_empty_monitor(desk, tiles):
    """A tile let go on a monitor without windows fills it; dragged back onto a tile it
    joins that monitor's layout again."""
    if desk.sp.get_monitor_count() < 2:
        pytest.skip("needs two monitors")
    first, second, third = tiles
    x, y, width, height = desk.sp.eval(
        "(() => { const r = global.workspace_manager.get_active_workspace()"
        ".get_work_area_for_monitor(1); return JSON.stringify([r.x, r.y, r.width, r.height]); })()"
    )
    with pointer_grab(desk.sp, first, "move") as pointer:
        pointer.move_to(x + width // 2, y + height // 2)
        _expect_no_preview(desk)
    desk.settle()
    gap = 2 * GAP
    assert tuple(desk.rect(first)) == (x + gap, y + gap, width - 2 * gap, height - 2 * gap)
    assert _columns(desk.rects(second, third))
    desk.expect_focus(first, "it was dragged")

    _drop(desk, first, second, "left")
    assert _columns(desk.rects(first, second, third)), desk.rects(first, second, third)
