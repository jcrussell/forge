"""Two monitors, as docs/user/monitors.md describes them: each tiles on its own, and
focus, moves, GNOME's own shortcut and drags cross between them."""

import pytest
from framework.pointer_grab import pointer_grab
from framework.wait import WaitTimeoutError, wait_for

from tests.monitors_desk import Desk, Displays, off_slot_on_gnome_45

pytestmark = pytest.mark.multimonitor


@pytest.fixture
def displays(shell_proxy):
    if shell_proxy.get_monitor_count() < 2:
        pytest.skip("requires 2 virtual monitors (FORGE_E2E_VIRTUAL_MONITORS=2)")
    displays = Displays(shell_proxy)
    yield displays
    displays.side_by_side()


@pytest.fixture
def desk(displays, shell_proxy, clean_workspace):
    desk = Desk(shell_proxy)
    desk.point_at(0)
    return desk


def test_each_monitor_keeps_its_own_layout(desk):
    """New windows open on the pointer's monitor (new-window-placement's default) and a
    split, a resize, a group or a close on one monitor leaves the other as it is."""
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C", "D")
    desk.expect("A | B", "C | D")

    desk.act("LayoutToggle", on="D")
    desk.expect("A | B", "C / D")

    before = desk.frames()
    desk.act("WindowResizeRight", on="A", amount=200)
    after = desk.frames()
    assert after["A"][2] > before["A"][2] + 100, "A did not grow"
    assert [after[n] for n in "CD"] == [before[n] for n in "CD"]

    desk.act("LayoutTabbedToggle", on="B")
    desk.open_on(0, "E")
    desk.expect("A | {B E}", "C / D")
    desk.close("C")
    desk.expect("A | {B E}", "D")


def test_focus_crosses_and_stops_at_the_outer_edges(request, desk):
    """Directional focus goes to the window nearest the shared edge, to the shown tab of a
    group, and stays put where there is no monitor that way."""
    off_slot_on_gnome_45(request, desk)
    desk.open_on(0, "A", "B")
    desk.act("Focus", direction="Right")
    desk.expect_focus("B")  # nothing there yet to focus
    desk.point_at(1)
    desk.open_group("Tabbed", "C", "D")
    desk.focus("C")
    desk.expect("A | B", "{C D}")
    assert desk.front("C", "D") == "C"

    desk.focus("A")
    for direction, focused in [
        ("Left", "A"),
        ("Right", "B"),
        ("Up", "B"),
        ("Down", "B"),
        ("Right", "C"),
        ("Right", "D"),
        ("Right", "D"),
        ("Left", "C"),
        ("Left", "B"),
        ("Right", "C"),
    ]:
        desk.act("Focus", direction=direction)
        desk.expect_focus(focused)
    assert desk.front("C", "D") == "C"


def test_move_crosses_from_the_edge_and_stops_at_the_outer_one(desk):
    """Move takes a window out of its container first, then across to the near edge of the
    other monitor; at the outer edge, and up or down, nothing happens. On the way back it
    goes through the container it left."""
    desk.open_on(0, "A", "B")
    desk.act("Split", orientation="vertical")
    desk.open("C")
    desk.open_on(1, "D")
    desk.expect("A | (B / C)", "D")

    desk.focus("C")
    for direction, layouts in [
        ("Right", ("A | B | C", "D")),
        ("Right", ("A | B", "C | D")),
        ("Up", ("A | B", "C | D")),
        ("Down", ("A | B", "C | D")),
        ("Right", ("A | B", "D | C")),
        ("Right", ("A | B", "D | C")),
        ("Left", ("A | B", "C | D")),
        ("Left", ("A | B | C", "D")),
        ("Left", ("A | (B / C)", "D")),
        ("Left", ("A | C | B", "D")),
        ("Left", ("C | A | B", "D")),
        ("Left", ("C | A | B", "D")),
    ]:
        desk.act("Move", direction=direction)
        desk.expect(*layouts)
        desk.expect_focus("C")


def test_move_takes_a_tab_across_and_leaves_the_rest(desk):
    """The last tab leaves its group, then crosses; the others stay tabbed."""
    desk.open_group("Tabbed", "A", "B", "C")
    desk.open_on(1, "D")
    desk.expect("{A B C}", "D")
    desk.focus("C")
    desk.act("Move", direction="Right")
    desk.expect("{A B} | C", "D")
    desk.act("Move", direction="Right")
    desk.expect("{A B}", "C | D")


