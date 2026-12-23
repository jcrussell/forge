"""Which windows float (docs/user/rules.md): what a rule in rules.json matches, which rule
wins, and what a window floats for without one.

The windows stay open while rules.json changes, as when a user edits it and presses
Super+Shift+R. Each rule is judged by the layout on screen: beside a window that tiles
anyway, a window that tiles takes half of the work area and one that floats takes none.
"""

import subprocess
import sys

import pytest
from framework.constants import IS_WAYLAND, TEST_APP_PATH
from framework.geometry import as_rect, layout_fill_error
from framework.profile import forge_profile
from framework.wait import WaitTimeoutError, wait_for

RULES_WINDOW = TEST_APP_PATH.with_name("forge_rules_window.py")
APP = "Rules-App"
TITLE = "Alpha Report - Rules App"

FLOAT_APP = {"wmClass": APP, "mode": "float"}
TILE_APP = {"wmClass": APP, "mode": "tile"}


@pytest.fixture
def profile(shell_proxy, clean_workspace):
    yield from forge_profile(shell_proxy)


@pytest.fixture
def rules_window(shell_proxy, clean_workspace):
    """Open forge_rules_window.py windows; each returned object sends it commands."""
    opened = []

    def launch(wm_class=APP, title=TITLE, *args):
        window = _RulesWindow(shell_proxy, wm_class, title, args)
        opened.append(window)
        return window

    yield launch
    for window in opened:
        window.close()


class _RulesWindow:
    def __init__(self, shell_proxy, wm_class, title, args):
        self.shell = shell_proxy
        cmd = [sys.executable, str(RULES_WINDOW), "--class", wm_class, "--title", title, *args]
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, text=True)
        self.id = wait_for(
            lambda: self._find("w.get_pid() === %d ? w.get_id() : 0" % self.proc.pid),
            timeout=10,
            message=f"the window {title!r} did not open",
        )
        shell_proxy.wait_for_layout_landed()

    def _find(self, expression):
        return self.shell.eval(
            "global.display.list_all_windows().map((w) => %s).find(Boolean) ?? null" % expression
        )

    def get(self, method):
        """The result of a Meta.Window getter."""
        value = self.shell.eval(
            "JSON.stringify([global.display.list_all_windows()"
            ".find((w) => w.get_id() === %d).%s()])" % (self.id, method)
        )
        return value[0]

    def set(self, what, value):
        """Change the title or the class, and wait until the shell has it."""
        self.proc.stdin.write(f"{what} {value}\n")
        self.proc.stdin.flush()
        getter = {"title": "get_title", "class": "get_wm_class"}[what]
        wait_for(
            lambda: [self.get(getter) or ""],
            predicate=lambda now: now == [value],
            message=f"the window's {what} did not become {value!r}",
        )
        self.shell.wait_for_layout_landed()

    def activate(self):
        self.shell.eval(
            "global.display.list_all_windows().find((w) => w.get_id() === %d)"
            ".activate(global.display.get_current_time_roundtrip())" % self.id
        )
        wait_for(
            lambda: _focused_id(self.shell),
            predicate=lambda i: i == self.id,
            message="the window did not take focus",
        )
        self.shell.wait_for_forge_settled()

    def close(self):
        self.proc.kill()
        self.proc.wait(timeout=5)
        self.proc.stdin.close()


def _layout_error(shell_proxy, tiled, floating):
    """What is wrong with the screen if exactly the windows `tiled` (ids) tile."""
    rects = {w["id"]: as_rect(w["rect"]) for w in shell_proxy.get_windows()}
    missing = [i for i in [*tiled, *floating] if i not in rects]
    if missing:
        return f"windows {missing} are not open"
    area = as_rect(shell_proxy.get_workspace_rect())
    return layout_fill_error([rects[i] for i in tiled], area)


def _expect(shell_proxy, tiled, floating=()):
    """The windows `tiled` fill the work area between them; `floating` have no part in it."""
    shell_proxy.wait_for_layout_landed()
    ids = [[w["id"] if isinstance(w, dict) else w.id for w in ws] for ws in (tiled, floating)]
    try:
        wait_for(lambda: _layout_error(shell_proxy, *ids), predicate=lambda e: e is None, timeout=2)
        return None
    except WaitTimeoutError as e:
        return str(e)


def _check_rules(profile, anchor, window, cases):
    """For each (name, rules, "float" or "tile"): put the window in the other state with a
    plain class rule, apply the rules, and look at it."""
    shell, wrong = profile.shell, []
    for name, rules, expected in cases:
        for step, overrides, state in (
            ("before", [TILE_APP] if expected == "float" else [FLOAT_APP], None),
            ("after", rules, expected),
        ):
            state = state or ("tile" if expected == "float" else "float")
            profile.write("rules.json", {"overrides": overrides})
            profile.reload()
            error = (
                _expect(shell, [anchor, window])
                if state == "tile"
                else _expect(shell, [anchor], [window])
            )
            if error:
                wrong.append(f"{name} ({step}): should {state}: {error}")
                break
    assert not wrong, "\n".join(wrong)


