"""Monitors of another shape or scale, one that goes away and comes back, and which
monitors have workspaces."""

import re

import pytest
from framework.wait import wait_for

from tests.monitors_desk import Desk, Displays, off_slot_on_gnome_45, set_forge_enabled

pytestmark = pytest.mark.multimonitor

PORTRAIT = {"n": 1, "x": 1920, "transform": 1}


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


@pytest.fixture
def portrait(displays):
    """The second monitor stands on its side while Forge starts."""
    displays.apply({"n": 0}, PORTRAIT)
    set_forge_enabled(displays.sp, False)
    set_forge_enabled(displays.sp, True)
    yield
    displays.side_by_side()
    set_forge_enabled(displays.sp, False)
    set_forge_enabled(displays.sp, True)


def test_portrait_monitor_splits_top_to_bottom(portrait, desk):
    """Landscape monitors split side by side, portrait ones top to bottom. Windows cross
    between the two and take the shape of the monitor they are on."""
    x, _y, width, height = desk.areas()[1]
    assert (x, height > width) == (1920, True), "monitor 1 is not portrait"
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C", "D")
    desk.expect("A | B", "C / D")

    for direction, focused in [
        ("Up", "C"),
        ("Up", "C"),
        ("Left", "B"),
        ("Right", "C"),
        ("Down", "D"),
        ("Down", "D"),
    ]:
        desk.act("Focus", direction=direction)
        desk.expect_focus(focused)

    desk.act("Move", on="B", direction="Right")
    assert desk.layout(0) == "A"
    assert sorted(desk.layout(1).split(" / ")) == ["B", "C", "D"]
    desk.expect_filled(1)

    desk.act("Move", on="D", direction="Left")
    desk.act("Move", on="C", direction="Left")
    assert sorted(desk.layout(0).split(" | ")) == ["A", "C", "D"]
    desk.expect_filled(0)
    desk.expect_filled(1)


def test_emptied_monitor_goes_back_to_its_own_split(desk, displays, portrait):
    """The split chosen on a monitor lasts until its last window leaves."""
    desk.open_on(1, "A", "B")
    desk.act("LayoutToggle", on="B")
    desk.expect("", "A | B")
    desk.close("A")
    desk.close("B")
    desk.open("C", "D")
    desk.expect("", "C / D")


def test_rotating_a_monitor_lays_its_windows_out_again(desk, displays):
    """Open windows fill the monitor's new shape, and its neighbour does not change."""
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C", "D")
    before = desk.frames()
    displays.apply({"n": 0}, PORTRAIT)
    x, _y, width, height = desk.areas()[1]
    assert (x, height > width) == (1920, True), "monitor 1 is not portrait"
    desk.expect("A | B", "C | D")
    assert [desk.frames()[n] for n in "AB"] == [before[n] for n in "AB"]
    displays.side_by_side()
    desk.expect("A | B", "C | D")
    assert desk.frames() == before


def test_unplugging_the_second_monitor(request, desk, displays):
    """Its windows join the layout of the monitor left, whose groups stay as they are, and
    go back when it returns: every window tiled, none over another."""
    off_slot_on_gnome_45(request, desk)
    desk.open_group("Tabbed", "A", "B")
    desk.open_on(1, "C", "D")
    desk.act("Split", orientation="vertical")
    desk.open("E")
    desk.expect("{A B}", "C | (D / E)")

    displays.apply({"n": 0})
    desk.settle()
    layout = desk.layout(0)
    assert "{A B}" in layout and not re.search("!|overlap", layout), layout
    desk.expect_filled(0)

    displays.side_by_side()
    desk.expect("{A B}")
    layout = desk.layout(1)
    assert sorted(re.findall("[A-Z]", layout)) == ["C", "D", "E"], layout
    assert not re.search("!|overlap", layout), layout
    desk.expect_filled(1)


