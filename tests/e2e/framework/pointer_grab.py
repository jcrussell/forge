"""Real Mutter window grabs: a drag or an edge resize as a user makes one.

Clutter's virtual keyboard and pointer (ShellProxy.simulate_*) hold Super and press
a button over the window, which starts Mutter's own grab, on X11 and Wayland alike.
Everything after that is Mutter's: grab-op-begin, the window following the pointer,
the client's resizes, Escape, grab-op-end. No Forge function is called.
"""

import time
from contextlib import contextmanager

from .wait import wait_for

# grab: (button, where to press as fractions of the window's width and height, Meta.GrabOp
# name). Super+left drags. Super+middle resizes the edge, or the corner, of the third it is
# pressed in.
_GRABS = {
    "move": (1, (0.5, 0.5), "MOVING"),
    "left": (2, (0.1, 0.5), "RESIZING_W"),
    "right": (2, (0.9, 0.5), "RESIZING_E"),
    "top": (2, (0.5, 0.1), "RESIZING_N"),
    "bottom": (2, (0.5, 0.9), "RESIZING_S"),
    "top-left": (2, (0.1, 0.1), "RESIZING_NW"),
    "top-right": (2, (0.9, 0.1), "RESIZING_NE"),
    "bottom-left": (2, (0.1, 0.9), "RESIZING_SW"),
    "bottom-right": (2, (0.9, 0.9), "RESIZING_SE"),
}

STEPS = 6  # pointer motions a move is split into
STEP_DELAY = 0.03  # between two motions, about two frames


class PointerGrab:
    """The pointer of a grab in progress; pointer_grab() makes one."""

    def __init__(self, shell_proxy, x: int, y: int):
        self._sp = shell_proxy
        self.x, self.y = x, y

    def move_to(self, x: int, y: int, steps: int = STEPS) -> None:
        """Move the pointer to (x, y) in steps."""
        x0, y0 = self.x, self.y
        for i in range(1, steps + 1):
            self.x = round(x0 + (x - x0) * i / steps)
            self.y = round(y0 + (y - y0) * i / steps)
            self._sp.simulate_mouse_move(self.x, self.y)
            time.sleep(STEP_DELAY)

    def move_by(self, dx: int, dy: int = 0, steps: int = STEPS) -> None:
        """Move the pointer by (dx, dy) in steps."""
        self.move_to(self.x + dx, self.y + dy, steps)

    def cancel(self) -> None:
        """Press Escape and wait until Mutter has ended the grab."""
        self._sp.simulate_key_combo("Escape")
        _wait_for_grab(self._sp, None)


def _wait_for_grab(shell_proxy, expected) -> None:
    wait_for(
        shell_proxy.get_window_grab,
        predicate=lambda grab: grab == expected,
        interval=0.02,
        message=f"Mutter's window grab did not become {expected}",
    )


@contextmanager
def pointer_grab(shell_proxy, window: dict, grab: str, at: tuple = None):
    """Grab `window` (a dict with its title) and yield the PointerGrab; leaving the
    block releases the button.

    `grab` is "move" for a drag, or the edge or corner to resize: "left", "bottom",
    "top-right" and so on. `at` is where to press instead of the place in _GRABS, as
    fractions of the window's width and height. The pointer starts inside the window, so what is there must not
    be covered by another one.
    Raises WaitTimeoutError if Mutter does not start that grab of that window.
    """
    button, place, op = _GRABS[grab]
    fx, fy = at or place
    rect = next(w["rect"] for w in shell_proxy.get_windows() if w["title"] == window["title"])
    pointer = PointerGrab(
        shell_proxy,
        rect["x"] + int(rect["width"] * fx),
        rect["y"] + int(rect["height"] * fy),
    )
    _wait_for_grab(shell_proxy, None)
    shell_proxy.simulate_mouse_move(pointer.x, pointer.y)
    try:
        shell_proxy.simulate_key("super", True)
        try:
            shell_proxy.simulate_mouse_button(button, True)
            _wait_for_grab(shell_proxy, {"title": window["title"], "op": op})
        finally:
            shell_proxy.simulate_key("super", False)
        yield pointer
    finally:
        shell_proxy.simulate_mouse_button(button, False)
        _wait_for_grab(shell_proxy, None)
