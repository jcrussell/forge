"""
Dialog Window Tests for Forge.

Tests that dialog/transient windows are not tiled, don't
disrupt the tiling layout of other windows and are not left
on top of a tiled neighbour of their parent.

The dialog is the test window's own modal child (transient-for set to the test
window), opened and closed by signalling the test window's process, so it opens
over a window that is already tiled. Forge floats it by its transient parent
(rules.js floatsByRole). Every assertion waits for Forge to settle first: Forge decides
float vs tile about 200ms after a window appears, not when it is first listed.
"""

import json
import os
import signal

import pytest
from framework.constants import IS_WAYLAND, Tolerance
from framework.geometry import as_rect, overlap_area
from framework.wait import wait_for, wait_for_layout, wait_for_stable


def _dialog_title(window):
    return f"{window['title']} (dialog)"


def _dialog_listed(shell_proxy, window):
    return any(w.get("title") == _dialog_title(window) for w in shell_proxy.get_windows())


def _open_dialog(shell_proxy, window_helper, window):
    """Open `window`'s modal dialog and wait until Forge and the layout settle."""
    os.kill(window["pid"], signal.SIGUSR1)
    wait_for(lambda: _dialog_listed(shell_proxy, window), message="dialog did not appear")
    shell_proxy.wait_for_forge_settled()
    wait_for_stable(lambda: window_helper.get_windows_sorted_by_position("x"))


def _close_dialog(shell_proxy, window_helper, window):
    """Close `window`'s dialog and wait until Forge and the layout settle."""
    os.kill(window["pid"], signal.SIGUSR2)
    wait_for(
        lambda: _dialog_listed(shell_proxy, window),
        predicate=lambda listed: not listed,
        message="dialog did not close",
    )
    shell_proxy.wait_for_forge_settled()
    wait_for_stable(lambda: window_helper.get_windows_sorted_by_position("x"))


def _main_window_rect(shell_proxy, window):
    """The rect of `window` itself (not its same-class dialog), matched by title."""
    return next(w["rect"] for w in shell_proxy.get_windows() if w.get("title") == window["title"])


class TestDialogWindows:
    """Test that dialog windows are handled correctly."""

    def test_dialog_preserves_tiling(self, shell_proxy, window_helper, two_windows):
        """Opening a dialog should not change existing tiled windows' positions."""
        rects_before = [w["rect"] for w in window_helper.get_windows_sorted_by_position("x")]

        _open_dialog(shell_proxy, window_helper, two_windows[0])

        wm_class = two_windows[0]["wmClass"]
        assert shell_proxy.count_tiled_windows_of_class(wm_class) == 2, (
            "the dialog should not be a tiled node in the Forge tree"
        )
        tiled_after = sorted(
            (_main_window_rect(shell_proxy, w) for w in two_windows), key=lambda r: r["x"]
        )
        for before, after in zip(rects_before, tiled_after):
            assert abs(before["width"] - after["width"]) < Tolerance.POSITION, (
                f"Tiled window width changed: {before['width']} -> {after['width']}"
            )


