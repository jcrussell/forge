"""
Window Helper for E2E tests.

Provides assertion helpers for verifying window positions, sizes,
and layout states in Forge.
"""

from typing import List, Optional, Tuple

from .constants import RetryConfig, Timing, Tolerance
from .geometry import Rect, as_rect, layout_fill_error
from .shell_proxy import ShellProxy
from .wait import WaitTimeoutError, wait_for, wait_for_stable

# Per-step timeout when polling for window-close progress during teardown
# (forge-zsk). Generous vs. a normal close (<300ms under Xvfb) but bounded so a
# window that refuses to close can't stall teardown for long; WINDOW_CLOSE_ATTEMPTS
# caps the number of steps.
CLOSE_POLL_TIMEOUT = 1.5


class WindowAssertionError(Exception):
    """Exception raised when a window assertion fails."""

    pass


def drain_all_windows(shell_proxy: ShellProxy, but: tuple = ()) -> int:
    """Close every window on EVERY workspace but those titled `but`, one at a time, via D-Bus.

    Shared teardown drain for conftest's clean_workspace and the fuzz engine's
    _reset_workspace (forge-4b6: the fuzz session spawns windows on whichever
    workspace its switch_ws step left active; an active-workspace-only sweep
    let leftovers on other workspaces survive into the rest of the suite).

    Closing windows individually avoids overwhelming the rendering pipeline
    under Xvfb, which can saturate the main loop and cause gnome-shell to
    lose its D-Bus service channel name.

    Returns the number of windows remaining (0 on success; best-effort).
    """

    def count():
        return shell_proxy.get_total_window_count(but)

    # The cap counts rounds where nothing closed, so any number of windows drains.
    stalled = 0
    while stalled < RetryConfig.WINDOW_CLOSE_ATTEMPTS:
        try:
            count_before = count()
            if count_before == 0:
                return 0
            shell_proxy.close_one_window_any_workspace(but)
            # Poll for the window count to actually drop rather than a fixed
            # WINDOW_CLOSE sleep (forge-zsk). Short
            # timeout so a window that won't close can't stall teardown; the
            # attempt cap bounds total work and the next iteration re-reads state.
            try:
                wait_for(
                    count,
                    predicate=lambda n: isinstance(n, int) and n < count_before,
                    timeout=CLOSE_POLL_TIMEOUT,
                    interval=Timing.POLL_INTERVAL,
                )
            except WaitTimeoutError:
                # No progress this round; let the loop re-attempt (bounded).
                stalled += 1
        except Exception:
            break
    # Final settle: wait for a fully empty session instead of a fixed sleep.
    # Swallow the timeout — a non-empty result is tolerated here exactly as the
    # old unconditional WINDOW_SETTLE sleep tolerated it (best-effort teardown).
    try:
        wait_for(
            count,
            predicate=lambda n: n == 0,
            timeout=CLOSE_POLL_TIMEOUT,
            interval=Timing.POLL_INTERVAL,
        )
        return 0
    except WaitTimeoutError:
        pass
    except Exception:
        return -1
    try:
        return count()
    except Exception:
        return -1


