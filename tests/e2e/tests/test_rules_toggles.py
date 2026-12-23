"""Super+C and Super+Shift+C (docs/user/rules.md, layouts.md § Floating): what a press does to
the windows on screen, and the rule it leaves in rules.json for later windows and logins."""

import json

import pytest
from framework.geometry import as_rect, layout_fill_error
from framework.input_simulator import DEFAULT_FLOAT_LAYOUT
from framework.profile import FORGE, forge_profile
from framework.wait import wait_for, wait_for_layout

FLOAT_WINDOW = {"name": "FloatToggle", **DEFAULT_FLOAT_LAYOUT}
FLOAT_APP = {"name": "FloatClassToggle", **DEFAULT_FLOAT_LAYOUT}
CLASS = "forge-test-window"
OTHER = "forge-test-window-b"


@pytest.fixture
def profile(shell_proxy, clean_workspace):
    yield from forge_profile(shell_proxy)


def _rects(shell_proxy):
    return {w["title"]: as_rect(w["rect"]) for w in shell_proxy.get_windows()}


def _press(shell_proxy, action, window):
    shell_proxy.activate_window(window["title"])
    shell_proxy.wait_for_forge_settled()
    shell_proxy.invoke_forge_action(action)
    shell_proxy.wait_for_layout_landed()


def _assert_tiled(shell_proxy, tiled):
    """The windows `tiled`, and no others, fill the work area."""
    shell_proxy.wait_for_layout_landed()
    rects = _rects(shell_proxy)
    error = layout_fill_error(
        [rects[w["title"]] for w in tiled], as_rect(shell_proxy.get_workspace_rect())
    )
    assert error is None, f"{[w['title'] for w in tiled]} should tile: {error}; {rects}"


def _focused(shell_proxy):
    return shell_proxy.eval("global.display.get_focus_window()?.get_title() ?? ''")


def _stack(shell_proxy):
    """Window titles from the bottom of the stack up."""
    return shell_proxy.eval(
        "JSON.stringify(global.display.sort_windows_by_stacking("
        "global.workspace_manager.get_active_workspace().list_windows())"
        ".map((w) => w.get_title()))"
    )


def _tabs_on_screen(shell_proxy, window):
    """The titles of the tabs in the bar above `window`'s group, from left to right."""
    return shell_proxy.eval(
        "(() => { const { internals } = globalThis._forgeTestBridge, wm = %s.extWm;"
        " const win = global.display.list_all_windows().find((w) => w.get_title() === %s);"
        " const tabs = wm.findNodeWindow(win).parentNode.childNodes"
        " .map((n) => ({ tab: internals.tabOf(wm.tree, n), title: n.nodeValue.get_title() }))"
        " .filter(({ tab }) => tab?.is_mapped());"
        " const x = ({ tab }) => tab.get_transformed_position()[0];"
        " return JSON.stringify(tabs.sort((a, b) => x(a) - x(b)).map((t) => t.title)); })()"
        % (FORGE, json.dumps(window["title"]))
    )


def _user_rules(profile):
    """The user's side of rules.json, without the docs link."""
    if not profile.path("rules.json").exists():
        return {}
    rules = profile.json("rules.json")
    rules.pop("$comment", None)
    return rules


