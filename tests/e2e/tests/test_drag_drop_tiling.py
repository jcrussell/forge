"""
Drag and Drop Tiling Tests for Forge.

Each test drags with a real Mutter grab (framework/pointer_grab.py) and drops on a
zone of another window: the outer 30% of each side, or the center between them.
"""

import pytest
from framework.pointer_grab import pointer_grab
from framework.wait import wait_for, wait_for_layout

pytestmark = pytest.mark.pointer

# Where in a window each drop zone is, as fractions of its width and height
ZONES = {
    "left": (0.15, 0.5),
    "right": (0.85, 0.5),
    "bottom": (0.5, 0.85),
    "center": (0.5, 0.5),
}


@pytest.fixture
def tiles(three_windows, restore_settings):
    """Three tiles side by side, left to right."""
    restore_settings.set("auto-split-enabled", False)
    return list(three_windows)


def _zone(window_helper, window, zone):
    """The point in `window` that is in its drop zone `zone`."""
    x, y, width, height = window_helper.rect_of(window)
    fx, fy = ZONES[zone]
    return x + int(width * fx), y + int(height * fy)


def _drop(shell_proxy, window_helper, window, target, zone):
    """Drag `window` onto `zone` of `target`, drop it and let the layout land."""
    point = _zone(window_helper, target, zone)
    with pointer_grab(shell_proxy, window, "move") as pointer:
        pointer.move_to(*point)
        _wait_for_preview(shell_proxy)
    shell_proxy.wait_for_layout_landed()


def _wait_for_preview(shell_proxy):
    """Wait until Forge shows where a drop would land: the drag is over a zone."""
    wait_for(
        shell_proxy.get_preview_hint_state,
        predicate=lambda state: state.get("visible") == 1,
        message="no drop preview during the drag",
    )


def _group_titles(node, layout):
    """The titles of the windows directly in the first container with `layout`."""
    children = node.get("children") or []
    if node.get("nodeType") == "CON" and node.get("layout") == layout:
        return {c.get("windowTitle") for c in children}
    return next((found for c in children if (found := _group_titles(c, layout))), set())


@pytest.mark.drag
class TestDragDropBasic:
    """Test basic drag-and-drop tiling operations."""

    @pytest.mark.parametrize(
        "dragged, target, zone, order",
        [(0, 1, "right", (1, 0, 2)), (2, 0, "left", (2, 0, 1))],
        ids=["right", "left"],
    )
    def test_drop_on_a_side_moves_the_tile_there(
        self, shell_proxy, window_helper, tiles, dragged, target, zone, order
    ):
        """A tile dropped on the side of another takes the column next to it."""
        columns = [window_helper.rect_of(w) for w in tiles]

        _drop(shell_proxy, window_helper, tiles[dragged], tiles[target], zone)

        for column, i in zip(columns, order):
            assert window_helper.rect_of(tiles[i]) == pytest.approx(column, abs=2), (
                f"window {i} is not in its column"
            )

    def test_escape_cancels_the_drag(self, shell_proxy, window_helper, tiles):
        """Escape over a drop zone puts the tile back; nothing drops, then or on release."""
        before = [window_helper.rect_of(w) for w in tiles]
        point = _zone(window_helper, tiles[1], "bottom")

        with pointer_grab(shell_proxy, tiles[0], "move") as pointer:
            pointer.move_to(*point)
            _wait_for_preview(shell_proxy)
            pointer.cancel()
            shell_proxy.wait_for_layout_landed()
            assert [window_helper.rect_of(w) for w in tiles] == before
        shell_proxy.wait_for_layout_landed()

        assert [window_helper.rect_of(w) for w in tiles] == before
        assert shell_proxy.get_preview_hint_state()["count"] == 0


@pytest.mark.drag
class TestDragPreviewCleanup:
    """forge-63y (gh-529): no drag-preview overlay may survive a tab drag.

    The reporter saw a red preview overlay stuck on screen after moving a
    browser-tab window. The preview is an St.Bin the window manager's grab
    holds, created while a tile drag hovers drop zones (Grab.motion); the
    grab's release must destroy it on EVERY outcome.
    """

    def test_no_preview_hint_leak_after_tab_drag(
        self, shell_proxy, window_helper, restore_settings, two_windows
    ):
        restore_settings.set_tabbed_tiling_mode_enabled(True)
        dragged, target = two_windows

        # The dragged window alone in a tabbed container, the other one tiled beside it
        shell_proxy.activate_window(dragged["title"])
        shell_proxy.invoke_forge_action({"name": "LayoutTabbedToggle"})
        wait_for_layout(shell_proxy, "TABBED")
        shell_proxy.wait_for_layout_landed()
        assert _group_titles(shell_proxy.get_forge_tree(), "TABBED") == {dragged["title"]}

        _drop(shell_proxy, window_helper, dragged, target, "right")

        # The drop took the window out of its container, and the container went with it
        assert _group_titles(shell_proxy.get_forge_tree(), "TABBED") == set()
        hint_state = shell_proxy.get_preview_hint_state()
        assert hint_state["count"] == 0, f"Drag preview leaked after a tab drag: {hint_state}"
