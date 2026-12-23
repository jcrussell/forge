"""The desktop as the user sees it: which window is where, on every monitor.

A test names its windows ("A", "B", ...) and reads the arrangement back from the frames
alone, as text: ``A | (B / C)`` is A beside a column of B over C, and ``{A B}`` are
windows that share one place, as the tabs of a group do. Nothing here asks Forge how it
thinks the windows are laid out.
"""

from typing import Dict, List, Optional

import pytest
from conftest import _launch_window, _wait_focused
from framework.constants import DEFAULT_TEST_APP
from framework.shell_proxy import ShellProxy
from framework.wait import WaitTimeoutError, wait_for
from fuzz.engine import EXT_STATE_ACTIVE, EXT_STATE_INACTIVE
from gi.repository import Gio, GLib

WINDOWS_JS = """
(() => {
  const maximized = (w) => !!(w.get_maximize_flags ?? w.get_maximized).call(w);
  const active = global.workspace_manager.get_active_workspace();
  const windows = global.display.list_all_windows()
    .filter((w) => w.get_compositor_private());
  const order = global.display.sort_windows_by_stacking(windows);
  return JSON.stringify(windows.map((w) => {
    const r = w.get_frame_rect();
    return {
      title: w.get_title(),
      rect: [r.x, r.y, r.width, r.height],
      monitor: w.get_monitor(),
      workspace: w.is_on_all_workspaces() ? null : (w.get_workspace()?.index() ?? null),
      shown: !w.minimized && w.located_on_workspace(active),
      minimized: w.minimized,
      fullscreen: w.is_fullscreen(),
      maximized: maximized(w),
      above: w.is_above(),
      focused: w === global.display.get_focus_window(),
      depth: order.indexOf(w),
    };
  }));
})()
"""

AREAS_JS = """
(() => {
  const ws = global.workspace_manager.get_active_workspace();
  return JSON.stringify(Array.from({ length: global.display.get_n_monitors() }, (_, i) => {
    const r = ws.get_work_area_for_monitor(i);
    return [r.x, r.y, r.width, r.height];
  }));
})()
"""


def arrangement(rects: Dict[str, list], space: int, slack: int = 0) -> str:
    """The arrangement of `rects` ({name: [x, y, w, h]}) as text; see the module docstring.

    `space` is what Forge leaves between two tiles. A "!" follows a separator where the
    space is another, or where a side of the row or column is ragged; only upwards may there
    be more, for a title bar. Windows that neither share a place nor lie apart are listed
    after "overlap:". `slack` is how many pixels off an edge may be."""
    return _arrange(rects, space, slack, nested=False)


def _arrange(rects, space, slack, nested):
    names = sorted(rects)
    if len(names) <= 1:
        return "".join(names)
    if all(rects[n] == rects[names[0]] for n in names):
        return "{" + " ".join(names) + "}"
    for axis, sign in ((0, "|"), (1, "/")):
        parts = _cut(rects, axis)
        if len(parts) > 1:
            text = _arrange(parts[0], space, slack, nested=True)
            for part, following in zip(parts, parts[1:]):
                fits = _fits(_box(part), _box(following), axis, space, slack)
                text += f" {sign}{'' if fits else '!'} " + _arrange(
                    following, space, slack, nested=True
                )
            return f"({text})" if nested else text
    shown = " ".join(f"{n}{tuple(rects[n])}" for n in names)
    return f"overlap: {shown}"


def _cut(rects, axis):
    """Split `rects` wherever a line across `axis` passes between them."""
    parts, end = [], None
    for name in sorted(rects, key=lambda n: (rects[n][axis], n)):
        start = rects[name][axis]
        if end is None or start >= end:
            parts.append({})
            end = start
        parts[-1][name] = rects[name]
        end = max(end, start + rects[name][axis + 2])
    return parts


def _box(rects):
    """[left, top, right, bottom] around `rects`."""
    edges = [(x, y, x + w, y + h) for x, y, w, h in rects.values()]
    return [f(e[i] for e in edges) for i, f in enumerate((min, min, max, max))]


def _fits(a, b, axis, space, slack):
    """Whether box `b` lies `space` after box `a` along `axis`, flush with it across."""

    def near(p, q):
        return abs(p - q) <= slack

    if axis == 0:
        return near(b[0] - a[2], space) and near(a[3], b[3])
    return b[1] - a[3] >= space - slack and near(a[0], b[0]) and near(a[2], b[2])


