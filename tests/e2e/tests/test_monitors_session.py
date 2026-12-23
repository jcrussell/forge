"""Forge's life in a session: turned off and on, the lock screen, the overview, a new shell
theme, a dock, and many windows at once."""

import subprocess
import sys

import pytest
from framework.wait import WaitTimeoutError, wait_for
from fuzz.engine import LogScanner

from tests.monitors_desk import Desk, set_forge_enabled

# What is on the desktop besides windows: Forge's borders and title bars, and whatever else
# an extension could leave in the shell's scene.
SCENE_JS = r"""
(() => {
  const windows = new Set(global.get_window_actors());
  const others = global.window_group.get_children().filter((a) => !windows.has(a));
  const cls = (a) => a.get_style_class_name?.() ?? "";
  const shown = others.filter((a) => a.visible && a.width > 0 && a.height > 0);
  return JSON.stringify({
    others: others.length,
    borders: shown.filter((a) => /\bwindow-\w+-border\b/.test(cls(a))).length,
    bars: shown.filter((a) => cls(a) === "window-tabbed-bg")
      .map((a) => ({ rect: [a.x, a.y, a.width, a.height], tabs: a.get_n_children() })),
  });
})()
"""


def _scene(desk):
    return desk.sp.eval(SCENE_JS)


@pytest.fixture
def desk(shell_proxy, clean_workspace):
    return Desk(shell_proxy)


@pytest.fixture
def forge_off_and_on(desk):
    """Turns Forge off, and on again even if the test fails in between."""
    yield lambda on: set_forge_enabled(desk.sp, on)
    if desk.sp.fuzz_ext_state() != 1:
        set_forge_enabled(desk.sp, True)


def test_turning_forge_off_leaves_nothing_behind(desk, forge_off_and_on, restore_settings):
    """Off: the windows stay where they are and act as without Forge, no border, title bar or
    always-on-top is left. On: every one tiles again, but the float."""
    restore_settings.set("float-always-on-top-enabled", True)
    log = LogScanner()
    forge_off_and_on(False)
    clean = _scene(desk)
    assert clean["borders"] == 0 and clean["bars"] == []
    forge_off_and_on(True)

    desk.open("A", "B")
    desk.act("Split", orientation="vertical")
    desk.open("C")
    desk.act("LayoutTabbedToggle")
    desk.open("D")
    desk.act("Split", on="A", orientation="vertical")
    desk.open("E")
    desk.open("F")
    desk.act("FloatToggle", x="center", y="center", width=0.4, height=0.4)
    desk.js("D", "win.make_above()")
    desk.settle()
    scene = _scene(desk)
    assert scene["borders"] >= 1 and len(scene["bars"]) == 1, scene
    assert desk.state()["F"]["above"]

    before = desk.frames()
    desk.sp.invoke_forge_action({"name": "Focus", "direction": "Left"})
    forge_off_and_on(False)
    assert desk.frames() == before
    assert _scene(desk) == clean
    above = {name for name, w in desk.state().items() if w["above"]}
    assert above == {"D"}, "Forge's pin stayed, or the user's went"
    desk.js("A", "win.move_resize_frame(true, 300, 200, 700, 500)")
    wait_for(lambda: desk.frames()["A"] == [300, 200, 700, 500])
    desk.close("E")
    assert {n: r for n, r in desk.frames().items() if n in "BCD"} == {
        n: before[n] for n in "BCD"
    }, "a window was laid out with Forge off"

    forge_off_and_on(True)
    desk.settle()
    assert desk.state()["F"]["above"]
    assert desk.frames()["F"] == before["F"]
    desk.close("F")
    desk.js("D", "win.unmake_above()")
    desk.expect("A | B | C | D")
    assert log.new_errors() == []


def test_forge_off_and_on_with_windows_minimized_and_fullscreen(desk, forge_off_and_on):
    """Neither is touched, and each tiles when it comes back."""
    desk.open("A", "B", "C")
    desk.js("A", "win.minimize()")
    desk.js("C", "win.make_fullscreen()")
    wait_for(lambda: desk.state()["C"]["rect"] == [0, 0, 1920, 1080])
    for on in (False, True):
        forge_off_and_on(on)
        state = desk.state()
        assert state["A"]["minimized"]
        assert state["C"]["fullscreen"] and state["C"]["rect"] == [0, 0, 1920, 1080]
        assert desk.front("B", "C") == "C"
    desk.js("C", "win.unmake_fullscreen()")
    desk.expect("B | C")
    desk.js("A", "win.unminimize()")
    desk.expect("A | B | C")


def test_lock_screen(desk):
    """Locking keeps the layout and turns Forge's shortcuts off; unlocking turns them on."""
    desk.open("A", "B")
    desk.act("Split", orientation="vertical")
    desk.open("C")
    desk.act("WindowResizeRight", on="A", amount=150)
    desk.act("LayoutTabbedToggle", on="C")
    desk.expect("A | {B C}")
    before = desk.frames()
    bars = _scene(desk)["bars"]

    desk.sp.eval("Main.sessionMode.pushMode('unlock-dialog'); 1")
    try:
        desk.sp.wait_for_forge_settled()
        desk.sp.simulate_key_combo("super+h")
        desk.sp.wait_for_forge_settled()
        assert desk.frames() == before
        assert desk.front("B", "C") == "C"
    finally:
        desk.sp.eval("Main.sessionMode.popMode('unlock-dialog'); 1")
    desk.settle()
    desk.expect("A | {B C}")
    assert desk.frames() == before
    assert _scene(desk)["bars"] == bars

    desk.focus("C")
    desk.sp.simulate_key_combo("super+h")
    desk.expect_focus("B")


