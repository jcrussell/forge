"""Windows that do not take their slot: a minimum, fixed or maximum size, size increments, maximized, half-tiled by
GNOME, fullscreen (docs/user/layouts.md, Maximize). Layouts are written as in layout_notation.py."""

import pytest
from framework.constants import TEST_APP_PATH
from framework.geometry import as_rect
from framework.wait import wait_for

from .layout_notation import Screen

HINTS_APP = TEST_APP_PATH.with_name("forge_test_hints_window.py")
MIN_WIDTH, MIN_HEIGHT = 1100, 500  # forge-test-min-size, without its shadows

STATE = """JSON.stringify((() => {
    const w = global.display.list_all_windows().find((w) => w.get_title() === %r);
    const flags = w.get_maximize_flags ? w.get_maximize_flags() : w.get_maximized();
    return { horizontal: !!(flags & 1), vertical: !!(flags & 2), fullscreen: w.is_fullscreen() };
})())"""
MAXIMIZE = "win.get_maximize_flags ? win.maximize() : win.maximize(3)"
UNMAXIMIZE = "win.get_maximize_flags ? win.unmaximize() : win.unmaximize(3)"


@pytest.fixture
def screen(shell_proxy, restore_settings, launch_window):
    return Screen(shell_proxy, restore_settings, launch_window)


def _state(screen, letter):
    return screen.sp.eval(STATE % screen.titles[letter])


def _maximized(screen, letter):
    state = _state(screen, letter)
    return state["horizontal"] and state["vertical"]


class TestMinimumSize:
    """GNOME 50 and later tell Forge a window's minimum size; before, Forge learns of it from nothing."""

    def test_wider_than_its_slot(self, screen):
        """The window is at its slot, whole on the screen, at least as wide as its minimum. When Forge knows it, the
        others share what is left; else they keep their places, one under the wide window."""
        screen.open("A")
        screen.open("B")
        screen.open("M", "forge-test-min-size")
        known = screen.sp.get_shell_major_version() >= 50
        frames = screen.frames()
        x, y, width, height = frames["M"]
        assert MIN_WIDTH <= width <= MIN_WIDTH + 100, frames
        assert (y, height) == (frames["A"][1], frames["A"][3]), frames
        assert x + width == 1912 if known else x + width == 1920, f"not at the edge: {frames}"
        if known:
            rest = 1912 - (width + 8)
            screen.check(f"H[A:{rest / 2} B:{rest / 2} M:{width + 8}]")
        else:
            thirds = 1912 / 3
            assert frames["A"][2] == pytest.approx(thirds - 8, abs=3), frames
            assert frames["B"][2] == pytest.approx(thirds - 8, abs=3), frames
        # Back to a slot it fits in
        screen.close("A")
        screen.close("B")
        screen.check("H[M]")

    def test_taller_than_its_slot(self, screen):
        """In a column of four, 260 px each."""
        screen.build("V[A B C]")
        screen.open("M", "forge-test-min-size")
        frames = screen.frames()
        x, y, width, height = frames["M"]
        assert (x, width) == (8, 1904), frames
        assert MIN_HEIGHT <= height <= MIN_HEIGHT + 100, frames
        known = screen.sp.get_shell_major_version() >= 50
        assert y + height == 1072 if known else y + height == 1080, f"not at the edge: {frames}"
        if known:
            screen.check(f"V[A:1 B:1 C:1 M:{3 * (height + 8) / (1040 - height - 8)}]")

    def test_in_a_group(self, screen):
        """A tabbed group of a wide window and another: both in the group's place, the wide one over its edge only
        when Forge does not know its minimum."""
        screen.build("H[A T[B C]]")
        screen.focus("C")
        screen.open("M", "forge-test-min-size")
        frames = screen.frames()
        if screen.sp.get_shell_major_version() >= 50:
            screen.check(f"H[A:{1912 - frames['M'][2] - 8} T[B C M]:{frames['M'][2] + 8}]")
        else:
            assert frames["M"][1] == frames["B"][1] and frames["M"][3] == frames["B"][3], frames
            assert frames["M"][0] + frames["M"][2] == 1920, frames
            assert frames["A"][2] == 948, frames
        screen.close("M")
        screen.check("H[A T[B C]]")


