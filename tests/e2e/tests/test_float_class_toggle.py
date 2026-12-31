"""
Class-wide float toggle tests for Forge (forge-a34.2).

FloatClassToggle (Shift+Super+c) floats every window of a class by adding a
class-wide override. These tests check that all of them float, and that none
ends up under the tile that takes its place.

Neither closing the windows nor clean_workspace removes a class-wide override, so
the _strip_editor_float fixture does: a failed test must not float the test
windows for the rest of the session.

Dispatch is the default dbus lane (invoke_forge_action), which the acceptance
criteria permits in lieu of the Shift+Super+c keybinding.
"""

import pytest
from framework.input_simulator import DEFAULT_FLOAT_LAYOUT
from framework.wait import wait_for

CLASS_FLOAT_ACTION = {"name": "FloatClassToggle", **DEFAULT_FLOAT_LAYOUT}
# A second tiled class from the app palette, for the scoping test.
OTHER_APP = "forge-test-window-b"


@pytest.fixture
def _strip_editor_float(shell_proxy, two_windows):
    """Remove any leaked editor class-wide float override after each test."""
    yield
    wm_class = two_windows[0].get("wmClass")
    if wm_class:
        shell_proxy.remove_class_float_override(wm_class)


class TestFloatClassToggle:
    def test_class_toggle_floats_all_same_class_windows(
        self, shell_proxy, two_windows, _strip_editor_float
    ):
        """One FloatClassToggle should float EVERY window of the class."""
        wm_class = two_windows[0].get("wmClass")
        assert wm_class, "fixture window must report a wm_class"

        # Baseline: both windows present and tiled (mode != FLOAT).
        assert shell_proxy.count_windows_of_class(wm_class) == 2
        assert shell_proxy.count_tiled_windows_of_class(wm_class) == 2

        shell_proxy.ensure_focus()
        shell_proxy.invoke_forge_action(CLASS_FLOAT_ACTION)

        tiled = wait_for(
            lambda: shell_proxy.count_tiled_windows_of_class(wm_class),
            predicate=lambda n: n == 0,
            message="FloatClassToggle did not float all same-class windows",
        )
        assert tiled == 0
        # Floating must not create/destroy windows.
        assert shell_proxy.count_windows_of_class(wm_class) == 2

    def test_class_toggle_leaves_no_floated_window_under_a_tile(
        self, shell_proxy, two_windows, launch_window, _strip_editor_float
    ):
        """Each window the press floats ends above the tile that takes its place
        (forge-a3wq): the unfocused one keeps its old frame, and the remaining
        tile grows over that frame."""
        wm_class = two_windows[0].get("wmClass")
        other_class = launch_window(OTHER_APP).get("wmClass")

        def floats_under_the_tile() -> int:
            return shell_proxy.eval(
                "(function(){let wins=global.display.list_all_windows();"
                "let stack=global.display.sort_windows_by_stacking(wins);"
                f"let tile=stack.findIndex(w=>w.get_wm_class()==={other_class!r});"
                f"return stack.filter((w,i)=>w.get_wm_class()==={wm_class!r}&&i<tile).length;"
                "})();"
            )

        try:
            shell_proxy.invoke_forge_action(
                CLASS_FLOAT_ACTION, focus_window="leftmost", also_activate=True
            )
            wait_for(
                lambda: shell_proxy.count_tiled_windows_of_class(wm_class),
                predicate=lambda n: n == 0,
                message="FloatClassToggle did not float the toggled class",
            )
            under = wait_for(
                floats_under_the_tile,
                predicate=lambda n: n == 0,
                message="a window the class toggle floated is stacked under the tile",
            )
            assert under == 0
        finally:
            shell_proxy.remove_class_float_override(other_class)
