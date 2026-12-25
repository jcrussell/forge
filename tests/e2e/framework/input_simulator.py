"""
Input Simulator for E2E tests.

Supports two backends for keyboard and mouse input:
  - Clutter (via ShellProxy): Uses Clutter's VirtualInputDevice API through
    D-Bus Shell.Eval. Works in both X11 and Wayland modes. Preferred backend.
  - xdotool (legacy): X11-only, used when no ShellProxy is provided.

The Clutter backend is required for Wayland headless mode (GNOME 49+/Fedora 43+)
because xdotool cannot trigger compositor-level keybindings through XWayland.
"""

import os
import subprocess
import time
from typing import TYPE_CHECKING, Optional

from .constants import Timing

if TYPE_CHECKING:
    from .shell_proxy import ShellProxy


# Mirror of DEFAULT_FLOAT_LAYOUT in lib/extension/keybindings.js:31 — the kwargs
# the keybinding callback passes to extWm.command({name: "FloatToggle", ...}).
# Kept in sync so the dbus dispatch path produces the same window geometry as
# the keybinding path.
DEFAULT_FLOAT_LAYOUT = {
    "mode": "float",
    "x": "center",
    "y": "center",
    "width": 0.65,
    "height": 0.75,
}


class InputSimulatorError(Exception):
    """Exception raised when input simulation fails."""

    pass


