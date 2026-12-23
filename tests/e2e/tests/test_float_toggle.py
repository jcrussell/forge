"""
Float Toggle Tests for Forge.

Tests floating window mode toggle with Super+c.
"""

from framework.wait import wait_for, wait_for_stable


class TestFloatToggle:
    """Test floating mode toggle functionality."""

    def test_float_window_centered(self, shell_proxy, input_sim, window_helper, test_window):
        """Floating window should be centered in workspace.

        forge-74p: pass the explicit center+size layout (the same kwargs the
        Shift+Super+c keybinding uses). A bare FloatToggle keeps the window's
        current full-workspace rect, so its centre trivially equals the workspace
        centre — the test couldn't fail. A 65%x75% centred float is smaller than the
        work area, so centring is actually exercised and can be held to a tight bound.
        """
        wm_class = test_window.get("wmClass")

        shell_proxy.ensure_focus()
        shell_proxy.invoke_forge_action(
            {
                "name": "FloatToggle",
                "x": "center",
                "y": "center",
                "width": 0.65,
                "height": 0.75,
            }
        )
        wait_for_stable(lambda: window_helper.get_window_rect(wm_class))

        rect = window_helper.get_window_rect(wm_class)
        workspace = window_helper.get_workspace_rect()

        # Calculate center positions
        window_center_x = rect[0] + rect[2] // 2
        window_center_y = rect[1] + rect[3] // 2
        workspace_center_x = workspace["x"] + workspace["width"] // 2
        workspace_center_y = workspace["y"] + workspace["height"] // 2

        # forge-74p: the shared Tolerance.CENTERING (100px) is half a window edge —
        # a window snapped a third off-centre would still pass a "centered" test.
        # A genuinely centred window lands within integer-rounding of the work-area
        # centre, so hold it to a tight pixel bound here.
        center_tol = 24
        assert abs(window_center_x - workspace_center_x) < center_tol, (
            f"Window not centered horizontally: {window_center_x} vs {workspace_center_x}"
        )
        assert abs(window_center_y - workspace_center_y) < center_tol, (
            f"Window not centered vertically: {window_center_y} vs {workspace_center_y}"
        )


class TestFloatWithMultipleWindows:
    """Test floating behavior with multiple windows."""

    def test_focus_floated_window(self, shell_proxy, input_sim, two_windows):
        """Should be able to focus a floating window."""
        focused_before = shell_proxy.get_focused_window()
        focused_class = focused_before.get("wmClass")

        shell_proxy.ensure_focus()
        shell_proxy.invoke_forge_action({"name": "FloatToggle"})
        # Poll until the FOCUSED window reports floating. Use the identity-based
        # check, not is_window_floating(focused_class): with two same-class windows
        # the class lookup is first-match and may inspect the still-tiled window.
        wait_for(shell_proxy.is_focused_window_floating, predicate=bool)

        # Focus should still be on the same window
        focused_after = shell_proxy.get_focused_window()
        assert focused_after.get("wmClass") == focused_class, (
            "Focus should remain on floated window"
        )

        # Navigate away and back
        input_sim.focus_left()
        input_sim.focus_right()

        focused_final = shell_proxy.get_focused_window()
        assert focused_final.get("wmClass"), "Should have a focused window"