class TestOtherSizes:
    def test_a_fixed_size_floats(self, screen):
        """It keeps its size over the tiles, which do not make room for it."""
        screen.build("H[A B]")
        screen.open("X", "forge-test-fixed")
        size = screen.frames()["X"][2:]
        assert size[0] < 1912 / 2 and size[1] < 1040 or size == (800, 600), size
        screen.check("H[A B]")
        screen.close("A")
        screen.check("H[B]")
        assert screen.frames()["X"][2:] == size

    def test_a_maximum_size_stays_in_its_slot(self, screen, monkeypatch):
        """Smaller than its slot, the window starts at the slot's corner; the others have theirs."""
        monkeypatch.setattr("conftest.TEST_APP_PATH", HINTS_APP)
        screen.open("X", "forge-test-hints", ["--max-size", "500x400"])
        monkeypatch.undo()
        screen.open("B")
        screen.open("C")
        frames = screen.frames()
        assert frames["X"] == (8, 40, 500, 400), frames
        assert [frames[w][2] for w in "BC"] == pytest.approx([629, 629], abs=3), frames
        assert frames["C"][0] + frames["C"][2] == 1912, frames

    def test_size_increments(self, screen, monkeypatch):
        """A terminal takes whole cells: at its slot, less than a cell short of it, before and after a resize."""
        monkeypatch.setattr("conftest.TEST_APP_PATH", HINTS_APP)
        screen.open("X", "forge-test-hints", ["--inc", "10x21"])
        monkeypatch.undo()
        screen.open("B")
        for slot in (948, 1048):
            frames = screen.frames()
            x, y, width, height = frames["X"]
            assert (x, y) == (8, 40), frames
            assert (width - 4) % 10 == 0 and slot - 10 < width <= slot, frames
            assert (height - 4) % 21 == 0 and 1032 - 21 < height <= 1032, frames
            assert frames["B"][2] == pytest.approx(1896 - slot, abs=2), frames
            screen.command("B", "WindowResizeLeft", amount=-100)


class TestMaximize:
    def test_from_a_nested_tile_and_back(self, screen):
        """The maximized window covers the work area; no other tile changes, and unmaximizing puts it back."""
        screen.build("H[A V[B H[C D]]]")
        before = screen.frames()
        screen.focus("C")
        screen.run("C", MAXIMIZE)
        assert _maximized(screen, "C")
        frames = screen.frames()
        assert frames["C"] == as_rect(screen.sp.get_workspace_rect()), frames
        assert {w: frames[w] for w in "ABD"} == {w: before[w] for w in "ABD"}
        screen.run("C", UNMAXIMIZE)
        assert screen.frames() == before

    def test_the_layout_changes_under_a_maximized_window(self, screen):
        """Focus on another tile puts the maximized one in the place it now has."""
        screen.build("H[A B C]")
        for change, layout in (
            (lambda: screen.command("A", "WindowResizeRight", amount=200), "H[A:837 B:437 C:638]"),
            (lambda: screen.swap("A", "Right"), "H[B:837 A:437 C:638]"),
            (lambda: screen.split("C", "vertical"), "H[B:837 A:437 V[C]:638]"),
            (lambda: screen.close("C"), "H[B:837 A:437]"),
        ):
            screen.focus("B")
            screen.run("B", MAXIMIZE)
            assert _maximized(screen, "B"), layout
            change()
            screen.focus("A")
            screen.check(layout, tolerance=3)
            assert not _maximized(screen, "B"), layout

    def test_a_lone_window_keeps_it_until_another_opens(self, screen):
        screen.open("A")
        screen.run("A", MAXIMIZE)
        assert _maximized(screen, "A")
        screen.open("B")
        screen.check("H[A B]")
        assert not _maximized(screen, "A")


