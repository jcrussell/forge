"""
Focus Navigation Tests for Forge.

Tests vim-style focus navigation with Super+h/j/k/l keys.
"""

import time

import pytest
from framework.constants import IS_WAYLAND


class TestFocusNavigation:
    """Test focus navigation with keyboard shortcuts."""

    def test_focus_left_right(
        self, shell_proxy, input_sim, window_helper, dispatch_mode, two_windows
    ):
        """Super+h and Super+l should move focus between the two tiled windows.

        Seeds focus to the left edge first (Focus Left lands on the leftmost
        window regardless of where focus started — Forge focus-nav stays at the
        edge, it never wraps), so the subsequent interior moves MUST change the
        focused window. forge-gwo: the old assert only checked wmClass truthiness,
        which get_focused_window() satisfies unconditionally (it auto-activates
        windows[0]) — it never proved focus actually moved.
        """
        input_sim.focus_left()

        if dispatch_mode != "dbus":
            # Synthetic super+h/l is unreliable under Mutter's VirtualInputDevice
            # (tile-snap latch, forge-er8); the keybinding gate lane only verifies
            # the keypress->Forge path survives, not focus correctness. Keep the
            # weaker "a window is focused" check there.
            assert isinstance(window_helper.get_focused_id(), int)
            input_sim.focus_right()
            assert isinstance(window_helper.get_focused_id(), int)
            return

        left_id = window_helper.get_focused_id()
        input_sim.focus_right()  # interior move from the left edge -> must change
        right_id = window_helper.assert_focus_moved(left_id)
        input_sim.focus_left()  # back toward the left edge -> must change
        window_helper.assert_focus_moved(right_id)


# The focused window's title, and the titles of the workspace's windows, bottom to top
STACK_JS = r"""
(() => {
  const wins = global.workspace_manager.get_active_workspace().list_windows();
  return JSON.stringify({
    focus: global.display.get_focus_window()?.title ?? null,
    stack: global.display.sort_windows_by_stacking(wins).map((w) => w.title),
  });
})()
"""


def test_focus_there_and_back_ends_on_top(shell_proxy, restore_settings, launch_window):
    """Right, left, right within 50 ms: the window that ends focused is not covered."""
    if not IS_WAYLAND:
        pytest.skip("Wayland only: Forge raises a focused window otherwise on X11")
    restore_settings.set("auto-split-enabled", False)
    left, right = launch_window.many(2)
    # The left window over a part of the right one
    shell_proxy.on_window(left, "win.move_resize_frame(true, 8, 40, 1300, 900)")
    shell_proxy.activate_window(left["title"])
    shell_proxy.wait_for_layout_landed()

    shell_proxy.run_commands(
        [{"name": "Focus", "direction": d} for d in ("Right", "Left", "Right")], gap_ms=10
    )
    time.sleep(0.4)  # the 50 ms unpins

    state = shell_proxy.eval(STACK_JS)
    if state["focus"] != right["title"]:
        pytest.fail(f"precondition: focus did not end on the right window: {state}")
    assert state["stack"] == [left["title"], right["title"]], "the focused window is covered"
