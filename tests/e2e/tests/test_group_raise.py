"""What a render raises in a tabbed group, on Mutter's own stacking order.

After the layout a render raises the window a tabbed or stacked group shows when
another member is stacked above it (Tree._raiseShownMember). What a raise does
is Mutter's: it takes a window's dialogs along, and its layers hold. The unit
tests model that (modelMutter.js); these read the real stack.
"""

import json
import os
import signal

import pytest
from framework.constants import FORGE_UUID
from framework.wait import wait_for, wait_for_layout

_PRELUDE = (
    "const tree = Main.extensionManager.lookup(%s).stateObj.extWm.tree;" % json.dumps(FORGE_UUID)
    + r"""
  const titled = (title) => global.get_window_actors().map((a) => a.meta_window)
    .find((w) => w.get_title() === title);
"""
)


def _js(shell_proxy, body, *args):
    """Evaluate the function body `body` with `args`, `tree` and `titled(title)`."""
    call = ", ".join(json.dumps(a) for a in args)
    return shell_proxy.eval(f"((...args) => {{{_PRELUDE}{body}}})({call})")


def _stack(shell_proxy, titles):
    """`titles` in Mutter's stacking order, bottom first."""
    return _js(
        shell_proxy,
        "return JSON.stringify(global.display.sort_windows_by_stacking(args[0].map(titled))"
        ".map((w) => w.get_title()));",
        titles,
    )


def _group(shell_proxy):
    """The titles of the tiles of the only tabbed group, and of the window it shows."""
    return _js(
        shell_proxy,
        """
        const [group] = tree.getNodeByLayout('TABBED');
        const title = (n) => n.nodeValue.get_title();
        return JSON.stringify({tiles: tree.visibleTiles(group).map(title).sort(),
          shown: title(tree.shownWindow(group))});""",
    )


def _raised_by_a_render(shell_proxy):
    """The titles of the windows one render raises."""
    return _js(
        shell_proxy,
        """
        const raised = [];
        const ids = global.get_window_actors().map(({meta_window: w}) =>
          [w, w.connect('raised', () => raised.push(w.get_title()))]);
        tree.render('e2e');
        ids.forEach(([w, id]) => w.disconnect(id));
        return JSON.stringify(raised);""",
    )


@pytest.fixture
def tabbed_mode(restore_settings):
    restore_settings.set_tabbed_tiling_mode_enabled(True)


def _tab(shell_proxy, title):
    """Put the window `title` in a tabbed group; windows opened next join it."""
    shell_proxy.activate_window(title)
    shell_proxy.invoke_forge_action({"name": "LayoutTabbedToggle"})
    wait_for_layout(shell_proxy, "TABBED")
    shell_proxy.wait_for_forge_settled()


def _tile_into_group(shell_proxy, title):
    """Tile the float `title`, a child of the group already, with the float toggle."""
    shell_proxy.activate_window(title)
    shell_proxy.invoke_forge_action({"name": "FloatToggle"})
    shell_proxy.wait_for_forge_settled()
    assert title in _group(shell_proxy)["tiles"], "precondition: not a tile of the group"


def _open_dialog(shell_proxy, window):
    """Open the dialog of `window`."""
    title = f"{window['title']} (dialog)"
    os.kill(window["pid"], signal.SIGUSR1)
    wait_for(
        lambda: _js(shell_proxy, "return !!titled(args[0]);", title), message="no dialog appeared"
    )
    shell_proxy.wait_for_forge_settled()
    return title


class TestRaiseAgainstMutter:
    """forge-305e: a render's raise takes the stacking Mutter enforces into account."""

    def test_dialog_of_a_window_outside_the_group_stays_behind_the_shown_tab(
        self, shell_proxy, tabbed_mode, two_windows
    ):
        parent, shown = two_windows
        _tab(shell_proxy, shown["title"])
        dialog = _open_dialog(shell_proxy, parent)
        _tile_into_group(shell_proxy, dialog)
        shell_proxy.activate_window(shown["title"])
        shell_proxy.wait_for_forge_settled()
        assert _group(shell_proxy) == {
            "tiles": sorted([dialog, shown["title"]]),
            "shown": shown["title"],
        }

        # Raising the parent, as a click on it does, takes its dialog over the shown tab
        titles = [parent["title"], shown["title"], dialog]
        _js(shell_proxy, "titled(args[0]).raise();", parent["title"])
        assert _stack(shell_proxy, titles) == [shown["title"], parent["title"], dialog]

        _raised_by_a_render(shell_proxy)
        assert _stack(shell_proxy, titles) == [parent["title"], dialog, shown["title"]], (
            "the hidden dialog covers the shown tab"
        )
        assert _raised_by_a_render(shell_proxy) == []

    @pytest.mark.parametrize("kept_by", ["parent", "layer"])
    def test_render_raises_nothing_under_a_member_mutter_keeps_on_top(
        self, shell_proxy, tabbed_mode, test_window, launch_window, kept_by
    ):
        shown = test_window["title"]
        _tab(shell_proxy, shown)
        if kept_by == "parent":
            kept = _open_dialog(shell_proxy, test_window)
        else:
            kept = launch_window()["title"]
            # The user's Always on Top floats the window; the toggle tiles it again
            _js(shell_proxy, "titled(args[0]).make_above();", kept)
            shell_proxy.wait_for_forge_settled()
        _tile_into_group(shell_proxy, kept)

        # Mutter focuses a modal dialog in place of its parent, so the group is
        # told what it shows
        _js(shell_proxy, "tree.rememberShownWindow(tree.findNode(titled(args[0])));", shown)
        _raised_by_a_render(shell_proxy)
        assert _group(shell_proxy) == {"tiles": sorted([kept, shown]), "shown": shown}
        assert _stack(shell_proxy, [shown, kept]) == [shown, kept]
        assert _raised_by_a_render(shell_proxy) == []


def test_hidden_tab_that_goes_fullscreen_stays_visible(
    shell_proxy, tabbed_mode, test_window, launch_window
):
    """forge-jhde: a render does not raise the shown tab over a fullscreen one,
    and raises it again once fullscreen ends (forge-gs9w)."""
    shown = test_window["title"]
    _tab(shell_proxy, shown)
    video, other = (launch_window()["title"] for _ in range(2))
    shell_proxy.activate_window(shown)
    shell_proxy.wait_for_forge_settled()
    titles = [shown, video, other]
    assert _group(shell_proxy) == {"tiles": sorted(titles), "shown": shown}
    assert _stack(shell_proxy, titles)[-1] == shown

    _js(shell_proxy, "titled(args[0]).make_fullscreen();", video)
    _wait_fullscreen(shell_proxy, True)
    _raised_by_a_render(shell_proxy)
    assert _stack(shell_proxy, titles) == [other, shown, video], "the shown tab covers the video"
    assert _group(shell_proxy)["shown"] == shown

    _js(shell_proxy, "titled(args[0]).unmake_fullscreen();", video)
    _wait_fullscreen(shell_proxy, False)
    wait_for(
        lambda: _stack(shell_proxy, titles),
        predicate=lambda stack: stack[-1] == shown,
        message="the tab that left fullscreen covers the shown one",
    )


def _wait_fullscreen(shell_proxy, value):
    """Wait until the monitor has a fullscreen window, or none, and Forge has acted on it."""
    wait_for(
        lambda: shell_proxy.eval("global.display.get_monitor_in_fullscreen(0)"),
        predicate=lambda fullscreen: fullscreen is value,
        message=f"the monitor's fullscreen state did not become {value}",
    )
    shell_proxy.wait_for_forge_settled()
