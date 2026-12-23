"""Forge at 100, 200 and 300% on Wayland (docs: gaps, borders and title bars are in the
units of GNOME's scale).

The session's own monitor is too small for 300%, so these run in a second headless shell
with a 4K monitor and a bus of its own.
"""

import os
import subprocess
import uuid

import pytest
from conftest import E2E_RESULTS_DIR
from framework.constants import IS_WAYLAND
from framework.pointer_grab import pointer_grab
from framework.shell_proxy import ShellProxy
from framework.wait import wait_for
from framework.window_helper import drain_all_windows
from fuzz.engine import EXT_STATE_ACTIVE
from gi.repository import Gio

from tests.monitors_desk import Desk, Displays

pytestmark = pytest.mark.skipif(not IS_WAYLAND, reason="sets the scale of a Wayland session")

# The borders and title bars of Forge on screen: {borders: [{cls, rect, width}], bars: [rect]}
DECORATION_JS = r"""
(() => {
  const St = imports.gi.St;
  const shown = global.window_group.get_children().filter((a) => a.visible && a.mapped);
  const cls = (a) => a.get_style_class_name?.() ?? "";
  const rect = (a) => [a.x, a.y, a.width, a.height].map(Math.round);
  return JSON.stringify({
    borders: shown
      .filter((a) => /\bwindow-(tiled|tabbed|stacked)-border\b/.test(cls(a)))
      .map((a) => ({ rect: rect(a), width: a.get_theme_node().get_border_width(St.Side.LEFT) })),
    bars: shown.filter((a) => cls(a) === "window-tabbed-bg").map(rect),
  });
})()
"""


class SecondShell(ShellProxy):
    """A ShellProxy for a bus that is not the process's session bus."""

    def __init__(self, bus_address):
        super().__init__(bus_address)
        self.connection = None

    def connect(self):
        flags = Gio.DBusConnectionFlags
        self.connection = Gio.DBusConnection.new_for_address_sync(
            self._bus_address,
            flags.AUTHENTICATION_CLIENT | flags.MESSAGE_BUS_CONNECTION,
            None,
            None,
        )
        self._proxy = Gio.DBusProxy.new_sync(
            self.connection,
            Gio.DBusProxyFlags.NONE,
            None,
            self.SHELL_BUS_NAME,
            self.SHELL_OBJECT_PATH,
            self.SHELL_INTERFACE,
            None,
        )


@pytest.fixture(scope="module")
def shell_4k(shell_proxy):
    """A second shell with a 3840x2160 monitor; windows launched meanwhile open there."""
    name = f"forge-4k-{uuid.uuid4().hex[:6]}"
    runtime = os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
    bus = f"unix:path={runtime}/{name}-bus"
    env = {**os.environ, "XDG_RUNTIME_DIR": runtime, "DBUS_SESSION_BUS_ADDRESS": bus}
    env.pop("WAYLAND_DISPLAY", None)
    procs = []
    saved = {k: os.environ.get(k) for k in ("WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS")}
    proxy = SecondShell(bus)

    def ready():
        proxy.connect()
        proxy.ensure_virtual_devices()
        return proxy.fuzz_ext_state() == EXT_STATE_ACTIVE

    with open(E2E_RESULTS_DIR / "shell-4k.log", "w") as log:

        def start(*cmd):
            procs.append(subprocess.Popen(cmd, env=env, stdout=log, stderr=log))

        try:
            start("dbus-daemon", "--session", f"--address={bus}", "--nofork")
            wait_for(lambda: os.path.exists(f"{runtime}/{name}-bus"))
            start(
                *("gnome-shell", "--headless", "--wayland", f"--wayland-display={name}"),
                *("--virtual-monitor", "3840x2160", "--unsafe-mode"),
            )
            wait_for(ready, timeout=60, interval=0.5, message="no second shell: shell-4k.log")
            os.environ.update(WAYLAND_DISPLAY=name, DBUS_SESSION_BUS_ADDRESS=bus)
            # The shell starts in the overview; hidden before it has started up, it never
            # finishes. The session script keeps the first shell out of it the same way.
            wait_for(
                lambda: proxy.eval("Main.layoutManager._startingUp ? 1 : 0") == 0,
                timeout=60,
                message="the second shell did not finish starting",
            )
            proxy.eval(
                "Main.overview.connect('showing', () => Main.overview.hide());"
                " Main.overview.hide(); 1"
            )
            wait_for(
                lambda: (
                    proxy.eval("Main.overview.visible || Main.overview.animationInProgress ? 1 : 0")
                    == 0
                ),
                message="the overview stays open",
            )
            yield proxy
        finally:
            for key, value in saved.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
            for proc in reversed(procs):
                proc.kill()
                proc.wait()