class WindowHelper:
    """
    Helper class for window-related assertions and queries.

    Provides methods to verify window positions, sizes, and
    relative positioning for testing Forge tiling behavior.
    """

    def __init__(self, shell_proxy: ShellProxy):
        """
        Initialize the window helper.

        Args:
            shell_proxy: ShellProxy instance for querying window state.
        """
        self._shell = shell_proxy

    def get_window_by_class(self, wm_class: str) -> Optional[dict]:
        """
        Get window information by WM_CLASS.

        Args:
            wm_class: The WM_CLASS to search for.

        Returns:
            Window dictionary or None if not found.
        """
        windows = self._shell.get_windows()
        if isinstance(windows, list):
            for window in windows:
                if window.get("wmClass") == wm_class:
                    return window
        return None

    def rect_of(self, window: dict) -> Rect:
        """The frame rect of `window` itself, found by its title, as (x, y, width, height)."""
        windows = self._shell.get_windows()
        return as_rect(next(w["rect"] for w in windows if w["title"] == window["title"]))

    def get_focused_window(self) -> dict:
        """
        Get the currently focused window.

        Returns:
            Window dictionary with title, wmClass, rect.

        Raises:
            WindowAssertionError: If no window is focused.
        """
        window = self._shell.get_focused_window()
        if isinstance(window, dict) and "error" in window:
            raise WindowAssertionError(window["error"])
        return window

    def get_focused_id(self) -> int:
        """Return the stable Meta.Window id of the focused window (forge-gwo).

        The fixtures launch same-class windows, so wmClass/title cannot tell one
        from another; get_id() can. Reuses get_focused_window(), which raises on
        an {error:...} payload — so this never silently returns a sentinel.

        Raises:
            WindowAssertionError: If no window is focused, or the shell did not
                report an id.
        """
        focused = self.get_focused_window()
        window_id = focused.get("id")
        if window_id is None:
            raise WindowAssertionError(f"focused window reported no id: {focused!r}")
        return window_id

    def assert_focus_moved(self, before_id: int) -> int:
        """Assert focus landed on a DIFFERENT window than before_id (forge-gwo).

        Use after a Focus navigation that must change the active window (>= 2
        windows, not at an edge — Forge focus-nav STAYS at edges, it does not
        wrap). For the edge case where focus should stay put, assert
        get_focused_id() == before_id directly instead.

        Returns:
            The new focused window id (for chaining the next navigation).
        """
        after_id = self.get_focused_id()
        if after_id == before_id:
            raise WindowAssertionError(f"focus did not move: still on window id {after_id}")
        return after_id

    def get_workspace_rect(self) -> dict:
        """
        Get the current workspace's usable area.

        Returns:
            Dictionary with x, y, width, height.
        """
        return self._shell.get_workspace_rect()

    def get_window_rect(self, wm_class: str) -> Tuple[int, int, int, int]:
        """
        Get window rectangle as tuple.

        Args:
            wm_class: Window's WM_CLASS.

        Returns:
            Tuple of (x, y, width, height).

        Raises:
            WindowAssertionError: If window not found.
        """
        window = self.get_window_by_class(wm_class)
        if not window:
            raise WindowAssertionError(f"Window '{wm_class}' not found")

        rect = window.get("rect", {})
        return (
            rect.get("x", 0),
            rect.get("y", 0),
            rect.get("width", 0),
            rect.get("height", 0),
        )

    # Sorting and measurement helpers

    def get_windows_sorted_by_position(self, axis: str = "x") -> List[dict]:
        """
        Get all windows sorted by position along an axis.

        Args:
            axis: Sort axis - 'x' for horizontal, 'y' for vertical.

        Returns:
            List of window dicts sorted by the specified coordinate.
        """
        windows = self._shell.get_windows()
        if not isinstance(windows, list):
            return []
        return sorted(windows, key=lambda w: w.get("rect", {}).get(axis, 0))

    def assert_windows_fill_workspace(self, tolerance: float = Tolerance.FILL_RATIO) -> None:
        """
        Assert that tiled windows together fill most of the workspace without
        overlapping each other. Split layouts only: stacked/tabbed windows share
        one rect by design, which this reports as overlap.

        Args:
            tolerance: Minimum fill ratio (0.0 to 1.0).

        Raises:
            WindowAssertionError: If windows overlap or the fill ratio is below
                tolerance.
        """
        workspace = self._shell.get_workspace_rect()

        windows = self._shell.get_windows()
        if not isinstance(windows, list) or not windows:
            raise WindowAssertionError("No windows found")

        error = layout_fill_error(
            [as_rect(w.get("rect", {})) for w in windows], as_rect(workspace), tolerance
        )
        if error:
            raise WindowAssertionError(error)

    def measure_gap_between(self) -> int:
        """
        Measure the pixel gap between two side-by-side windows.

        Returns:
            Gap in pixels between the right edge of the left window
            and the left edge of the right window.

        Raises:
            WindowAssertionError: If fewer than 2 windows found.
        """
        sorted_wins = self.get_windows_sorted_by_position("x")
        if len(sorted_wins) < 2:
            raise WindowAssertionError("Need at least 2 windows to measure gap")

        left = sorted_wins[0].get("rect", {})
        right = sorted_wins[1].get("rect", {})
        return right.get("x", 0) - (left.get("x", 0) + left.get("width", 0))

    def measure_settled_gap(self) -> int:
        """measure_gap_between() once Forge's re-layout has landed.

        Windows move one at a time, so a gap read mid-render can sit halfway
        between the old and the new value.
        """
        self._shell.wait_for_forge_settled()
        return wait_for_stable(self.measure_gap_between)