class TestOneWindow:
    def test_press_and_press_again(self, profile, three_windows):
        """The middle tile floats centred at 65% x 75%, on top and focused, while its
        neighbours share its space; the second press puts everything back where it was."""
        shell = profile.shell
        before = _rects(shell)
        left, middle, right = sorted(three_windows, key=lambda w: before[w["title"]][0])
        area = as_rect(shell.get_workspace_rect())

        _press(shell, FLOAT_WINDOW, middle)

        _assert_tiled(shell, [left, right])
        x, y, w, h = _rects(shell)[middle["title"]]
        assert abs(w - area[2] * 0.65) <= 2 and abs(h - area[3] * 0.75) <= 2, (w, h)
        assert abs(x + w / 2 - (area[0] + area[2] / 2)) <= 2, (x, w)
        assert abs(y + h / 2 - (area[1] + area[3] / 2)) <= 2, (y, h)
        assert _focused(shell) == middle["title"]
        assert _stack(shell)[-1] == middle["title"]

        _press(shell, FLOAT_WINDOW, middle)

        assert _rects(shell) == before
        assert _focused(shell) == middle["title"]
        assert _user_rules(profile).get("overrides", []) == [], "a rule was left behind"

    def test_a_tab_floats_out_of_its_group_and_back(self, profile, test_window, launch_window):
        """The group keeps its place with one tab less and shows another tab under the float;
        the second press puts the tab back in its place, shown and focused."""
        shell = profile.shell
        shell.activate_window(test_window["title"])
        shell.invoke_forge_action({"name": "LayoutTabbedToggle"})
        wait_for_layout(shell, "TABBED")
        windows = [test_window, launch_window(), launch_window()]
        first, middle, last = windows
        shell.wait_for_layout_landed()
        group = _rects(shell)[first["title"]]
        titles = [w["title"] for w in windows]
        assert all(r == group for r in _rects(shell).values()), "precondition: not one group"
        assert _tabs_on_screen(shell, first) == titles

        _press(shell, FLOAT_WINDOW, middle)
        rects = _rects(shell)
        assert rects[first["title"]] == rects[last["title"]] == group
        assert rects[middle["title"]][2] < group[2] * 0.7
        assert _tabs_on_screen(shell, first) == [first["title"], last["title"]]
        assert _focused(shell) == _stack(shell)[-1] == middle["title"]

        _press(shell, FLOAT_WINDOW, middle)
        assert all(r == group for r in _rects(shell).values())
        assert _tabs_on_screen(shell, first) == titles
        assert _focused(shell) == _stack(shell)[-1] == middle["title"]

    def test_rule_is_for_that_window_only_and_ends_with_it(
        self, profile, two_windows, launch_window
    ):
        """The other window of the app and a new one tile. The rule carries the window's id
        and goes when the window closes."""
        shell = profile.shell
        first, second = two_windows
        _press(shell, FLOAT_WINDOW, first)
        (rule,) = _user_rules(profile)["overrides"]
        assert rule == {"wmClass": CLASS, "wmId": first["id"], "mode": "float"}

        third = launch_window()
        _assert_tiled(shell, [second, third])

        shell.activate_window(first["title"])
        shell.close_focused_window()
        wait_for(
            lambda: _user_rules(profile)["overrides"],
            predicate=lambda rules: rules == [],
            message="the closed window's rule stayed in rules.json",
        )
        _assert_tiled(shell, [second, third])


class TestTheApp:
    def test_lasts_for_new_windows_and_logins(self, profile, two_windows, launch_window):
        """Every window of the app floats, also one opened later and after a restart, and the
        rule names the class alone. Pressing again tiles them all and leaves no rule."""
        shell = profile.shell
        first, second = two_windows
        other = launch_window(OTHER)

        _press(shell, FLOAT_APP, first)
        _assert_tiled(shell, [other])
        assert _user_rules(profile) == {"overrides": [{"wmClass": CLASS, "mode": "float"}]}

        profile.restart()
        third = launch_window()
        _assert_tiled(shell, [other])

        _press(shell, FLOAT_APP, third)
        _assert_tiled(shell, [first, second, other, third])
        assert _user_rules(profile) == {"overrides": []}

    def test_on_a_dialog_writes_a_rule_for_the_dialog(self, profile, launch_window):
        """No rule for the app tiles its dialogs, so the press tiles just this one."""
        shell = profile.shell
        window = launch_window(OTHER, ["--dialog", "--modeless"])
        dialog = {"title": f"{window['title']} (dialog)"}
        wait_for(lambda: dialog["title"] in _rects(shell), message="the dialog did not open")
        _assert_tiled(shell, [window])

        _press(shell, FLOAT_APP, dialog)
        _assert_tiled(shell, [window, dialog])
        (rule,) = _user_rules(profile)["overrides"]
        dialog_id = next(w["id"] for w in shell.get_windows() if w["title"] == dialog["title"])
        assert rule == {"wmClass": OTHER, "wmId": dialog_id, "mode": "tile"}

        _press(shell, FLOAT_APP, dialog)
        _assert_tiled(shell, [window])
