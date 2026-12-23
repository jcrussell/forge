"""What is on screen, read in one go, for the pointer and focus tests.

Everything here comes from Mutter and the actors on the stage: windows, their stacking
and focus, and what Forge draws (title bars, focus borders, drop preview), found by
style class. Nothing is asked of Forge itself.
"""

import json
import os
import signal
import time
from contextlib import contextmanager

from framework.wait import WaitTimeoutError, wait_for

_LOOK = r"""
(() => {
  const St = imports.gi.St;
  const box = (r) => [r.x, r.y, r.width, r.height].map(Math.round);
  const classes = (a) => (a.get_style_class_name?.() ?? '').split(/\s+/).filter(Boolean);
  const active = global.workspace_manager.get_active_workspace();
  const wins = active.list_windows().filter((w) => !w.is_override_redirect());
  const windows = {};
  for (const w of wins) {
    windows[w.title] = {
      rect: box(w.get_frame_rect()),
      minimized: w.minimized,
      fullscreen: w.is_fullscreen(),
      above: w.is_above(),
      onscreen: !!w.get_compositor_private()?.mapped,
    };
  }
  const drawn = global.window_group.get_children().filter((a) => a instanceof St.Widget && a.mapped);
  const color = (a) => {
    const c = a.get_theme_node().get_background_color();
    return [c.red, c.green, c.blue, c.alpha];
  };
  const place = (a) => {
    const [x, y] = a.get_transformed_position();
    return box({x, y, width: a.width, height: a.height});
  };
  const bars = drawn
    .filter((a) => a instanceof St.BoxLayout && a.get_style_class_name() === 'window-tabbed-bg')
    .map((bar) => ({
      rect: place(bar),
      above: global.window_group.get_children().slice(
        global.window_group.get_children().indexOf(bar)).map((a) => a.meta_window?.title).filter(Boolean),
      tabs: bar.get_children().filter((t) => t.visible).map((t) => ({
        title: t.get_child_at_index(1).label,
        active: classes(t).includes('window-tabbed-tab-active'),
        color: color(t),
        rect: place(t),
        parts: t.get_children().map(place),
        close: t.get_children().some((c) => classes(c).includes('window-tabbed-tab-close')),
      })),
    }));
  const styled = (test) => drawn.filter((a) => !(a instanceof St.BoxLayout) && classes(a).some(test))
    .map((a) => ({cls: classes(a), rect: place(a)}));
  return JSON.stringify({
    focus: global.display.get_focus_window()?.title ?? null,
    pointer: global.get_pointer().slice(0, 2),
    windows,
    stack: global.display.sort_windows_by_stacking(wins).map((w) => w.title),
    bars,
    borders: styled((c) => /^window-(tiled|tabbed|stacked|floated)-border$/.test(c)),
    splits: styled((c) => c === 'window-split-border'),
    previews: styled((c) => c.startsWith('window-tilepreview')),
  });
})()
"""