def test_unplugging_the_primary_monitor(desk, displays):
    desk.open_on(0, "A", "B")
    desk.act("Split", orientation="vertical")
    desk.open("C")
    desk.act("LayoutStackedToggle")
    desk.open_on(1, "D")
    desk.expect("A | {B C}", "D")

    displays.apply({"n": 1})
    desk.settle()
    assert not re.search("!|overlap", desk.layout(0)), desk.layout(0)
    desk.expect_filled(0)
    displays.side_by_side()
    desk.expect("A | {B C}", "D")


def test_one_monitor_at_twice_the_scale(desk, displays):
    """A 200% monitor beside a 100% one: the same layouts, each window within the pixel its
    app can round to at 200%."""
    desk.slack = 1
    displays.apply({"n": 0}, {"n": 1, "x": 1920, "scale": 2})
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C", "D")
    desk.expect("A | B", "C | D")
    desk.act("Move", on="B", direction="Right")
    desk.expect("A", "B | C | D")
    desk.act("Move", on="B", direction="Left")
    desk.expect("A | B", "C | D")


MUTTER_JS = (
    "(() => { new (imports.gi.Gio.Settings)({ schema_id: 'org.gnome.mutter' })"
    ".set_boolean('workspaces-only-on-primary', %s); return 1; })()"
)


@pytest.fixture
def only_on_primary(shell_proxy):
    """Set GNOME's workspaces-only-on-primary; the two-monitor lanes start with it on."""

    def _set(value):
        shell_proxy.eval(MUTTER_JS % ("true" if value else "false"))
        wait_for(
            lambda: shell_proxy.eval(
                "String(imports.gi.Meta.prefs_get_workspaces_only_on_primary())"
            ),
            predicate=lambda v: v == ("true" if value else "false"),
        )

    yield _set
    _set(True)


def _switch(desk, index):
    desk.sp.activate_workspace(index)
    wait_for(lambda: desk.sp.get_active_workspace_index() == index)
    desk.settle()


def test_workspaces_only_on_the_primary_monitor(request, desk, only_on_primary):
    """The other monitor shows the same windows, in the same layout, on every workspace."""
    off_slot_on_gnome_45(request, desk)
    only_on_primary(True)
    desk.open_on(0, "A", "B")
    desk.open_on(1, "C", "D")
    desk.act("Split", orientation="vertical")
    desk.open("E")
    desk.act("WindowResizeBottom", on="D", amount=100)
    desk.act("LayoutStackedToggle", on="E")
    desk.act("WindowResizeRight", on="C", amount=150)
    desk.expect("A | B", "C | {D E}")
    second = {n: r for n, r in desk.frames().items() if n in "CDE"}

    _switch(desk, 1)
    desk.expect("", "C | {D E}")
    desk.open_on(0, "F")
    desk.expect("F", "C | {D E}")
    desk.act("Focus", direction="Right")
    desk.expect_focus("C")
    desk.act("Focus", direction="Left")
    desk.expect_focus("F")
    _switch(desk, 0)
    desk.expect("A | B", "C | {D E}")
    assert {n: r for n, r in desk.frames().items() if n in "CDE"} == second
    assert desk.front("D", "E") == "E"


def test_workspaces_on_all_monitors(desk, only_on_primary):
    """Each workspace has its own windows on both monitors; turning the setting back on
    keeps every window of the second monitor on screen."""
    only_on_primary(False)
    desk.open_on(0, "A")
    desk.open_on(1, "B", "C")
    desk.act("LayoutToggle", on="C")
    _switch(desk, 1)
    desk.expect("", "")
    desk.open_on(1, "D", "E")
    desk.expect("", "D | E")
    desk.act("Focus", direction="Left", on="D")
    desk.expect_focus("D")
    _switch(desk, 0)
    desk.expect("A", "B / C")

    only_on_primary(True)
    desk.settle()
    layout = desk.layout(1)
    assert sorted(re.findall("[A-Z]", layout)) == list("BCDE"), layout
    assert not re.search("!|overlap", layout), layout
    desk.expect_filled(1)
