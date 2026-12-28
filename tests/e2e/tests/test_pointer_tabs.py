"""Title bars of stacked and tabbed containers, clicked with the real pointer.

"The container shows one child at a time, with a title bar per child: stacked lists them
vertically, tabbed as a tab strip" (docs/user/layouts.md).
"""

import signal

import pytest
from framework.wait import WaitTimeoutError, wait_for

from .pointer_helpers import Desk, overview

pytestmark = pytest.mark.pointer

LAYOUTS = ("Tabbed", "Stacked")
MIDDLE = 2


@pytest.fixture
def desk(shell_proxy):
    return Desk(shell_proxy)


@pytest.fixture
def group(desk, two_windows, restore_settings, launch_window):
    """A function that opens one tile and, beside it, `count` windows in a group."""
    restore_settings.set("auto-split-enabled", False)
    restore_settings.set_tabbed_tiling_mode_enabled(True)
    restore_settings.set_stacked_tiling_mode_enabled(True)

    def build(layout, count=3):
        beside, first = two_windows
        members = [first]
        desk.activate(first)
        desk.command(f"Layout{layout}Toggle")
        desk.settle()
        members += launch_window.many(count - 1)
        desk.settle()
        assert desk.tabs() == [_titles(members)], "precondition: one group of the windows"
        return beside, members

    return build


def _titles(windows):
    return [w["title"] for w in windows]


def _tab(desk, title):
    """The tab with `title`, as Desk.look() reports it."""
    return next(t for bar in desk.look()["bars"] for t in bar["tabs"] if t["title"] == title)


def _center(rect):
    return rect[0] + rect[2] // 2, rect[1] + rect[3] // 2


def _click_tab(desk, title, part=1, button=1):
    """Click a part of a tab: 0 the icon, 1 the title, 2 the close button."""
    desk.click(*_center(_tab(desk, title)["parts"][part]), button=button)


def test_click_shows_the_window_of_a_tab(desk, group):
    """A click on the icon or the title of a tab focuses its window, over the others. Only
    the tab of the window shown looks active, whatever has the focus."""
    beside, members = group("Tabbed")
    _expect_places(desk, beside, members, "Tabbed")
    _clicks_show_their_windows(desk, beside, members)

    desk.command("LayoutStackedToggle")
    desk.settle()
    desk.activate(members[-1])
    _expect_places(desk, beside, members, "Stacked")
    _clicks_show_their_windows(desk, beside, members)


def _clicks_show_their_windows(desk, beside, members):
    first, second, third = members
    desk.expect_focus(third, "it is the last one")
    for window, part in ((first, 1), (third, 0), (second, 1)):
        _click_tab(desk, window["title"], part)
        desk.expect_focus(window, "its tab was clicked")

    tabs = desk.look()["bars"][0]["tabs"]
    looks = {t["title"]: tuple(t["color"]) for t in tabs}
    assert looks[first["title"]] == looks[third["title"]] != looks[second["title"]]

    # From another window: the click is not lost to the tile that has the focus
    desk.activate(beside)
    _click_tab(desk, first["title"])
    desk.expect_focus(first, "its tab was clicked")


def _expect_places(desk, beside, members, layout):
    """The bar is over the windows of its group, inside the group's column, one tab
    beside the other (tabbed) or below (stacked), all about the same size."""
    seen = desk.look()
    bar = seen["bars"][0]
    x, y, width, height = bar["rect"]
    window = seen["windows"][members[-1]["title"]]["rect"]
    assert y + height <= window[1] + 1, f"the bar {bar['rect']} is over the window {window}"
    left_end = sum(desk.rect(beside)[::2])
    assert left_end < x, "the bar reaches over the tile beside it"
    rects = [t["rect"] for t in bar["tabs"]]
    along = 0 if layout == "Tabbed" else 1
    for a, b in zip(rects, rects[1:]):
        assert a[along] + a[along + 2] <= b[along] + 1, f"tabs overlap: {rects}"
        assert a[1 - along] == b[1 - along], rects
        # St shares the width out by what each title asks for, within a few pixels
        assert abs(a[2] - b[2]) <= 20 and abs(a[3] - b[3]) <= 2, f"tabs differ in size: {rects}"
    assert all(rx >= x and rx + rw <= x + width + 1 for rx, _ry, rw, _rh in rects), rects


