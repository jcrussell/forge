"""Settings that place windows (docs/user/layouts.md, theming.md): what each does to the open
windows when it is written, with no other event, and to the next window."""

import pytest
from framework.wait import wait_for

from .settings_screen import (
    assert_frames,
    columns,
    frames,
    landed,
    near,
    screen,
)

GAP = 4  # the default gap


@pytest.fixture
def group(shell_proxy, input_sim, restore_settings, launch_window):
    """Open a tile and, beside it, a group of `layout` with `n` windows. Returns
    (tile, [members]); the last member is shown and has focus."""
    restore_settings.set("auto-split-enabled", False)

    def _open(layout, n=2):
        tile, first = launch_window.many(2)
        shell_proxy.activate_window(first["title"])
        getattr(input_sim, f"toggle_{layout}")()
        members = [first, *launch_window.many(n - 1)]
        shell_proxy.activate_window(members[-1]["title"])
        rects = landed(shell_proxy, *members)
        assert all(r == rects[0] for r in rects), f"the windows are not one group: {rects}"
        strips = screen(shell_proxy)["strips"]
        assert [len(s["tabs"]) for s in strips] == [n], strips
        return tile, members

    return _open


@pytest.mark.settings
class TestGapsAndMargins:
    def test_each_margin_reserves_its_edge(self, shell_proxy, restore_settings, two_windows):
        area = shell_proxy.get_workspace_rect()
        margins = [0, 0, 0, 0]
        for i, (edge, value) in enumerate(
            [("top", 30), ("bottom", 50), ("left", 70), ("right", 90)]
        ):
            margins[i] = value
            restore_settings.set(f"window-margin-{edge}", value)
            assert_frames(
                landed(shell_proxy, *two_windows), columns(area, 2, GAP, margins), f"{edge} margin"
            )
        restore_settings.set("window-margin-top", 0)
        margins[0] = 0
        assert_frames(
            landed(shell_proxy, *two_windows), columns(area, 2, GAP, margins), "no top margin"
        )

    def test_maximize_on_single_applies_to_the_open_window(
        self, shell_proxy, restore_settings, test_window
    ):
        area = shell_proxy.get_workspace_rect()
        for value, count, gap in [(True, 1, 0), (False, 0, GAP)]:
            restore_settings.set("window-maximize-on-single", value)
            wait_for(
                shell_proxy.count_maximized_windows,
                predicate=lambda n, count=count: n == count,
                message=f"window-maximize-on-single = {value}",
            )
            assert_frames(landed(shell_proxy, test_window), columns(area, 1, gap), str(value))


@pytest.mark.settings
class TestNewWindows:
    @pytest.mark.parametrize("unmaximize", [True, False], ids=["on", "off"])
    def test_auto_unmaximize_for_tiling(
        self, shell_proxy, restore_settings, test_window, launch_window, unmaximize
    ):
        """A new window that tiles without taking focus: on, the maximized one beside it goes
        back to its tile; off, it stays maximized."""
        restore_settings.set("auto-unmaximize-for-tiling", unmaximize)
        preferences = (
            "new (imports.gi.Gio.Settings)({schema_id: 'org.gnome.desktop.wm.preferences'})"
        )

        def maximize():
            shell_proxy.activate_window(test_window["title"])
            shell_proxy.on_window(
                test_window,
                "if (typeof win.set_maximize_flags === 'function') win.maximize();"
                " else win.maximize(imports.gi.Meta.MaximizeFlags.BOTH)",
            )
            wait_for(
                shell_proxy.count_maximized_windows,
                predicate=lambda n: n == 1,
                message="the window did not maximize",
            )

        def opens_without_focus():
            """A window that takes focus has its neighbours unmaximized either way."""
            for _ in range(5):
                maximize()
                new = launch_window()
                if shell_proxy.get_focused_window()["title"] == test_window["title"]:
                    return new
                # On X11 Mutter focuses one now and then in spite of the setting
                shell_proxy.on_window(new, "win.delete(global.get_current_time())")
                wait_for(lambda: len(shell_proxy.get_windows()) == 1)
                shell_proxy.wait_for_forge_settled()
            raise AssertionError("every new window took focus: this shows nothing")

        shell_proxy.eval(f"{preferences}.set_string('focus-new-windows', 'strict'); 'ok'")
        try:
            new = opens_without_focus()
            old_rect, new_rect = landed(shell_proxy, test_window, new)
        finally:
            shell_proxy.eval(f"{preferences}.reset('focus-new-windows'); 'ok'")
        area = shell_proxy.get_workspace_rect()
        left, right = columns(area, 2, GAP)
        assert near(new_rect, right), new_rect
        assert shell_proxy.count_maximized_windows() == (0 if unmaximize else 1)
        assert near(old_rect, left if unmaximize else columns(area, 1, 0)[0]), old_rect


@pytest.mark.settings
class TestResizeAmount:
    def test_shortcut_moves_the_edge_by_the_amount(
        self, shell_proxy, restore_settings, two_windows
    ):
        """Ctrl+Super+o moves the right edge by resize-amount, as it is set at the press."""
        left, right = two_windows
        shell_proxy.activate_window(left["title"])
        a, b = landed(shell_proxy, left, right)
        grown = 0
        for amount in (40, 90):
            restore_settings.set("resize-amount", amount)
            shell_proxy.simulate_key_combo("ctrl+super+o")
            grown += amount
            wait_for(
                lambda: frames(shell_proxy)[left["title"]][2],
                predicate=lambda w, grown=grown: abs(w - a[2] - grown) <= 3,
                message=f"the window is not {grown} px wider than {a}",
            )
            shell_proxy.wait_for_layout_landed()
            now = frames(shell_proxy)
            assert abs(now[right["title"]][0] - b[0] - grown) <= 3, (b, now)