def set_forge_enabled(shell_proxy: ShellProxy, enabled: bool) -> None:
    """Turn Forge on or off as the Extensions app does, and wait until it is."""
    shell_proxy.fuzz_ext_set_enabled(enabled)
    state = EXT_STATE_ACTIVE if enabled else EXT_STATE_INACTIVE
    wait_for(
        shell_proxy.fuzz_ext_state,
        predicate=lambda s: s == state,
        message=f"Forge did not reach extension state {state}",
    )
    shell_proxy.wait_for_forge_settled()


class Desk:
    """Opens named windows and reads the desktop. Use with the clean_workspace fixture,
    which closes the windows."""

    def __init__(self, shell_proxy: ShellProxy):
        self.sp = shell_proxy
        self.titles: Dict[str, str] = {}
        # How many pixels a frame may be off its place (see arrangement)
        self.slack = 0

    # --- Windows ---------------------------------------------------------------------------
    def open(self, *names: str, app: str = DEFAULT_TEST_APP, settle: bool = True) -> None:
        """Open a window for each name. Pass settle=False for one that is not on screen yet:
        it draws nothing, which Forge waits for."""
        for name in names:
            window = _launch_window(app, self.sp)
            self.titles[name] = window["title"]
            if settle:
                _wait_focused(self.sp, window)
        if settle:
            self.settle()

    def open_group(self, layout: str, *names: str) -> None:
        """Open the windows of a new "Tabbed" or "Stacked" group: the first window becomes
        one, and the next join it."""
        self.open(names[0])
        self.act(f"Layout{layout}Toggle")
        self.open(*names[1:])

    def state(self) -> Dict[str, dict]:
        """{name: what the compositor says of the window}, for windows still open."""
        by_title = {w["title"]: w for w in self.sp.eval(WINDOWS_JS)}
        return {n: by_title[t] for n, t in self.titles.items() if t in by_title}

    def frames(self) -> Dict[str, list]:
        return {name: w["rect"] for name, w in self.state().items()}

    def areas(self) -> List[list]:
        """The work area of each monitor, [x, y, width, height]."""
        return self.sp.eval(AREAS_JS)

    def focused(self) -> Optional[str]:
        return next((n for n, w in self.state().items() if w["focused"]), None)

    def front(self, *names: str) -> str:
        """The one of `names` in front of the others."""
        state = self.state()
        return max(names, key=lambda n: state[n]["depth"])

    def point_at(self, monitor: int) -> None:
        """Rest the pointer in the middle of a monitor, where new windows then open."""
        x, y, width, height = self.areas()[monitor]
        self.sp.simulate_mouse_move(x + width // 2, y + height // 2)

    def open_on(self, monitor: int, *names: str) -> None:
        self.point_at(monitor)
        self.open(*names)

    def js(self, name: str, code: str) -> None:
        """Run `code` in the shell with `win` as the Meta.Window called `name`."""
        self.sp.on_window({"title": self.titles[name]}, code)

    def focus(self, name: str) -> None:
        self.sp.activate_window(self.titles[name])
        self.settle()

    def close(self, name: str) -> None:
        self.js(name, "win.delete(global.display.get_current_time_roundtrip())")
        wait_for(lambda: name not in self.state(), message=f"{name} did not close")
        self.settle()

    def act(self, action: str, on: Optional[str] = None, **params) -> None:
        """Run a Forge command, on the focused window or on `on` after focusing it."""
        if on:
            self.focus(on)
        self.sp.invoke_forge_action({"name": action, **params})
        self.settle()

    def settle(self) -> None:
        """Wait until Forge has nothing pending and the frames have landed."""
        self.sp.wait_for_layout_landed()

    # --- Assertions ------------------------------------------------------------------------
    def layout(self, monitor: int = 0) -> str:
        """The arrangement of the windows shown on `monitor`."""
        rects = {
            n: w["rect"] for n, w in self.state().items() if w["shown"] and w["monitor"] == monitor
        }
        return arrangement(rects, self.space(), self.slack)

    def expect(self, *layouts: str) -> None:
        """Assert the arrangement of each monitor, from monitor 0 on, and that the windows
        reach all four edges of their work area."""
        self.settle()
        try:
            wait_for(lambda: [self.layout(m) for m in range(len(layouts))] == list(layouts))
        except WaitTimeoutError:
            pass
        assert [self.layout(m) for m in range(len(layouts))] == list(layouts), self.state()
        for monitor, layout in enumerate(layouts):
            if layout:
                self.expect_filled(monitor)

    def expect_filled(self, monitor: int) -> None:
        rects = [w["rect"] for w in self.state().values() if w["shown"] and w["monitor"] == monitor]
        x, y, width, height = self.areas()[monitor]
        left = min(r[0] for r in rects) - x
        right = x + width - max(r[0] + r[2] for r in rects)
        bottom = y + height - max(r[1] + r[3] for r in rects)
        assert all(abs(m - self.space()) <= self.slack for m in (left, right, bottom)), (
            f"monitor {monitor}: {rects}"
        )
        bars = self.sp.get_setting("stacked-tab-bar-height") * self.scale() * len(rects)
        top = min(r[1] for r in rects) - y - self.space()
        assert 0 <= top <= bars, f"monitor {monitor}: {rects}"

    def space(self) -> int:
        """Pixels Forge leaves between two tiles, and between a tile and the edge."""
        size, times = (
            self.sp.get_setting(key) for key in ("window-gap-size", "window-gap-size-increment")
        )
        return 2 * size * times * self.scale()

    def scale(self) -> int:
        """How many pixels GNOME Shell and its CSS count as one."""
        return int(
            self.sp.eval(
                "String(imports.gi.St.ThemeContext.get_for_stage(global.stage).scale_factor)"
            )
        )

    def expect_focus(self, name: Optional[str]) -> None:
        try:
            wait_for(lambda: self.focused() == name)
        except WaitTimeoutError:
            pass
        assert self.focused() == name


class Displays:
    """Arranges the monitors through Mutter's DisplayConfig, as GNOME Settings does.

    A monitor left out of apply() is off, which to the shell is the same as unplugged:
    it has one monitor less, and the windows there move to another."""

    def __init__(self, shell_proxy: ShellProxy, connection: Optional[Gio.DBusConnection] = None):
        self.sp = shell_proxy
        self._connection = connection or Gio.bus_get_sync(Gio.BusType.SESSION, None)

    def _call(self, method: str, args: Optional[GLib.Variant] = None):
        name, path = "org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig"
        return self._connection.call_sync(
            name, path, name, method, args, None, Gio.DBusCallFlags.NONE, 10000, None
        ).unpack()

    def names(self) -> List[str]:
        return sorted(m[0][0] for m in self._call("GetCurrentState")[1])

    def apply(self, *monitors: dict) -> None:
        """Set the monitors: each {"n": which one, "x", "y", "scale", "transform", "primary"}
        (all optional but "n"; the first is primary unless one says so). `transform` is
        Mutter's: 1 turns a landscape monitor to portrait."""
        serial, found, _logical, props = self._call("GetCurrentState")
        by_name = {m[0][0]: m for m in found}
        names = sorted(by_name)
        primary = next((m["n"] for m in monitors if m.get("primary")), monitors[0]["n"])
        logical = []
        for m in monitors:
            name = names[m["n"]]
            mode = by_name[name][1][0][0]
            logical.append(
                (
                    m.get("x", 0),
                    m.get("y", 0),
                    float(m.get("scale", 1)),
                    m.get("transform", 0),
                    m["n"] == primary,
                    [(name, mode, {})],
                )
            )
        temporary = 1
        # Physical pixels, which GNOME 51 no longer has by default
        physical = {"layout-mode": GLib.Variant("u", 2)}
        options = physical if props.get("supports-changing-layout-mode") else {}
        self._call(
            "ApplyMonitorsConfig",
            GLib.Variant("(uua(iiduba(ssa{sv}))a{sv})", (serial, temporary, logical, options)),
        )
        wanted = sorted((x, y, scale) for x, y, scale, *_rest in logical)
        wait_for(
            lambda: sorted((g[0], g[1], g[4]) for g in self.geometry()) == wanted,
            message=f"the shell did not take the monitors {wanted}",
        )
        self.sp.wait_for_forge_settled()

    def geometry(self) -> List[list]:
        """[x, y, width, height, scale] of each monitor, as the shell has them."""
        return self.sp.eval(
            "JSON.stringify(Array.from({length: global.display.get_n_monitors()}, (_, i) =>"
            " { const r = global.display.get_monitor_geometry(i);"
            " return [r.x, r.y, r.width, r.height, global.display.get_monitor_scale(i)]; }))"
        )

    def index_at(self, x: int, y: int) -> int:
        """The shell's index of the monitor whose top left corner is at (x, y)."""
        return [g[:2] for g in self.geometry()].index([x, y])

    def side_by_side(self) -> None:
        """How the two-monitor lanes start: two landscape monitors, the primary left."""
        self.apply({"n": 0}, {"n": 1, "x": 1920})


def off_slot_on_gnome_45(request, desk) -> None:
    """Expect the failure of forge-hml2: a window on the second monitor stays off its slot."""
    if desk.sp.get_shell_major_version() == 45:
        request.node.add_marker(
            pytest.mark.xfail(strict=True, raises=AssertionError, reason="forge-hml2")
        )