def _closes_tabs(desk, group, layout, button, part):
    """Close a hidden tab, then the shown one, with a click on `part`: that window closes,
    no other, and the focus is on what is shown."""
    beside, members = group(layout)
    first, second, third = members
    desk.expect_focus(third, "it opened last")
    _click_tab(desk, first["title"], part, button)
    desk.wait_gone(first)
    assert desk.tabs() == [_titles([second, third])]
    desk.expect_focus(third, "a hidden tab was closed")

    _click_tab(desk, third["title"], part, button)
    desk.wait_gone(third)
    desk.expect_focus(second, "the shown tab was closed")
    assert set(desk.look()["windows"]) == {beside["title"], second["title"]}


def test_close_button(desk, group):
    """The close button of a tab closes its window and no other."""
    _closes_tabs(desk, group, "Stacked", button=1, part=2)


@pytest.mark.parametrize("part", [0, 1], ids=["icon", "title"])
def test_middle_click_closes_a_tab(request, desk, group, part):
    """A middle click on a tab closes its window and no other."""
    if desk.sp.get_shell_major_version() >= 49:
        request.node.add_marker(
            pytest.mark.xfail(
                strict=True,
                raises=WaitTimeoutError,
                reason="forge-6hp4",
            )
        )
    _closes_tabs(desk, group, "Tabbed", button=MIDDLE, part=part)


def test_tab_shows_the_title_of_its_window(desk, group):
    """A tab shows the new title of its window, at the latest when the focus changes."""
    _beside, (first, second) = group("Tabbed", count=2)
    desk.signal(first, signal.SIGHUP)
    renamed = {"title": f"{first['title']} (renamed)"}
    wait_for(lambda: renamed["title"] in desk.look()["windows"], message="no new title")
    _click_tab(desk, desk.tabs()[0][0])
    desk.expect_focus(renamed, "its tab was clicked")
    assert desk.tabs() == [[renamed["title"], second["title"]]]


@pytest.fixture
def nested(desk, two_windows, restore_settings, launch_window):
    """A function that opens W1 and a container of W2 and W3 beside each other, then makes
    the inner and the outer container `inner` and `outer` (None leaves it a split)."""
    restore_settings.set("auto-split-enabled", False)
    restore_settings.set_tabbed_tiling_mode_enabled(True)
    restore_settings.set_stacked_tiling_mode_enabled(True)

    def build(outer, inner=None):
        # Everything in one container of the monitor, which can then become a group
        before, first = two_windows
        desk.command("Split", orientation="horizontal")
        second = launch_window()
        desk.command("Split", orientation="vertical")
        third = launch_window()
        desk.settle()
        assert desk.rect(second)[0] == desk.rect(third)[0], "precondition: no vertical split"
        if inner:
            desk.command(f"Layout{inner}Toggle")
            desk.settle()
        desk.activate(first)
        desk.command(f"Layout{outer}Toggle")
        desk.settle()
        return before, first, second, third

    return build


def test_tab_that_holds_a_split(desk, nested):
    """A split in a group is one tab, named after its first window, without a close
    button. A click on it shows the whole split, with the focus where it was last there;
    a middle click closes nothing."""
    _before, first, second, third = nested("Stacked")
    assert desk.tabs() == [_titles([first, second])]
    tab = _tab(desk, second["title"])
    assert not tab["close"] and _tab(desk, first["title"])["close"]
    desk.expect_focus(first, "it was activated")

    _click_tab(desk, second["title"])
    desk.expect_focus(third, "the tab of its split was clicked")
    seen = desk.look()
    assert set(seen["stack"][-2:]) == {second["title"], third["title"]}, "the split is covered"
    assert _splits(seen) == 1, "no split border on a window of the split"
    # The other window of the split has the same tab
    desk.click(*desk.point(second))
    wait_for(lambda: desk.look()["focus"], predicate=lambda t: t == second["title"])
    desk.settle()
    assert [t["active"] for t in desk.look()["bars"][0]["tabs"]] == [False, True]

    _click_tab(desk, second["title"], button=MIDDLE)
    desk.stays(lambda: sorted(desk.look()["windows"]), 0.3)
    _click_tab(desk, first["title"])
    desk.expect_focus(first, "its tab was clicked")


def _splits(seen):
    return len(seen["splits"])


