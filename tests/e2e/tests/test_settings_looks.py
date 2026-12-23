"""Settings of what Forge draws (docs/user/theming.md): the borders and the title bars of the
open windows follow a write at once, with no other event."""

import contextlib
import os

import pytest

from .settings_screen import (
    border_kinds,
    close,
    columns,
    landed,
    near,
    screen,
)
from .test_settings_layout import GAP, group  # noqa: F401  (a fixture)


def _focus_border(shell_proxy):
    """The one focus border on screen."""
    borders = [b for b in screen(shell_proxy)["borders"] if not b["kind"].startswith("split-")]
    assert len(borders) == 1, borders
    return borders[0]


@pytest.fixture
def keep_overrides_css(shell_proxy):
    """The path of overrides.css; the file is put back and loaded again afterwards."""
    path = os.path.join(shell_proxy.get_config_dir(), "overrides.css")
    original = None
    with contextlib.suppress(FileNotFoundError), open(path, encoding="utf-8") as f:
        original = f.read()
    yield path
    if original is None:
        with contextlib.suppress(FileNotFoundError):
            os.remove(path)
    else:
        with open(path, "w", encoding="utf-8") as f:
            f.write(original)
    shell_proxy.set_setting("css-updated", "s", "restored")
    shell_proxy.set_setting("css-updated", "s", "")


@pytest.mark.settings
class TestBorders:
    def test_focus_and_split_border_switches(self, shell_proxy, restore_settings, two_windows):
        """The split hint has its own switch, and goes with the focus border's."""
        shell_proxy.activate_window(two_windows[0]["title"])
        shell_proxy.wait_for_layout_landed()
        both = ["split-horizontal", "tiled"]
        assert border_kinds(shell_proxy) == both

        for key, value, kinds in [
            ("split-border-toggle", False, ["tiled"]),
            ("split-border-toggle", True, both),
            ("focus-border-toggle", False, []),
            ("focus-border-toggle", True, both),
        ]:
            restore_settings.set(key, value)
            assert border_kinds(shell_proxy) == kinds, f"{key} = {value}"

    def test_focus_border_hidden_on_single(
        self, shell_proxy, input_sim, restore_settings, two_windows
    ):
        """Only a lone tile goes without its border; a float and a tile of two keep it."""
        first, second = two_windows
        shell_proxy.activate_window(second["title"])
        restore_settings.set("focus-border-hidden-on-single", True)
        assert "tiled" in border_kinds(shell_proxy)

        input_sim.toggle_float()
        shell_proxy.wait_for_layout_landed()
        assert border_kinds(shell_proxy) == ["floated"]
        input_sim.toggle_float()
        shell_proxy.wait_for_layout_landed()

        close(shell_proxy, second)
        shell_proxy.activate_window(first["title"])
        shell_proxy.wait_for_forge_settled()
        assert "tiled" not in border_kinds(shell_proxy)

        restore_settings.set("focus-border-hidden-on-single", False)
        assert "tiled" in border_kinds(shell_proxy)
        restore_settings.set("focus-border-hidden-on-single", True)
        assert "tiled" not in border_kinds(shell_proxy)

    def test_focus_border_radius(
        self, shell_proxy, restore_settings, keep_overrides_css, two_windows
    ):
        shell_proxy.activate_window(two_windows[0]["title"])
        shell_proxy.wait_for_layout_landed()
        assert _focus_border(shell_proxy)["radius"] == 14
        for radius in (0, 25):
            restore_settings.set("focus-border-radius", radius)
            assert _focus_border(shell_proxy)["radius"] == radius

    def test_split_hint_follows_the_radius(
        self, shell_proxy, restore_settings, keep_overrides_css, two_windows
    ):
        """The split hint ends where the corners of the focus border begin, so it is shorter
        by the radius at each end."""
        shell_proxy.activate_window(two_windows[0]["title"])
        shell_proxy.wait_for_layout_landed()
        for radius in (14, 25, 0):
            restore_settings.set("focus-border-radius", radius)
            rects = {b["kind"]: b["rect"] for b in screen(shell_proxy)["borders"]}
            border, hint = rects["tiled"], rects["split-horizontal"]
            assert border[3] - hint[3] == 2 * radius, f"radius {radius}: {border}, {hint}"

    def test_css_updated_loads_the_users_css(
        self, shell_proxy, restore_settings, keep_overrides_css, two_windows
    ):
        """Preferences writes a colour to overrides.css and then this key: the border on
        screen takes the colour. Without the rule it has the bundled colour again."""
        shell_proxy.activate_window(two_windows[0]["title"])
        shell_proxy.wait_for_layout_landed()
        bundled = _focus_border(shell_proxy)["color"]
        assert bundled != [1, 2, 3]

        with open(keep_overrides_css, "w", encoding="utf-8") as f:
            f.write(".window-tiled-border { border-color: rgb(1, 2, 3); }\n")
        assert _focus_border(shell_proxy)["color"] == bundled, "loaded before css-updated"
        restore_settings.set("css-updated", "1")
        assert _focus_border(shell_proxy)["color"] == [1, 2, 3]

        os.remove(keep_overrides_css)
        restore_settings.set("css-updated", "2")
        assert _focus_border(shell_proxy)["color"] == bundled