def test_monitors_above_each_other(desk, displays):
    """With one monitor above the other, up and down cross and left and right do not."""
    displays.apply({"n": 0}, {"n": 1, "y": 1080})
    assert displays.index_at(0, 1080) == 1
    desk.open_on(0, "A", "B")
    for action, direction, layouts in [
        ("Move", "Right", ("A | B", "")),
        ("Move", "Up", ("A | B", "")),
        ("Move", "Down", ("A", "B")),
        ("Move", "Down", ("A", "B")),
        ("Move", "Left", ("A", "B")),
        ("Move", "Up", ("A | B", "")),
    ]:
        desk.act(action, direction=direction)
        desk.expect(*layouts)

    desk.open_on(1, "C")
    for direction, focused in [
        ("Left", "C"),
        ("Right", "C"),
        ("Down", "C"),
        ("Up", "B"),
        ("Up", "B"),
        ("Down", "C"),
    ]:
        desk.act("Focus", direction=direction)
        desk.expect_focus(focused)


def test_primary_on_the_right(desk, displays):
    """The neighbour is the one beside the monitor, not the one with the next number."""
    displays.apply({"n": 1}, {"n": 0, "x": 1920, "primary": True})
    left, right = displays.index_at(0, 0), displays.index_at(1920, 0)
    desk.open_on(right, "A", "B")
    desk.open_on(left, "C")
    assert (desk.layout(left), desk.layout(right)) == ("C", "A | B")

    desk.focus("A")
    desk.act("Focus", direction="Left")
    desk.expect_focus("C")
    desk.act("Focus", direction="Right")
    desk.expect_focus("A")
    desk.act("Move", direction="Left")
    assert (desk.layout(left), desk.layout(right)) == ("C | A", "B")


def test_swap_stays_on_its_monitor(desk):
    """The limitation in docs/user/monitors.md: swap does nothing at the monitor's edge."""
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C")
    desk.focus("B")
    desk.act("Swap", direction="Right")
    desk.expect("A | B", "C")
    desk.act("Swap", direction="Left")
    desk.expect("B | A", "C")


def test_snap_and_float_use_the_windows_own_monitor(desk):
    desk.open_on(1, "A", "B")
    x, y, width, height = desk.areas()[1]
    desk.act("SnapLayoutMove", direction="Left", amount=1 / 3)
    rect = desk.frames()["B"]
    assert rect[0] == pytest.approx(x, abs=12)
    assert rect[2] == pytest.approx(width / 3, abs=20)
    assert rect[3] == pytest.approx(height, abs=20)
    desk.act("FloatToggle", on="A", x="center", y="center", width=0.5, height=0.5)
    rect = desk.frames()["A"]
    assert rect[0] + rect[2] / 2 == pytest.approx(x + width / 2, abs=2)
    assert rect[1] + rect[3] / 2 == pytest.approx(y + height / 2, abs=2)


def test_commands_for_one_monitor(desk):
    """Swap with the last active window takes one of the same monitor, and monocle groups
    the windows of the first monitor only."""
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C", "D")
    desk.focus("A")
    desk.focus("C")
    desk.act("WindowSwapLastActive", on="B")
    desk.expect("B | A", "C | D")
    desk.act("WorkspaceMonocleToggle")
    desk.expect("{A B}", "C | D")
    desk.act("WorkspaceMonocleToggle")
    desk.expect("B | A", "C | D")


def test_maximized_and_fullscreen_while_the_other_monitor_is_used(desk):
    """docs/user/layouts.md, Maximize: a maximized tile stays maximized while a window on
    another monitor has focus, and goes back to its place when its neighbour gets it."""
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C", "D")
    desk.focus("B")
    desk.js("B", "win.set_maximize_flags ? win.maximize() : win.maximize(Meta.MaximizeFlags.BOTH)")
    wait_for(lambda: desk.state()["B"]["maximized"], message="B did not maximize")
    desk.js("D", "win.make_fullscreen()")
    wait_for(lambda: desk.state()["D"]["rect"] == [1920, 0, 1920, 1080])
    desk.focus("D")
    desk.focus("C")
    state = desk.state()
    assert state["B"]["maximized"] and state["B"]["rect"] == desk.areas()[0]
    assert state["D"]["fullscreen"]
    desk.focus("A")
    desk.js("D", "win.unmake_fullscreen()")
    desk.expect("A | B", "C | D")


def _gnome_move(desk, name, monitor):
    """Move a window the way GNOME's own move-to-monitor shortcut does."""
    desk.focus(name)
    desk.js(name, f"win.move_to_monitor({monitor})")
    wait_for(
        lambda: desk.state()[name]["monitor"] == monitor,
        message=f"GNOME did not move {name} to monitor {monitor}",
    )
    desk.settle()


def test_gnome_shortcut_moves_a_tile_across(desk):
    """Super+Shift+Right is GNOME's: the tile joins the layout of the other monitor."""
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C", "D")
    _gnome_move(desk, "B", 1)
    desk.expect("A", "C | D | B")
    desk.expect_focus("B")

    # The two left there share it, and the empty monitor stays empty
    desk.close("A")
    desk.close("C")
    desk.expect("", "D | B")