def test_nested_groups_have_a_bar_each(desk, nested):
    """Both bars are on screen, neither over the other, and each switches its own
    group; the inner bar goes away with the tab that holds it."""
    _before, first, second, third = nested("Tabbed", "Stacked")
    # The bar of the hidden group is there too, under the window shown
    outer_tabs = next(
        bar["tabs"] for bar in desk.look()["bars"] if bar["tabs"][0]["title"] == first["title"]
    )
    desk.click(*_center(outer_tabs[1]["parts"][1]))
    wait_for(
        lambda: desk.look()["focus"],
        predicate=lambda t: t in (second["title"], third["title"]),
        message="the tab of the inner group did not show it",
    )
    desk.settle()
    bars = desk.look()["bars"]
    assert sorted(map(sorted, desk.tabs())) == sorted(
        [sorted(_titles([first, second])), sorted(_titles([second, third]))]
    )
    inner_bar = next(b for b in bars if third["title"] in [t["title"] for t in b["tabs"]])
    outer_bar = next(b for b in bars if b is not inner_bar)
    assert outer_bar["rect"][1] + outer_bar["rect"][3] <= inner_bar["rect"][1] + 1, bars
    assert inner_bar["rect"][1] + inner_bar["rect"][3] <= desk.rect(second)[1] + 1, bars

    for window in (third, second):
        tab = next(t for t in inner_bar["tabs"] if t["title"] == window["title"])
        desk.click(*_center(tab["parts"][1]))
        wait_for(lambda: desk.look()["focus"], predicate=lambda t: t == window["title"])
        desk.settle()
        assert desk.look()["stack"][-1] == window["title"]
    _click_tab(desk, first["title"])
    desk.expect_focus(first, "its tab was clicked")


def test_no_bar_over_what_covers_the_group(desk, group):
    """The bar is gone while a window is fullscreen or maximized on the monitor, in the
    overview, on another workspace, while its windows are minimized; and back after."""
    beside, members = group("Tabbed")
    bar = desk.look()["bars"][0]["rect"]
    desk.activate(beside)
    _toggle(desk, beside, "win.make_fullscreen()", "win.unmake_fullscreen()", members, bar)
    maximize = "win.maximize(...(win.get_maximize_flags ? [] : [3]))"
    unmaximize = "win.unmaximize(...(win.get_maximize_flags ? [] : [3]))"
    _toggle(desk, beside, maximize, unmaximize, members, bar)

    with overview(desk.sp):
        _wait_bars(desk, [])
    _wait_bars(desk, [bar])
    desk.sp.activate_workspace(1)
    _wait_bars(desk, [])
    desk.sp.activate_workspace(0)
    _wait_bars(desk, [bar])
    for window in members:
        desk.sp.on_window(window, "win.minimize()")
    _wait_bars(desk, [])
    for window in members:
        desk.sp.on_window(window, "win.unminimize()")
    _wait_bars(desk, [bar])
    assert desk.tabs() == [_titles(members)]


def _toggle(desk, window, on, off, members, bar):
    desk.sp.on_window(window, on)
    _wait_bars(desk, [])
    desk.sp.on_window(window, off)
    _wait_bars(desk, [bar])
    assert desk.tabs() == [_titles(members)]


def _wait_bars(desk, rects):
    wait_for(
        lambda: [bar["rect"] for bar in desk.look()["bars"]],
        predicate=lambda bars: bars == rects,
        message=f"the title bars on screen are not {rects}",
    )
    desk.settle()
    assert [bar["rect"] for bar in desk.look()["bars"]] == rects


def test_bar_under_a_float(desk, group, input_sim):
    """A float over a title bar covers it: the bar is part of its group. A click there
    goes to the float."""
    beside, members = group("Tabbed")
    desk.activate(beside)
    input_sim.toggle_float()
    x, y, width, height = desk.look()["bars"][0]["rect"]
    desk.sp.on_window(beside, f"win.move_resize_frame(true, {x + 100}, {y}, 700, 400)")
    desk.settle()
    desk.expect_focus(beside, "it floats")
    x, y, width, height = desk.look()["bars"][0]["rect"]
    at = (max(x, desk.rect(beside)[0]) + 200, y + height // 2)
    assert desk.look()["bars"][0]["above"][-1] == beside["title"], "the bar is over the float"
    desk.click(*at)
    assert desk.stays(lambda: desk.look()["focus"]) == beside["title"]
    # Beside the float the bar takes clicks; the shown window then covers the float
    _click_tab(desk, members[0]["title"], part=0)
    desk.expect_focus(members[0], "its tab was clicked")