@pytest.fixture
def overview(shell_proxy):
    """Opens and closes the overview, which the e2e session otherwise keeps shut."""

    def _set(shown):
        shell_proxy.eval(f"Main.overview.{'show' if shown else 'hide'}(); 1")
        wait_for(
            lambda: (
                shell_proxy.eval(
                    "String(Main.overview.visible && !Main.overview.animationInProgress)"
                )
                == ("true" if shown else "false")
            ),
            message=f"the overview did not {'open' if shown else 'close'}",
        )

    shell_proxy.eval("Main.overview.disconnect(globalThis._forgeNoOverview); 1")
    yield _set
    _set(False)
    shell_proxy.eval(
        "globalThis._forgeNoOverview ="
        " Main.overview.connect('showing', () => Main.overview.hide()); 1"
    )


def test_overview_and_back(desk, overview):
    """A window opened from the overview tiles, and the layout is there on the way back."""
    desk.open_group("Tabbed", "A", "B")
    desk.expect("{A B}")
    bars = _scene(desk)["bars"]
    overview(True)
    overview(False)
    desk.expect("{A B}")
    assert _scene(desk)["bars"] == bars
    overview(True)
    desk.open("C", settle=False)
    overview(False)
    desk.expect("{A B C}")
    assert [b["tabs"] for b in _scene(desk)["bars"]] == [3]


STYLE = 'globalThis._forgeTestBridge.getStyleBorder("window-tiled-border")'


def test_shell_theme_change(desk):
    """After GNOME loads its theme again (a theme extension, a dark-style switch), Forge's
    borders and title bars look and work as before."""
    desk.open_group("Tabbed", "A", "B")
    before = desk.sp.eval(STYLE)
    bars = _scene(desk)["bars"]
    assert before["widths"] == [3, 3, 3, 3]
    desk.sp.eval("Main.loadTheme(); 1")
    desk.settle()
    assert desk.sp.eval(STYLE) == before
    assert _scene(desk)["bars"] == bars
    desk.act("LayoutTabbedToggle")
    desk.expect("A | B")


def test_dock_changes_the_work_area(desk):
    """The tiles make room for a dock or panel that reserves space, and take it back."""
    desk.open("A", "B")
    desk.act("WindowResizeRight", on="A", amount=150)
    before, area = desk.frames(), desk.areas()[0]
    desk.sp.eval(
        "globalThis._dock = new imports.gi.St.Widget({x: 0, y: 40, width: 100, height: 1040});"
        " Main.layoutManager.addChrome(globalThis._dock, {affectsStruts: true}); 1"
    )
    try:
        wait_for(lambda: desk.areas()[0][0] == 100, message="the dock reserved no space")
        desk.expect("A | B")
        assert desk.frames()["A"][2] > desk.frames()["B"][2] + 100
    finally:
        desk.sp.eval(
            "Main.layoutManager.removeChrome(globalThis._dock); globalThis._dock.destroy(); 1"
        )
    wait_for(lambda: desk.areas()[0] == area)
    desk.expect("A | B")
    assert desk.frames() == before


# One process that opens windows named by its arguments, as fast as it can
MANY_WINDOWS = """
import sys, gi
gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk
GLib.set_prgname("many-windows")  # their class on X11, where Forge floats one without
Gtk.init()
for title in sys.argv[1:]:
    # Undecorated: a title bar's buttons need more than a twentieth of the screen
    window = Gtk.Window(title=title, default_width=300, default_height=200, decorated=False)
    window.present()
GLib.MainLoop().run()
"""


def _expect_row(desk, names):
    """The windows are side by side, in any order, and fill the screen."""
    desk.settle()
    try:
        wait_for(lambda: sorted(desk.layout().split(" | ")) == names)
    except WaitTimeoutError:
        pass
    assert sorted(desk.layout().split(" | ")) == names
    desk.expect_filled(0)


def test_twenty_windows_at_once(desk):
    """Twenty windows of an app opened together all tile, and closing most of them in one
    go leaves the rest filling the screen."""
    log = LogScanner()
    names = [f"W{i:02}" for i in range(20)]
    desk.titles.update({n: f"many-{n}" for n in names})
    app = subprocess.Popen([sys.executable, "-c", MANY_WINDOWS, *desk.titles.values()])
    try:
        wait_for(lambda: len(desk.state()) == 20, timeout=20, message="not all 20 opened")
        _expect_row(desk, names)
        for name in names[2:]:
            desk.js(name, "win.delete(global.display.get_current_time_roundtrip())")
        wait_for(lambda: len(desk.state()) == 2, timeout=20, message="18 windows did not close")
        _expect_row(desk, names[:2])
        assert desk.sp.fuzz_orphan_actors()["violations"] == []
        assert log.new_errors() == []
    finally:
        app.kill()
        app.wait()
