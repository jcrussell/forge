"""Where a window that takes keyboard focus ends up in Mutter's stack.

A focused tile must end above every window it can share pixels with: the other
tiles, a desktop-icons window (forge-ext/forge#416), a float raised over it, and
the hidden members of its tabbed or stacked group. Each test first puts the window
it is about to focus under the others, and reads the stack once Forge has settled.
"""

import json
import time

import pytest
from framework.wait import wait_for, wait_for_layout

FLOAT_TOGGLE = {
    "name": "FloatToggle",
    "mode": "float",
    "x": "center",
    "y": "center",
    "width": 0.4,
    "height": 0.4,
}

# Longer than anything Forge does after a focus change, whether or not the
# bridge reports it as pending.
SETTLE_SECONDS = 0.6

# The windows of the workspace by title, bottom to top.
_STACK = r"""
(() => {
  const wins = global.workspace_manager.get_active_workspace().list_windows();
  const focus = global.display.get_focus_window();
  return JSON.stringify({
    focus: focus && focus.title,
    stack: global.display.sort_windows_by_stacking(wins).map((w) => w.title),
    above: wins.filter((w) => w.is_above()).map((w) => w.title),
  });
})()
"""

_ON_WINDOW = r"""
(() => {
  const win = global.workspace_manager.get_active_workspace().list_windows()
    .find((w) => w.title === %s);
  if (!win) return JSON.stringify({err: 'no such window'});
  %s
  return JSON.stringify({ok: true});
})()
"""


def _on_window(shell_proxy, window, js):
    result = shell_proxy.eval(_ON_WINDOW % (json.dumps(window["title"]), js))
    assert result == {"ok": True}, result


def _focus(shell_proxy, direction):
    shell_proxy.invoke_forge_action({"name": "Focus", "direction": direction})


def _settled(shell_proxy):
    shell_proxy.wait_for_forge_settled()
    time.sleep(SETTLE_SECONDS)
    shell_proxy.wait_for_forge_settled()
    return shell_proxy.eval(_STACK)


def _activate(shell_proxy, window):
    shell_proxy.activate_window(window["title"])
    _settled(shell_proxy)


def _raise(shell_proxy, *windows):
    """Raise windows in order without focusing them; the last ends on top."""
    for window in windows:
        _on_window(shell_proxy, window, "win.raise();")
    stack = shell_proxy.eval(_STACK)["stack"]
    assert stack[-1] == windows[-1]["title"], f"precondition: the raise took no effect: {stack}"


def _assert_focused_on_top(state, window):
    assert state["focus"] == window["title"], state
    assert state["stack"][-1] == window["title"], f"the focused window is covered: {state}"
    assert state["above"] == [], f"a window is left always-on-top: {state}"


@pytest.fixture
def tiles(restore_settings, launch_window):
    """Three tiles side by side, left to right."""
    restore_settings.set("auto-split-enabled", False)
    restore_settings.set_float_always_on_top(False)
    return launch_window.many(3)


class TestFocusStacking:
    def test_focused_tile_ends_above_the_other_tiles(self, shell_proxy, tiles):
        left, middle, right = tiles
        _activate(shell_proxy, left)
        _raise(shell_proxy, right, left)

        _focus(shell_proxy, "Right")
        _assert_focused_on_top(_settled(shell_proxy), middle)

        _focus(shell_proxy, "Right")
        _assert_focused_on_top(_settled(shell_proxy), right)

    def test_focused_tile_ends_above_a_float_covering_it(self, shell_proxy, tiles):
        left, middle, right = tiles
        _activate(shell_proxy, right)
        shell_proxy.invoke_forge_action(FLOAT_TOGGLE)
        _settled(shell_proxy)
        _activate(shell_proxy, left)
        _on_window(
            shell_proxy, right, "win.move_resize_frame(true, 0, 0, global.screen_width, 600);"
        )
        _settled(shell_proxy)
        _raise(shell_proxy, right)

        _focus(shell_proxy, "Right")
        _assert_focused_on_top(_settled(shell_proxy), middle)

    def test_focused_tile_ends_above_the_desktop_window(self, shell_proxy, tiles):
        if shell_proxy.get_shell_major_version() < 49:
            pytest.skip("Meta.Window.set_type is GNOME 49+")
        left, middle, desktop = tiles
        _activate(shell_proxy, left)
        _on_window(
            shell_proxy,
            desktop,
            "win.set_type(imports.gi.Meta.WindowType.DESKTOP);"
            "win.move_resize_frame(true, 0, 0, global.screen_width, global.screen_height);"
            "win.raise();",
        )
        _settled(shell_proxy)

        _focus(shell_proxy, "Right")
        state = _settled(shell_proxy)
        _assert_focused_on_top(state, middle)
        assert state["stack"][0] == desktop["title"], state

    def test_focus_into_a_group_shows_the_focused_member(
        self, shell_proxy, restore_settings, tiles
    ):
        restore_settings.set("tabbed-tiling-mode-enabled", True)
        left, middle, right = tiles
        # The right tile becomes a group and the middle one joins it.
        _activate(shell_proxy, right)
        shell_proxy.invoke_forge_action({"name": "LayoutTabbedToggle"})
        wait_for_layout(shell_proxy, "TABBED")
        _activate(shell_proxy, middle)
        shell_proxy.invoke_forge_action({"name": "Move", "direction": "Right"})
        shell_proxy.wait_for_layout_landed()
        _activate(shell_proxy, middle)
        group = wait_for(
            lambda: shell_proxy.eval(_GROUP % json.dumps("TABBED")),
            predicate=lambda titles: len(titles) == 2,
            timeout=3,
            message="the two windows never shared a group",
        )
        assert set(group) == {middle["title"], right["title"]}, group
        _activate(shell_proxy, left)
        _raise(shell_proxy, middle, right)

        # Focus enters at the member the group shows, the last one focused.
        _focus(shell_proxy, "Right")
        _assert_focused_on_top(_settled(shell_proxy), middle)

    def test_focus_there_and_back_in_a_burst_ends_on_top(self, shell_proxy, tiles):
        """Right, left, right before any work Forge defers after a focus change has run."""
        left, middle, _right = tiles
        _activate(shell_proxy, left)

        result = shell_proxy.eval(_BURST)
        assert result == {"ok": True}, result
        _assert_focused_on_top(_settled(shell_proxy), middle)


_GROUP = r"""
(() => {
  const wm = Main.extensionManager.lookup('forge@jcrussell.github.io').stateObj.extWm;
  const con = wm.tree.getNodeByLayout(%s)[0];
  return JSON.stringify(con ? con.getNodeByType('WINDOW').map((n) => n.nodeValue.title) : []);
})()
"""

_BURST = r"""
(() => {
  const wm = Main.extensionManager.lookup('forge@jcrussell.github.io').stateObj.extWm;
  for (const direction of ['Right', 'Left', 'Right']) wm.command({name: 'Focus', direction});
  return JSON.stringify({ok: true});
})()
"""