class TestDialogCloseBehavior:
    """Test that closing dialogs preserves tiling state."""

    def test_closing_dialog_focuses_its_parent(self, shell_proxy, window_helper, three_windows):
        """Closing a dialog gives focus back to its parent, not the first tile
        (forge-bmmt). Mutter does the same with Forge off."""
        _, middle, _ = sorted(three_windows, key=lambda w: _main_window_rect(shell_proxy, w)["x"])
        shell_proxy.activate_window(middle["title"])
        _open_dialog(shell_proxy, window_helper, middle)
        wait_for(
            lambda: shell_proxy.get_focused_window().get("title"),
            predicate=lambda title: title == _dialog_title(middle),
            message="the dialog did not take focus",
        )

        _close_dialog(shell_proxy, window_helper, middle)

        focused = wait_for_stable(lambda: shell_proxy.get_focused_window().get("title"))
        assert focused == middle["title"], f"focus went to {focused}, not the dialog's parent"

    def test_dialog_of_a_hidden_tab_shows_that_tab(
        self, shell_proxy, window_helper, restore_settings, test_window, launch_window
    ):
        """The dialog takes the focus, so it must be seen: its tab shows, under it."""
        restore_settings.set_tabbed_tiling_mode_enabled(True)
        shell_proxy.activate_window(test_window["title"])
        shell_proxy.invoke_forge_action({"name": "LayoutTabbedToggle"})
        wait_for_layout(shell_proxy, "TABBED")
        front, back = test_window, launch_window()
        shell_proxy.wait_for_forge_settled()
        assert _main_window_rect(shell_proxy, front) == _main_window_rect(shell_proxy, back), (
            "precondition: the windows are not tabs of one group"
        )
        shell_proxy.activate_window(front["title"])
        shell_proxy.wait_for_forge_settled()
        dialog = _dialog_title(back)
        stack = """
(function() {
    const wins = global.get_window_actors().map((a) => a.meta_window)
        .filter((w) => %s.includes(w.get_title()));
    return JSON.stringify({
        stack: global.display.sort_windows_by_stacking(wins).map((w) => w.get_title()),
        focus: global.display.focus_window?.get_title() ?? null,
    });
})();
""" % json.dumps([front["title"], back["title"], dialog])
        assert shell_proxy.eval(stack) == {
            "stack": [back["title"], front["title"]],
            "focus": front["title"],
        }

        _open_dialog(shell_proxy, window_helper, back)

        assert shell_proxy.eval(stack) == {
            "stack": [front["title"], back["title"], dialog],
            "focus": dialog,
        }


class TestFocusPastADialog:
    """Mutter focuses a window's modal dialog when asked to focus the window."""

    def test_directional_focus_passes_a_dialog(
        self, shell_proxy, input_sim, window_helper, three_windows
    ):
        """Focus Left from the right tile reaches the left one past the middle
        tile's dialog, and Focus Right comes back the same way (forge-0qso)."""
        left, middle, right = sorted(
            three_windows, key=lambda w: _main_window_rect(shell_proxy, w)["x"]
        )
        shell_proxy.activate_window(middle["title"])
        _open_dialog(shell_proxy, window_helper, middle)
        shell_proxy.activate_window(right["title"])
        shell_proxy.wait_for_forge_settled()

        path = [
            (input_sim.focus_left, _dialog_title(middle)),
            (input_sim.focus_left, left["title"]),
            (input_sim.focus_right, _dialog_title(middle)),
            (input_sim.focus_right, right["title"]),
        ]
        for step, (press, expected) in enumerate(path):
            press()
            wait_for(
                lambda: shell_proxy.get_focused_window().get("title"),
                predicate=lambda title, expected=expected: title == expected,
                message=f"step {step}: focus should reach {expected}",
            )
            shell_proxy.wait_for_forge_settled()


def _assert_centred_over_parent(shell_proxy, window):
    px, py, pw, ph = as_rect(_main_window_rect(shell_proxy, window))
    dx, dy, dw, dh = wait_for(
        lambda: _rect_of(shell_proxy, _dialog_title(window)),
        predicate=lambda r: abs(r[0] + r[2] / 2 - (px + pw / 2)) <= Tolerance.POSITION,
        message=f"{window['title']}'s dialog is not centred over it",
    )
    assert abs(dx + dw / 2 - (px + pw / 2)) <= Tolerance.POSITION, (dx, dy, dw, dh, px, pw)
    assert py <= dy + dh / 2 <= py + ph, f"dialog {(dx, dy, dw, dh)} not over {(px, py, pw, ph)}"


def _rect_of(shell_proxy, title):
    return next(as_rect(w["rect"]) for w in shell_proxy.get_windows() if w.get("title") == title)


MUTTER = "imports.gi.Gio.Settings.new('org.gnome.mutter')"


@pytest.fixture
def detached_dialogs(shell_proxy):
    """Turn off attach-modal-dialogs (GNOME Shell turns it on), under which Mutter
    keeps a modal dialog centred on its parent and no move can misplace it."""
    prior = shell_proxy.eval(f"{MUTTER}.get_boolean('attach-modal-dialogs')")
    shell_proxy.eval(f"{MUTTER}.set_boolean('attach-modal-dialogs', false)")
    yield
    shell_proxy.eval(
        f"{MUTTER}.set_boolean('attach-modal-dialogs', {'true' if prior is True else 'false'})"
    )


