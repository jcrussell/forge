"""
Stacked and Tabbed Layout Tests for Forge.

Tests stacked (Shift+Super+s) and tabbed (Shift+Super+t) layouts.
"""

import pytest
from framework.constants import Tolerance
from framework.wait import wait_for, wait_for_layout


def _assert_windows_within_workspace(shell_proxy):
    """Every tiled window sits within the workspace bounds (real geometry, not just >0).

    forge-izt: 'valid dimensions' must mean on-screen and inside the work area —
    a regression that pushed a stacked/tabbed window off-screen or to a zero size
    would slip past a bare width/height > 0 check. Same-class windows + id-less
    get_windows() mean we iterate rects directly rather than look up by wmClass.
    """
    ws = shell_proxy.get_workspace_rect()
    windows = shell_proxy.get_windows()
    assert len(windows) >= 2, "both windows should survive the toggle"
    for w in windows:
        r = w.get("rect", {})
        assert r.get("width", 0) > 0 and r.get("height", 0) > 0, f"window collapsed: {r}"
        assert r["x"] >= ws["x"] - Tolerance.POSITION, f"window left of workspace: {r} vs {ws}"
        assert r["y"] >= ws["y"] - Tolerance.POSITION, f"window above workspace: {r} vs {ws}"
        assert r["x"] + r["width"] <= ws["x"] + ws["width"] + Tolerance.SIZE, (
            f"window past workspace right edge: {r} vs {ws}"
        )
        assert r["y"] + r["height"] <= ws["y"] + ws["height"] + Tolerance.SIZE, (
            f"window past workspace bottom edge: {r} vs {ws}"
        )


def _layout_node_child_count(shell_proxy, layout):
    """Child count of the first container with the given layout (STACKED/TABBED), else -1.

    Walks shell_proxy.get_forge_tree(). Used to confirm a flat-monitor toggle wraps ONLY
    the focused window (single-child CON) rather than converting the whole monitor container.
    """

    def walk(node):
        if not isinstance(node, dict):
            return -1
        if node.get("layout") == layout:
            return len(node.get("children") or [])
        for child in node.get("children") or []:
            found = walk(child)
            if found >= 0:
                return found
        return -1

    return walk(shell_proxy.get_forge_tree())


@pytest.fixture(autouse=True)
def _enable_stacked_tabbed_modes(restore_settings):
    """Pin stacked + tabbed tiling ON for every test in this module.

    Both modes default to ON in the gschema; setting them explicitly keeps this
    module independent of any prior test that disabled them (toggle_stacked()/
    toggle_tabbed() are silent no-ops while a mode is off). restore_settings reverts
    after each test; the settle lets the GSetting reach Forge before the first toggle.
    """
    restore_settings.set_stacked_tiling_mode_enabled(True)
    restore_settings.set_tabbed_tiling_mode_enabled(True)


class TestStackedLayout:
    """Test stacked layout functionality."""

    def test_stacked_headers_fit_above_the_window(
        self, shell_proxy, input_sim, two_windows, launch_window
    ):
        """Each header of a stack fits the slot the layout reserves for it, so the
        headers end where the shown window begins instead of under it."""
        input_sim.toggle_stacked()
        wait_for_layout(shell_proxy, "STACKED")
        launch_window("forge-test-window-b")

        def headers() -> dict:
            return shell_proxy.eval(
                "(function(){let tabs=[];let walk=(a)=>{"
                "if(a.get_style_class_name&&(a.get_style_class_name()||'')"
                ".split(' ').includes('window-tabbed-tab')&&a.mapped){"
                "let [,y]=a.get_transformed_position();tabs.push(Math.round(y+a.height));}"
                "a.get_children().forEach(walk);};walk(global.window_group);"
                "let w=global.display.get_focus_window().get_frame_rect();"
                "return {bottoms:tabs,windowTop:w.y};})();"
            )

        seen = wait_for(
            headers,
            predicate=lambda h: (
                len(h["bottoms"]) == 2 and max(h["bottoms"]) <= h["windowTop"] + Tolerance.POSITION
            ),
            message="a stacked header reaches below the top of the shown window",
        )
        assert len(seen["bottoms"]) == 2