class TestHalfTiling:
    SCHEMA = "org.gnome.mutter.keybindings"

    @pytest.fixture
    def shortcut(self, screen):
        """GNOME's half-tiling shortcut on a free key: Forge takes Super+Left off it while it is on."""
        js = "new imports.gi.Gio.Settings({schema_id: '%s'}).set_strv('toggle-tiled-left', %s); imports.gi.Gio.Settings.sync(); 'ok'"
        before = screen.sp.eval(
            "JSON.stringify(new imports.gi.Gio.Settings({schema_id: '%s'}).get_strv('toggle-tiled-left'))"
            % self.SCHEMA
        )
        assert before == [], f"Forge left GNOME's shortcut on: {before}"
        screen.sp.eval(js % (self.SCHEMA, "['<Super><Alt>j']"))
        yield lambda: screen.sp.simulate_key_combo("super+alt+j")
        screen.sp.eval(js % (self.SCHEMA, "[]"))

    def test_a_tile_does_not_stay_half_tiled(self, screen, shortcut):
        """Forge puts a tile that GNOME half-tiles back in its slot. A float is GNOME's to half-tile."""
        screen.build("H[A V[B C]]")
        screen.float("C")
        screen.focus("C")
        shortcut()
        # The control: the shortcut works
        wait_for(
            lambda: screen.frames()["C"] == (0, 32, 960, 1048),
            message="GNOME did not half-tile the float",
        )
        shortcut()
        wait_for(lambda: not _state(screen, "C")["vertical"], message="C is still half-tiled")
        screen.float("C")
        screen.check("H[A V[B C]]")

        screen.focus("C")
        screen.sp.eval(
            "globalThis._layoutTiled = 0; global.display.get_focus_window()"
            ".connect('notify::maximized-vertically', () => { globalThis._layoutTiled += 1; }); 'ok'"
        )
        shortcut()
        wait_for(
            lambda: screen.sp.eval("globalThis._layoutTiled") >= 2,
            message="GNOME did not half-tile the tile, or Forge did not undo it",
        )
        screen.check("H[A V[B C]]")
        assert not _state(screen, "C")["vertical"]


class TestFullscreen:
    @pytest.mark.parametrize("text, window", [("H[A V[B H[C D]]]", "D"), ("H[A T[B C]]", "B")])
    def test_from_a_nested_tile_and_back(self, screen, text, window):
        screen.build(text)
        before = screen.frames()
        screen.focus(window)
        screen.run(window, "win.make_fullscreen()")
        frames = screen.frames()
        assert frames[window] == (0, 0, 1920, 1080), frames
        assert {w: r for w, r in frames.items() if w != window} == {
            w: r for w, r in before.items() if w != window
        }
        screen.run(window, "win.unmake_fullscreen()")
        assert screen.frames() == before

    def test_the_layout_changes_under_it(self, screen):
        """A window closes while another is fullscreen: it comes back to the place it has now."""
        screen.build("H[A B C]")
        screen.focus("B")
        screen.run("B", "win.make_fullscreen()")
        screen.close("A")
        assert screen.frames()["B"] == (0, 0, 1920, 1080)
        screen.run("B", "win.unmake_fullscreen()")
        screen.check("H[B C]")

    def test_from_maximized(self, screen):
        """Maximized in its tile, then fullscreen: leaving fullscreen is back to maximized, then to the tile."""
        screen.build("H[A B]")
        before = screen.frames()
        screen.focus("B")
        screen.run("B", MAXIMIZE)
        screen.run("B", "win.make_fullscreen()")
        assert screen.frames()["B"] == (0, 0, 1920, 1080)
        screen.run("B", "win.unmake_fullscreen()")
        assert _maximized(screen, "B"), screen.frames()
        screen.focus("A")
        screen.check("H[A B]")
        assert screen.frames() == before