class TestDialogPlacement:
    """A dialog that lands on its parent's tiled neighbour is moved back over its
    parent (forge-2ew, _placeDialog in the render's dialog pass, _placeDialogs)."""

    def test_dialog_on_neighbour_moves_over_parent(
        self, shell_proxy, window_helper, detached_dialogs, two_windows
    ):
        left, right = sorted(two_windows, key=lambda w: _main_window_rect(shell_proxy, w)["x"])
        right_rect = as_rect(_main_window_rect(shell_proxy, right))
        dialog = _dialog_title(left)

        _open_dialog(shell_proxy, window_helper, left)
        dx, dy, dw, dh = _rect_of(shell_proxy, dialog)
        assert overlap_area((dx, dy, dw, dh), right_rect) == 0, (
            f"dialog {(dx, dy, dw, dh)} opened over the neighbour {right_rect}"
        )

        # Put the dialog on the neighbour without a grab, as a misplacement would.
        rx, ry, rw, rh = right_rect
        landed = shell_proxy.move_window_frame(dialog, rx + (rw - dw) // 2, ry + (rh - dh) // 2)
        assert overlap_area(as_rect(landed), right_rect) > 0, (
            f"the dialog did not move onto the neighbour: {landed}"
        )

        shell_proxy.request_render()
        shell_proxy.wait_for_forge_settled()
        moved = wait_for(
            lambda: _rect_of(shell_proxy, dialog),
            predicate=lambda r: overlap_area(r, right_rect) == 0,
            message="the dialog stayed on the neighbour",
        )
        px, py, pw, ph = as_rect(_main_window_rect(shell_proxy, left))
        cx, cy = moved[0] + moved[2] / 2, moved[1] + moved[3] / 2
        assert px <= cx <= px + pw and py <= cy <= py + ph, (
            f"dialog {moved} should be centred over its parent {(px, py, pw, ph)}"
        )

    def test_dialog_of_leftmost_tile_opens_over_it(self, shell_proxy, window_helper, two_windows):
        """Mutter cascades this normal-typed transient to the work area's corner on
        X11, which overlaps only the leftmost tile, its own parent (forge-wnjh)."""
        left, _ = sorted(two_windows, key=lambda w: _main_window_rect(shell_proxy, w)["x"])
        _open_dialog(shell_proxy, window_helper, left)
        _assert_centred_over_parent(shell_proxy, left)

    def test_dialog_of_lone_tile_opens_over_it(self, shell_proxy, window_helper, test_window):
        _open_dialog(shell_proxy, window_helper, test_window)
        _assert_centred_over_parent(shell_proxy, test_window)

    @pytest.mark.xfail(strict=True, raises=AssertionError, reason="forge-hy5q")
    def test_maximized_dialog_stays_maximized(self, shell_proxy, window_helper, launch_window):
        """A dialog the user maximizes over other tiles is still so after a focus change."""
        if not IS_WAYLAND:
            pytest.skip("Wayland only: Mutter lets no dialog be maximized on X11")
        parent = launch_window(app_args=["--modeless"])
        launch_window()
        shell_proxy.activate_window(parent["title"])
        _open_dialog(shell_proxy, window_helper, parent)

        # What a double click on its titlebar asks Mutter for
        shell_proxy.eval(
            "(function(w) { w.is_maximized ? w.maximize() : w.maximize(3); })"
            "(global.display.list_all_windows().find((w) => w.get_title() === %s))"
            % json.dumps(_dialog_title(parent))
        )
        wait_for(
            shell_proxy.count_maximized_windows,
            predicate=lambda n: n == 1,
            message="the dialog was not maximized",
        )
        shell_proxy.wait_for_layout_landed()

        shell_proxy.invoke_forge_action({"name": "Focus", "direction": "Right"})
        shell_proxy.wait_for_layout_landed()

        assert shell_proxy.count_maximized_windows() == 1, "the dialog was unmaximized"
