"""A window that closes with animations on, as users have them.

GNOME Shell keeps the window's actor for the close animation, after Mutter has let go of the
window. Mutter crashes the shell when it is then asked to close or maximize it, so every
test here ends with a look at whether the shell is alive.
"""

import pytest
from framework.wait import wait_for, wait_for_window_count

from .pointer_helpers import Desk, animations_on

# Click the close button of the tab of `win`, and again once Mutter has let go of it
_CLOSE_TWICE = """
const GLib = imports.gi.GLib;
const tree = Main.extensionManager.lookup('forge@jcrussell.github.io').stateObj.extWm.tree;
const node = tree.findNode(win);
const click = () => {
  const button = tree.titleBars.tabOf(node)?.get_child_at_index(2);
  button?.emit('clicked', button);
  return !!button;
};
globalThis._secondClick = null;
win.connect('unmanaged', () => GLib.idle_add(GLib.PRIORITY_HIGH, () => {
  globalThis._secondClick = click();
  return GLib.SOURCE_REMOVE;
}));
if (!click()) return 'no tab';
"""


@pytest.fixture(autouse=True)
def animations(shell_proxy):
    with animations_on(shell_proxy):
        yield


def test_second_click_on_the_close_button_of_a_tab(shell_proxy, restore_settings, launch_window):
    """The tab of a closing window is there until its animation ends (forge-xhi9)."""
    restore_settings.set("auto-split-enabled", False)
    restore_settings.set_tabbed_tiling_mode_enabled(True)
    desk = Desk(shell_proxy)
    kept = launch_window()
    desk.command("LayoutTabbedToggle")
    closing = launch_window()
    desk.settle()
    assert desk.tabs() == [[kept["title"], closing["title"]]], "precondition: one group"

    shell_proxy.on_window(closing, _CLOSE_TWICE)

    wait_for(
        lambda: shell_proxy.eval("globalThis._secondClick") is not None,
        message="the window did not close",
    )
    assert shell_proxy.eval("globalThis._secondClick") is True, "no tab to click a second time"
    assert [w["title"] for w in wait_for_window_count(shell_proxy, 1)] == [kept["title"]]


def test_close_the_only_tile_with_maximize_on_single(shell_proxy, restore_settings, launch_window):
    """The render during the animation leaves the closing window alone (forge-ff96)."""
    restore_settings.set("window-maximize-on-single", True)
    launch_window()
    wait_for(
        shell_proxy.count_maximized_windows,
        predicate=lambda n: n == 1,
        message="precondition: the only tile is maximized",
    )

    shell_proxy.close_one_window()

    wait_for_window_count(shell_proxy, 0)
    shell_proxy.wait_for_forge_settled()
