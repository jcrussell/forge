"""The virtual pointer (ShellProxy.simulate_*) clicks like a mouse, on X11 and Wayland."""

import pytest
from framework.wait import wait_for

pytestmark = pytest.mark.pointer


def test_click_focuses_the_window_under_it(shell_proxy, three_windows):
    """Click a window that does not have focus, three times over (forge-7412: the
    first click ended the X11 session, and did nothing on Wayland)."""
    order = [three_windows[0], three_windows[2], three_windows[1]]
    for window in order:
        listed = {w["title"]: w for w in shell_proxy.get_windows()}
        target = listed[window["title"]]
        assert not target["isFocused"], "precondition: the click must have a focus to move"
        r = target["rect"]
        shell_proxy.simulate_click(r["x"] + r["width"] // 2, r["y"] + r["height"] // 2)
        wait_for(
            lambda: shell_proxy.get_focused_window().get("title"),
            predicate=lambda title: title == window["title"],
            message=f"a click on {window['title']} did not focus it",
        )