class InputSimulator:
    """
    Simulates keyboard and mouse input using xdotool.

    Supports all Forge keybindings including focus, swap, move,
    float toggle, and layout operations.
    """

    # Modifier key mappings for xdotool
    MODIFIERS = {
        "Super": "super",
        "Ctrl": "ctrl",
        "Shift": "shift",
        "Alt": "alt",
    }

    def __init__(
        self,
        display: Optional[str] = None,
        key_delay: int = Timing.KEY_DELAY_MS,
        shell_proxy: Optional["ShellProxy"] = None,
        idle_proxy: Optional["ShellProxy"] = None,
        dispatch_mode: str = "dbus",
    ):
        """
        Initialize the input simulator.

        Args:
            display: X11 DISPLAY value (e.g., ':99'). If None, uses environment.
            key_delay: Delay between key presses in milliseconds.
            shell_proxy: Optional ShellProxy for Clutter-based input (required
                for Wayland mode, also works in X11 mode).
            idle_proxy: Optional ShellProxy used only to wait for Forge after
                layout operations. Use this in X11 mode where xdotool handles
                input but those waits are still needed.
            dispatch_mode: How methods with a forge action equivalent route
                their request:
                  "dbus" (default): invoke_forge_action via Shell.Eval.
                  "keybinding": simulate_key_combo via Clutter VirtualInputDevice.
                Methods without a forge action equivalent (workspace_*,
                etc.) always use the synthetic key path
                regardless of dispatch_mode.
        """
        self._display = display
        self._key_delay = key_delay
        self._shell_proxy = shell_proxy
        self._idle_proxy = idle_proxy or shell_proxy
        if dispatch_mode not in ("dbus", "keybinding"):
            raise InputSimulatorError(
                f"Unknown dispatch_mode: {dispatch_mode!r} (expected 'dbus' or 'keybinding')"
            )
        self.dispatch_mode = dispatch_mode
        # Screencast overlay (forge-eyu): when recording, label each fired action
        # beneath the test name. Computed once so normal lanes do no extra work.
        self._overlay_enabled = os.environ.get("FORGE_E2E_RECORD") == "1"
        if not shell_proxy:
            self._verify_xdotool()

    def _wait_for_layout(self) -> None:
        """After a layout-changing command, wait until Forge has applied it and the
        frames have landed. Without a shell proxy, fall back to a fixed pause."""
        if self._idle_proxy:
            self._idle_proxy.wait_for_layout_landed()
        else:
            time.sleep(Timing.LAYOUT_CHANGE)

    def _dispatch(
        self,
        action_name: Optional[str],
        key_combo: str,
        **action_kwargs,
    ) -> None:
        """
        Dispatch a forge action either via D-Bus invoke_forge_action or via
        synthetic keypress, depending on self.dispatch_mode.

        If action_name is None, or no proxy is available, falls through to the
        synthetic key path unconditionally.

        Args:
            action_name: Name of the forge action (e.g., "FloatToggle"), or
                None if no forge-action equivalent exists for the binding.
            key_combo: Synthetic key combination (e.g., "super+c") used in
                "keybinding" mode or as fallback.
            **action_kwargs: Additional parameters for invoke_forge_action.
        """
        if self._overlay_enabled and action_name and self._idle_proxy is not None:
            try:
                self._idle_proxy.set_recording_action(action_name)
            except Exception:
                pass  # never fail a test over the diagnostic overlay

        if (
            self.dispatch_mode == "dbus"
            and action_name is not None
            and self._idle_proxy is not None
        ):
            self._idle_proxy.invoke_forge_action({"name": action_name, **action_kwargs})
            time.sleep(Timing.KEY_AFTER_PRESS)
        else:
            self.key(key_combo)

    def _verify_xdotool(self) -> None:
        """Verify xdotool is available."""
        try:
            subprocess.run(
                ["xdotool", "--version"],
                capture_output=True,
                check=True,
            )
        except (subprocess.CalledProcessError, FileNotFoundError) as e:
            raise InputSimulatorError("xdotool not found. Please install xdotool.") from e

    def _run_xdotool(self, *args: str) -> str:
        """
        Run xdotool with the given arguments.

        Args:
            *args: Arguments to pass to xdotool.

        Returns:
            stdout from xdotool.

        Raises:
            InputSimulatorError: If xdotool fails.
        """
        env = None
        if self._display:
            import os

            env = os.environ.copy()
            env["DISPLAY"] = self._display

        try:
            result = subprocess.run(
                ["xdotool"] + list(args),
                capture_output=True,
                text=True,
                check=True,
                env=env,
            )
            return result.stdout.strip()
        except subprocess.CalledProcessError as e:
            raise InputSimulatorError(f"xdotool failed: {e.stderr}") from e

    def key(self, key_spec: str) -> None:
        """
        Press and release a key or key combination.

        Uses Clutter VirtualInputDevice when any shell proxy is available
        (both Wayland and X11 modes) to avoid triggering the GNOME overview
        when Super key combos are sent. Falls back to xdotool only when no
        proxy is available at all.

        Args:
            key_spec: Key specification (e.g., 'super+h', 'ctrl+shift+a').
        """
        proxy = self._shell_proxy or self._idle_proxy
        if proxy:
            proxy.simulate_key_combo(key_spec)
        else:
            self._run_xdotool("key", "--delay", str(self._key_delay), key_spec)
        time.sleep(Timing.KEY_AFTER_PRESS)

    # Forge-specific keybinding methods

    def focus_left(self) -> None:
        """Focus window to the left (Super+h / Focus direction=Left)."""
        self._dispatch("Focus", "super+h", direction="Left")

    def focus_down(self) -> None:
        """Focus window below (Super+j / Focus direction=Down)."""
        self._dispatch("Focus", "super+j", direction="Down")

    def focus_up(self) -> None:
        """Focus window above (Super+k / Focus direction=Up)."""
        self._dispatch("Focus", "super+k", direction="Up")

    def focus_right(self) -> None:
        """Focus window to the right (Super+l / Focus direction=Right)."""
        self._dispatch("Focus", "super+l", direction="Right")

    def swap_left(self) -> None:
        """Swap window left (Ctrl+Super+h / Swap direction=Left)."""
        self._dispatch("Swap", "ctrl+super+h", direction="Left")

    def swap_right(self) -> None:
        """Swap window right (Ctrl+Super+l / Swap direction=Right)."""
        self._dispatch("Swap", "ctrl+super+l", direction="Right")

    def toggle_float(self) -> None:
        """Toggle floating mode for focused window (Super+c / FloatToggle).

        Default dispatch_mode='dbus' avoids the synthetic super+c contamination
        documented in forge-3xz root cause #2 (Mutter mutates focused-window
        state when super+c arrives through Clutter VirtualInputDevice, even
        before forge's keybinding handler runs).
        """
        self._dispatch("FloatToggle", "super+c", **DEFAULT_FLOAT_LAYOUT)

    def toggle_layout(self) -> None:
        """Toggle between horizontal and vertical split (Super+g / LayoutToggle)."""
        self._dispatch("LayoutToggle", "super+g")

    def toggle_stacked(self) -> None:
        """Toggle stacked layout (Shift+Super+s / LayoutStackedToggle)."""
        self._dispatch("LayoutStackedToggle", "shift+super+s")
        self._wait_for_layout()

    def toggle_tabbed(self) -> None:
        """Toggle tabbed layout (Shift+Super+t / LayoutTabbedToggle)."""
        self._dispatch("LayoutTabbedToggle", "shift+super+t")
        self._wait_for_layout()

    def workspace_prev(self) -> None:
        """Press Super+Page_Up to go to previous workspace."""
        self.key("super+Page_Up")

    def workspace_next(self) -> None:
        """Press Super+Page_Down to go to next workspace."""
        self.key("super+Page_Down")

    # Mouse operations

    def click(self, x: int, y: int, button: int = 1) -> None:
        """
        Click at specific coordinates.

        Args:
            x: X coordinate.
            y: Y coordinate.
            button: Mouse button (1=left, 2=middle, 3=right).
        """
        if self._shell_proxy:
            self._shell_proxy.simulate_click(x, y, button)
        else:
            self._run_xdotool("mousemove", str(x), str(y))
            self._run_xdotool("click", str(button))

    def move_mouse(self, x: int, y: int) -> None:
        """
        Move mouse to specific coordinates.

        Args:
            x: X coordinate.
            y: Y coordinate.
        """
        if self._shell_proxy:
            self._shell_proxy.simulate_mouse_move(x, y)
        else:
            self._run_xdotool("mousemove", str(x), str(y))

    # Window operations

    def focus_window(self, window_id: str) -> None:
        """
        Focus a specific window by ID.

        Args:
            window_id: X11 window ID (xdotool) or ignored (Clutter mode
                uses ShellProxy.ensure_focus instead).
        """
        if self._shell_proxy:
            self._shell_proxy.ensure_focus()
        else:
            self._run_xdotool("windowfocus", window_id)
        time.sleep(Timing.KEY_AFTER_PRESS)

    def activate_window(self, window_id: str) -> None:
        """
        Activate (focus and raise) a specific window by ID.

        Args:
            window_id: X11 window ID (xdotool mode only).
        """
        if self._shell_proxy:
            self._shell_proxy.ensure_focus()
        else:
            self._run_xdotool("windowactivate", window_id)
        time.sleep(Timing.KEY_AFTER_PRESS)
