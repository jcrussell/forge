"""
Keyboard Resize Tests for Forge.

Tests keyboard-driven window resizing via Forge command actions.
Uses D-Bus action invocation to bypass unreliable xdotool focus in Xvfb.
"""

import pytest


class TestHeldResizeKey:
    """Presses faster than the 120 ms after which a keyboard resize ends are one resize."""

    def test_held_key_grows_a_window_wider_than_its_slot(
        self, shell_proxy, window_helper, restore_settings, launch_window
    ):
        """Growing a window held at its minimum size, wider than its slot, gives its
        container more room with every press, so the tile below it grows."""
        if shell_proxy.get_shell_major_version() >= 50:
            pytest.skip("Forge reads the minimum size there and gives the window a slot it fits")
        restore_settings.set("auto-split-enabled", False)
        wide = launch_window(app_args=["--min-size", "1100x300"])
        launch_window()
        shell_proxy.activate_window(wide["title"])
        shell_proxy.invoke_forge_action({"name": "Split", "orientation": "vertical"})
        shell_proxy.wait_for_layout_landed()
        below = launch_window()  # as wide as the slot of the window above it
        shell_proxy.activate_window(wide["title"])
        shell_proxy.wait_for_layout_landed()
        before = window_helper.rect_of(below)
        if before[2] >= 1000:
            pytest.fail(f"precondition: the window fits its slot: {before}")

        shell_proxy.run_commands([{"name": "WindowResizeRight", "amount": 15}] * 6, gap_ms=30)
        shell_proxy.wait_for_layout_landed()

        width = window_helper.rect_of(below)[2]
        assert abs(width - before[2] - 90) <= 5, f"{before[2]} -> {width} after 6 x 15 px"

    def test_change_of_direction_moves_the_other_edge(
        self, shell_proxy, window_helper, restore_settings, launch_window
    ):
        """Right, right, left: the right edge moves twice, then the left edge once."""
        restore_settings.set("auto-split-enabled", False)
        left, middle, right = (launch_window() for _ in range(3))
        shell_proxy.activate_window(middle["title"])
        shell_proxy.wait_for_layout_landed()
        before = [window_helper.rect_of(w) for w in (left, middle, right)]

        shell_proxy.run_commands(
            [{"name": f"WindowResize{d}", "amount": 60} for d in ("Right", "Right", "Left")],
            gap_ms=40,
        )
        shell_proxy.wait_for_layout_landed()

        after = [window_helper.rect_of(w) for w in (left, middle, right)]
        assert abs(after[1][0] - before[1][0] + 60) <= 3, (before, after)
        assert abs(after[2][0] - before[2][0] - 120) <= 3, (before, after)