def test_drag_onto_the_other_monitor(desk):
    """A window dropped on a tile of the other monitor joins that layout on the side the
    preview showed; dropped on an empty monitor it fills it; Escape undoes the drag."""
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C")
    x, y, width, height = desk.frames()["C"]

    with pointer_grab(desk.sp, {"title": desk.titles["B"]}, "move") as pointer:
        pointer.move_to(x + width // 2, y + height // 2)
        pointer.cancel()
    desk.expect("A | B", "C")

    with pointer_grab(desk.sp, {"title": desk.titles["B"]}, "move") as pointer:
        pointer.move_to(x + 60, y + height // 2)
    desk.expect("A", "B | C")

    with pointer_grab(desk.sp, {"title": desk.titles["A"]}, "move") as pointer:
        x, y, width, height = desk.frames()["C"]
        pointer.move_to(x + width // 2, y + height - 60)
    desk.expect("", "B | (C / A)")

    with pointer_grab(desk.sp, {"title": desk.titles["C"]}, "move") as pointer:
        pointer.move_to(500, 500)
    desk.expect("C", "B | A")
    desk.expect_focus("C")


@pytest.mark.parametrize("grip", [0.9, 0.1], ids=["pointer-first", "window-first"])
def test_drop_near_the_edge_between_the_monitors(desk, grip):
    """The pointer picks where a window drops, also when most of the window is on the
    other monitor or has got there before the pointer."""
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C")
    x, y, _width, height = desk.frames()["C"]
    with pointer_grab(desk.sp, {"title": desk.titles["B"]}, "move", at=(grip, 0.5)) as pointer:
        pointer.move_to(x + 60, y + height // 2, steps=12)
    desk.expect("A", "B | C")


def test_escape_on_the_other_monitor_keeps_the_group(desk):
    """A tab dragged to the other monitor and let go with Escape is a tab again."""
    desk.open_on(0, "A")
    desk.open_group("Tabbed", "B", "C")
    desk.open_on(1, "D")
    before = desk.frames()
    x, y, width, height = before["D"]
    desk.focus("B")
    with pointer_grab(desk.sp, {"title": desk.titles["B"]}, "move") as pointer:
        pointer.move_to(x + width // 2, y + height // 2)
        pointer.cancel()
    desk.settle()
    assert desk.frames() == before
    desk.close("C")
    desk.expect("A | B", "D")


def test_monitor_skip_tile(desk, restore_settings):
    """Windows on a non-tiling monitor keep their size and place, new ones too; the other
    monitors go on tiling, and the setting applies at once, both ways."""
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C", "D")
    desk.expect("A | B", "C | D")
    before = desk.frames()

    restore_settings.set("monitor-skip-tile", "1")
    desk.settle()
    assert desk.frames() == before
    desk.js("D", "win.move_resize_frame(true, 2200, 200, 700, 500)")
    desk.open_on(1, "E")
    desk.close("C")
    rects = desk.frames()
    assert rects["D"] == [2200, 200, 700, 500], "a tile was laid out on a non-tiling monitor"
    assert rects["E"][2:] == [800, 600], "a new window was resized on a non-tiling monitor"
    desk.close("B")
    desk.expect("A")

    restore_settings.set("monitor-skip-tile", "")
    desk.expect("A", "D | E")


@pytest.mark.xfail(strict=True, raises=WaitTimeoutError, reason="forge-tayi")
def test_moves_to_and_from_a_monitor_that_does_not_tile(desk, restore_settings):
    """A tile moved there floats and the ones it leaves fill its place; sent back with
    GNOME's shortcut (Forge moves only tiles) it tiles again."""
    restore_settings.set("monitor-skip-tile", "1")
    desk.open_on(0, "A", "B")
    desk.act("Move", on="B", direction="Right")
    desk.expect("A")
    x, _y, width, _height = desk.areas()[1]
    state = desk.state()["B"]
    assert state["monitor"] == 1
    assert state["rect"][0] >= x and state["rect"][2] < width - 16, "B was tiled there"

    desk.act("Move", direction="Left")
    assert desk.state()["B"]["rect"] == state["rect"]
    _gnome_move(desk, "B", 0)
    desk.expect("A | B")


def test_a_monitor_that_stays_keeps_its_layout(desk, displays):
    """With the first monitor unplugged the second gets its index (forge-i7f3), as when a
    laptop's lid closes: the split, order and sizes there stay, there and back."""
    if desk.sp.get_shell_major_version() < 49:
        pytest.skip("Mutter does not say which monitor is which before GNOME 49")
    desk.open_on(0, "A")
    desk.open_on(1, "C", "D", "E")
    desk.act("LayoutToggle", on="C")
    desk.act("WindowResizeBottom", on="C", amount=200)
    desk.expect("A", "C / D / E")
    before = desk.frames()

    displays.apply({"n": 1})
    desk.expect("C / D / E / A")
    # The sizes go down alike for A to fit in
    heights = {name: frame[3] for name, frame in desk.frames().items()}
    assert heights["C"] > heights["E"] > heights["D"], heights

    displays.side_by_side()
    desk.expect("A", "C / D / E")
    assert desk.frames() == before