class TestReloadOnOpenWindows:
    @pytest.mark.parametrize("told_by", ["shortcut", "preferences"])
    def test_position_focus_and_stacking(self, profile, two_windows, rules_window, told_by):
        """A window a new rule floats keeps its frame, above the tiles that take its space,
        and the focus stays where it was. Without the rule it is back in its place."""
        shell = profile.shell
        window = rules_window()
        shell.activate_window(two_windows[0]["title"])
        shell.wait_for_layout_landed()
        before = _rects(shell)

        def apply(overrides):
            profile.write("rules.json", {"overrides": overrides})
            if told_by == "shortcut":
                profile.reload()
            else:  # what the Windows page does after it saved
                key = "window-overrides-reload-trigger"
                profile.set(key, "u", profile.get(key) + 1)

        apply([FLOAT_APP])
        assert not _expect(shell, two_windows, [window])
        assert _rects(shell)[window.id] == before[window.id]
        assert _focused_id(shell) == two_windows[0]["id"]
        stack = shell.eval(
            "JSON.stringify(global.display.sort_windows_by_stacking("
            "global.display.list_all_windows()).map((w) => w.get_id()))"
        )
        assert stack.index(window.id) == max(stack.index(i) for i in before), stack

        apply([])
        assert not _expect(shell, [*two_windows, window])
        assert _rects(shell) == before
        assert _focused_id(shell) == two_windows[0]["id"]


def _focused_id(shell_proxy):
    return shell_proxy.eval("global.display.get_focus_window()?.get_id() ?? 0")


class TestWindowChangesAfterOpening:
    def test_title_change_is_seen_at_the_next_render(self, profile, test_window, rules_window):
        """A title rule follows the window's title."""
        shell = profile.shell
        profile.write("rules.json", {"overrides": [{"wmTitle": "Splash", "mode": "float"}]})
        profile.reload()
        window = rules_window()
        assert not _expect(shell, [test_window, window])

        window.set("title", "Splash screen")
        shell.request_render()
        assert not _expect(shell, [test_window], [window])

        window.set("title", TITLE)
        shell.request_render()
        assert not _expect(shell, [test_window, window])

    def test_class_change_applies_at_once(self, profile, test_window, rules_window):
        """An app that reports its class late, or changes it, gets the rules of the new one
        with nothing else happening."""
        shell = profile.shell
        profile.write("rules.json", {"overrides": [FLOAT_APP]})
        profile.reload()
        window = rules_window("Rules-Early")
        assert not _expect(shell, [test_window, window])

        window.set("class", APP)
        assert not _expect(shell, [test_window], [window])

        window.set("class", "Rules-Early")
        assert not _expect(shell, [test_window, window])

    def test_brief_loss_of_the_title_keeps_the_layout(self, profile, test_window, rules_window):
        """A window floats while it has no title. When the title is back it tiles where it
        was, and the sizes the user gave the windows are kept."""
        shell = profile.shell
        window = rules_window()
        window.activate()
        shell.invoke_forge_action({"name": "WindowResizeLeft", "amount": 200})
        shell.wait_for_layout_landed()
        assert not _expect(shell, [test_window, window])
        before = _rects(shell)
        assert before[window.id][2] > before[test_window["id"]][2] + 200, (
            f"precondition: the resize did not make the window wider: {before}"
        )

        window.set("title", "")
        shell.request_render()
        assert not _expect(shell, [test_window], [window])

        window.set("title", TITLE)
        shell.request_render()
        assert not _expect(shell, [test_window, window])
        assert _rects(shell) == before


def _rects(shell_proxy):
    return {w["id"]: as_rect(w["rect"]) for w in shell_proxy.get_windows()}


class TestFloatsByType:
    def test_fixed_size_window(self, profile, test_window, launch_window):
        """A window that cannot be resized floats at its own size and centred by nobody but
        Mutter; a class tile rule gives it a slot (Bug #294)."""
        shell = profile.shell
        fixed = launch_window("forge-test-fixed")
        assert not _expect(shell, [test_window], [fixed])
        opened = _rects(shell)[fixed["id"]]
        tile = _rects(shell)[test_window["id"]]

        rule = {"wmClass": "forge-test-fixed", "mode": "tile"}
        profile.write("rules.json", {"overrides": [rule]})
        profile.reload()
        rects = _rects(shell)
        assert rects[test_window["id"]][2] < tile[2] * 0.6, "the fixed window got no slot"
        assert rects[fixed["id"]][2:] == opened[2:], "a fixed-size window was resized"

        profile.path("rules.json").unlink()
        profile.reload()
        assert not _expect(shell, [test_window], [fixed])

    @pytest.mark.skipif(IS_WAYLAND, reason="Wayland has no window types")
    @pytest.mark.parametrize("kind", ["utility", "splash", "dialog"])
    def test_x11_types_stay_out_of_the_layout(self, profile, test_window, rules_window, kind):
        """A utility, splash or dialog window keeps its size over the untouched tiles, and a
        class tile rule does not tile it."""
        shell = profile.shell
        tile = _rects(shell)[test_window["id"]]
        window = rules_window(APP, TITLE, "--type", kind, "--size", "500x400")
        names = shell.eval(
            "JSON.stringify(Object.keys(Meta.WindowType).filter((k) => Meta.WindowType[k] === %d))"
            % window.get("get_window_type")
        )
        assert [n.lower() for n in names if n.lower().startswith(kind[:4])], (
            f"precondition: Mutter made the {kind} window a {names}"
        )

        def check(when):
            shell.wait_for_layout_landed()
            rects = _rects(shell)
            assert rects[test_window["id"]] == tile, f"{when}: the tile moved"
            assert rects[window.id][2:] == size, f"{when}: the window was resized"

        size = _rects(shell)[window.id][2:]
        assert size[0] < tile[2] * 0.6, f"the {kind} window was tiled: {size}"
        check("opened")
        profile.write("rules.json", {"overrides": [TILE_APP]})
        profile.reload()
        check("with a class tile rule")
        shell.invoke_forge_action({"name": "LayoutToggle"})
        check("after a layout change")