@pytest.fixture(params=[2, 3], ids=["200%", "300%"])
def desk(request, shell_4k):
    displays = Displays(shell_4k, shell_4k.connection)
    displays.apply({"n": 0, "scale": request.param})

    desk = Desk(shell_4k)
    wait_for(lambda: desk.scale() == request.param)
    assert desk.areas()[0][2] == 3840, "the monitor is not laid out in physical pixels"
    yield desk
    assert drain_all_windows(shell_4k) == 0
    shell_4k.simulate_mouse_move(1920, 1080)


def _grab(desk, name, how):
    return pointer_grab(desk.sp, {"title": desk.titles[name]}, how)


def _assert_whole(desk):
    """Every frame starts and ends on a whole logical pixel, so its content is sharp."""
    scale = desk.scale()
    for name, rect in desk.frames().items():
        assert all(v % scale == 0 for v in rect), f"{name} at {rect} is off scale {scale}"


def test_tiles_gaps_borders_and_bars(desk):
    scale = desk.scale()
    desk.open("A", "B")
    desk.act("Split", orientation="vertical")
    desk.open("C")
    desk.expect("A | (B / C)")
    _assert_whole(desk)

    # The focus border is drawn 3 (scaled) pixels wide, just outside the window
    x, y, width, height = desk.frames()["C"]
    border = 3 * scale
    around = [x - border, y - border, width + 2 * border, height + 2 * border]
    borders = desk.sp.eval(DECORATION_JS)["borders"]
    assert {"rect": around, "width": border} in borders, borders

    desk.act("LayoutStackedToggle")
    desk.expect("A | {B C}")
    _assert_whole(desk)
    bar_height = desk.sp.get_setting("stacked-tab-bar-height") * scale
    x, y, width, _height = desk.frames()["C"]
    bars = desk.sp.eval(DECORATION_JS)["bars"]
    assert len(bars) == 1
    assert bars[0][3] == 2 * bar_height
    assert (bars[0][0], bars[0][2]) == pytest.approx((x, width), abs=4)
    assert 0 <= y - (bars[0][1] + bars[0][3]) <= desk.space()


def test_resizes_follow_the_pointer(desk):
    scale = desk.scale()
    desk.open("A", "B")
    before = desk.frames()
    with _grab(desk, "A", "right") as pointer:
        pointer.move_by(300)
        desk.settle()
        moving = desk.frames()
    assert moving["A"][2] - before["A"][2] == pytest.approx(300, abs=scale)
    desk.expect("A | B")
    after = desk.frames()
    assert after["A"][2] - before["A"][2] == pytest.approx(300, abs=scale)
    assert before["B"][2] - after["B"][2] == pytest.approx(300, abs=scale)
    _assert_whole(desk)

    before = after
    desk.act("WindowResizeLeft", on="B", amount=150)
    desk.expect("A | B")
    after = desk.frames()
    assert after["B"][2] - before["B"][2] == pytest.approx(150, abs=scale)
    _assert_whole(desk)


def test_drags_follow_the_pointer_and_drop_under_it(desk):
    desk.open("A", "B", "C")
    x, y, width, height = desk.frames()["B"]
    start = desk.frames()["A"]
    with _grab(desk, "A", "move") as pointer:
        x0, y0 = pointer.x, pointer.y
        pointer.move_to(x + width // 2, y + height - 60)
        wait_for(lambda: desk.sp.get_preview_hint_state()["visible"])
        held = desk.frames()["A"]
        moved = (held[0] - start[0], held[1] - start[1])
        assert moved == pytest.approx((pointer.x - x0, pointer.y - y0), abs=desk.scale())
    desk.expect("(B / A) | C")
    _assert_whole(desk)