@pytest.mark.settings
class TestTitleBars:
    @pytest.mark.parametrize("layout, bars", [("tabbed", 1), ("stacked", 2)])
    def test_height_and_position(self, shell_proxy, restore_settings, group, layout, bars):  # noqa: F811
        """The bar takes its height off the group's windows, a stack once per window, above
        them or below."""
        _tile, members = group(layout)
        x, y, width, height = columns(shell_proxy.get_workspace_rect(), 2, GAP)[1]

        def check(bar, position):
            now = landed(shell_proxy, *members)
            (strip,) = screen(shell_proxy)["strips"]
            bar *= bars
            window_y = y + (bar if position == "top" else 0)
            slot = (x, window_y, width, height - bar)
            assert all(near(r, slot) for r in now), (now, slot)
            _, strip_y, _, strip_height = strip["rect"]
            assert abs(strip_height - bar) <= 2 * GAP, (strip, bar)
            if position == "top":
                assert strip_y + strip_height <= window_y + 1, (strip, slot)
            else:
                assert strip_y >= window_y + slot[3] - 1, (strip, slot)
            assert strip_y >= y - GAP and strip_y + strip_height <= y + height + GAP, strip

        check(35, "top")
        restore_settings.set("stacked-tab-bar-height", 60)
        check(60, "top")
        restore_settings.set("tab-position", "bottom")
        check(60, "bottom")
        restore_settings.set("stacked-tab-bar-height", 20)
        check(20, "bottom")
        restore_settings.set("tab-position", "top")
        check(20, "top")

    def test_showtab_decoration(self, shell_proxy, restore_settings, group):  # noqa: F811
        """Off, the bar goes and the group's windows take its room; on, it is back."""
        _tile, members = group("tabbed")
        with_bar = landed(shell_proxy, *members)
        slot = columns(shell_proxy.get_workspace_rect(), 2, GAP)[1]

        restore_settings.set("showtab-decoration-enabled", False)
        assert screen(shell_proxy)["strips"] == []
        assert all(near(r, slot) for r in landed(shell_proxy, *members))

        restore_settings.set("showtab-decoration-enabled", True)
        assert landed(shell_proxy, *members) == with_bar
        assert [len(s["tabs"]) for s in screen(shell_proxy)["strips"]] == [2]

    def test_tabbed_tab_margin(
        self,
        shell_proxy,
        restore_settings,
        keep_overrides_css,
        group,  # noqa: F811
    ):
        """The room around each tab: twice the setting between two tabs."""
        group("tabbed")
        for margin in (8, 0, 3):
            restore_settings.set("tabbed-tab-margin", margin)
            shell_proxy.wait_for_layout_landed()
            (strip,) = screen(shell_proxy)["strips"]
            (ax, _, aw, _), (bx, _, _, _) = strip["tabs"]
            assert abs(bx - (ax + aw) - 2 * margin) <= 1, f"margin {margin}: {strip}"