class Desk:
    """What a user sees on the active workspace, and the ways to act on it."""

    def __init__(self, shell_proxy):
        self.sp = shell_proxy

    # --- reading ---

    def look(self) -> dict:
        return self.sp.eval(_LOOK)

    def rect(self, window) -> tuple:
        return tuple(self.look()["windows"][window["title"]]["rect"])

    def rects(self, *windows) -> list:
        seen = self.look()["windows"]
        return [tuple(seen[w["title"]]["rect"]) for w in windows]

    def settle(self) -> None:
        self.sp.wait_for_layout_landed()

    def tabs(self) -> list:
        """The titles on each title bar on screen."""
        return [[t["title"] for t in bar["tabs"]] for bar in self.look()["bars"]]

    # --- acting ---

    def command(self, name, **args) -> None:
        self.sp.invoke_forge_action({"name": name, **args})

    def activate(self, window) -> None:
        self.sp.activate_window(window["title"])
        self.sp.wait_for_forge_settled()

    def point(self, window, fx=0.5, fy=0.5) -> tuple:
        """A point of `window`, as fractions of its width and height."""
        x, y, width, height = self.rect(window)
        return x + int(width * fx), y + int(height * fy)

    def move_pointer(self, x, y) -> None:
        self.sp.simulate_mouse_move(x, y)
        wait_for(
            lambda: self.look()["pointer"],
            predicate=lambda p: abs(p[0] - x) <= 1 and abs(p[1] - y) <= 1,
            interval=0.02,
            message=f"the pointer did not arrive at {(x, y)}",
        )

    def click(self, x, y, button=1) -> None:
        """Click as a user does: the pointer is there before the button goes down."""
        self.move_pointer(x, y)
        self.sp.simulate_mouse_button(button, True)
        self.sp.simulate_mouse_button(button, False)

    def hover(self, window, fx=0.5, fy=0.5) -> None:
        self.move_pointer(*self.point(window, fx, fy))

    def signal(self, window, sig) -> None:
        """Send `sig` to the app of `window` (apps/forge_test_window.py)."""
        os.kill(window["pid"], sig)

    def open_dialog(self, window) -> dict:
        """Open the dialog of `window` and wait until it is listed and settled."""
        dialog = {"title": f"{window['title']} (dialog)", "pid": window["pid"]}
        self.signal(window, signal.SIGUSR1)
        wait_for(lambda: dialog["title"] in self.look()["windows"], message="no dialog appeared")
        self.settle()
        return dialog

    def close(self, *windows) -> None:
        """Close windows as their close button does, and wait until they are gone."""
        for window in windows:
            self.sp.on_window(window, "win.delete(global.get_current_time())")
        self.wait_gone(*windows)

    def wait_gone(self, *windows) -> None:
        titles = {w["title"] for w in windows}
        wait_for(
            lambda: titles & set(self.look()["windows"]),
            predicate=lambda left: not left,
            message="the windows did not close",
        )
        self.settle()

    # --- expectations ---

    def focus_errors(self, window) -> list:
        """What is not as it should be when `window` has the focus: it is not covered, it
        alone has a focus border, and its tab is the active one of its title bar."""
        seen = self.look()
        title = window["title"]
        if seen["focus"] != title:
            return [f"focus is on {seen['focus']}, not on {title}"]
        errors = []
        rect = seen["windows"][title]["rect"]
        for other in seen["stack"][seen["stack"].index(title) + 1 :]:
            o = seen["windows"][other]
            if o["onscreen"] and _overlap(rect, o["rect"]) and not o["above"]:
                errors.append(f"{other} covers it")
        if len(seen["borders"]) != 1 or not _around(seen["borders"][0]["rect"], rect):
            errors.append(f"focus borders {seen['borders']} around {rect}")
        for split in seen["splits"]:
            if _overlap(split["rect"], rect) == 0:
                errors.append(f"split border {split} not at {rect}")
        for bar in seen["bars"]:
            titles = [t["title"] for t in bar["tabs"]]
            if title in titles:
                active = [t["title"] for t in bar["tabs"] if t["active"]]
                if active != [title]:
                    errors.append(f"active tabs {active}")
                # A tab without a close button is a split's: its window has a split's border
                in_split = not all(t["close"] for t in bar["tabs"] if t["title"] == title)
                if in_split or not seen["borders"]:
                    continue
                if not {"window-tabbed-border", "window-stacked-border"} & set(
                    seen["borders"][0]["cls"]
                ):
                    errors.append(f"border {seen['borders'][0]['cls']} on a tab")
        return errors

    def expect_focus(self, window, message="") -> None:
        """Wait until `window` has the focus, on top, with the border and its tab lit."""
        try:
            wait_for(
                lambda: self.focus_errors(window),
                predicate=lambda errors: not errors,
                timeout=3,
                message=f"{message or window['title']} is not focused",
            )
        except WaitTimeoutError as e:
            raise AssertionError(f"{e}\n{json.dumps(self.look())}") from None
        self.sp.wait_for_forge_settled()
        assert self.focus_errors(window) == [], message

    def stays(self, read, seconds=0.4):
        """Assert that read() does not change for `seconds` after Forge has settled."""
        before = read()
        self.sp.wait_for_forge_settled()
        end = time.time() + seconds
        while time.time() < end:
            now = read()
            assert now == before, f"changed from {before} to {now}"
            time.sleep(0.03)
        return before


def _overlap(a, b) -> int:
    w = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    h = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    return w * h if w > 0 and h > 0 else 0


def _around(border, rect, most=8) -> bool:
    """Whether `border` is `rect` grown by the same few pixels on each side."""
    grown = rect[0] - border[0]
    return 0 <= grown <= most and list(border) == [
        rect[0] - grown,
        rect[1] - grown,
        rect[2] + 2 * grown,
        rect[3] + 2 * grown,
    ]


@contextmanager
def overview(shell_proxy):
    """Show the overview for the block. The test session hides it as soon as it shows
    (start-user-session.sh), so that is off meanwhile."""

    def wait(visible):
        wait_for(
            lambda: shell_proxy.eval(
                "JSON.stringify([Main.overview.visible, Main.overview.animationInProgress])"
            ),
            predicate=lambda state: state == [visible, False],
            message=f"the overview did not become {visible}",
        )

    kept = "globalThis._forgeNoOverview"
    shell_proxy.eval(f"if ({kept}) Main.overview.disconnect({kept})")
    try:
        shell_proxy.eval("Main.overview.show()")
        wait(True)
        yield
    finally:
        shell_proxy.eval("Main.overview.hide()")
        wait(False)
        shell_proxy.eval(
            f"if ({kept}) {kept} = Main.overview.connect('showing', () => Main.overview.hide())"
        )


@contextmanager
def animations_on(shell_proxy):
    """Animations as a user has them: the shell turns them off on the software renderer
    of the test session."""
    js = "imports.gi.St.Settings.get()"
    key = "imports.gi.Gio.Settings.new('org.gnome.desktop.interface')"
    was = shell_proxy.eval(f"{key}.get_boolean('enable-animations')")
    shell_proxy.eval(f"{key}.set_boolean('enable-animations', true)")
    uninhibited = shell_proxy.eval(f"{js}.enable_animations") not in (True, "true")
    if uninhibited:
        shell_proxy.eval(f"{js}.uninhibit_animations()")
    try:
        wait_for(
            lambda: shell_proxy.eval(f"{js}.enable_animations") in (True, "true"),
            message="animations did not turn on",
        )
        yield
    finally:
        if uninhibited:
            shell_proxy.eval(f"{js}.inhibit_animations()")
        shell_proxy.eval(
            f"{key}.set_boolean('enable-animations', {str(was in (True, 'true')).lower()})"
        )
