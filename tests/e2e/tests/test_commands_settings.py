"""The commands that switch a setting or a whole workspace, and those that write files.

Each test looks at what the switch changes on screen (gaps, borders, tab bars, which
windows are laid out) or on disk, not only at the setting.
"""

import json
from pathlib import Path

import pytest
from framework.constants import FORGE_UUID
from framework.wait import wait_for

from tests.test_commands_windows import FLOAT, PX, _near, act, desk, nested, row, tabbed

__all__ = ["desk", "nested", "row", "tabbed"]  # fixtures

EXT = "Main.extensionManager.lookup(%s).stateObj" % json.dumps(FORGE_UUID)


def _gap(frames):
    return frames["b"][0] - (frames["a"][0] + frames["a"][2])


class TestFocusBorder:
    @staticmethod
    def _borders(desk):
        """{window: border rect} of the focus borders on screen."""
        found = desk.shell.eval(
            """
            (() => {
              const wm = %s.extWm;
              const { internals, rect } = globalThis._forgeTestBridge;
              const shown = global.get_window_actors().map((actor) => {
                const { focus } = internals.bordersOf(wm, actor);
                return focus?.visible && focus.mapped
                  ? [actor.meta_window.get_title(), rect(focus)] : null;
              });
              return JSON.stringify(Object.fromEntries(shown.filter(Boolean)));
            })()
            """
            % EXT
        )
        return {
            name: tuple(found[w["title"]][k] for k in ("x", "y", "width", "height"))
            for name, w in desk.windows.items()
            if w["title"] in found
        }

    def test_toggle_hides_and_shows_the_border(self, row, restore_settings):
        """One border, around the focused window, until it is turned off; then none,
        also after the focus moves."""
        restore_settings.set("focus-border-toggle", True)

        def around(name):
            def check(borders):
                if list(borders) != [name]:
                    return False
                x, y, width, height = row.frames()[name]
                bx, by, bw, bh = borders[name]
                return -8 <= bx - x <= 0 and -8 <= by - y <= 0 and bw >= width and bh >= height

            return check

        def wait_borders(predicate, message):
            wait_for(lambda: self._borders(row), predicate=predicate, message=message)

        wait_borders(around("b"), "the focused window has no border")
        row.run(act("FocusBorderToggle"))
        wait_borders(lambda b: b == {}, "the border stayed")
        row.focus("a")
        assert self._borders(row) == {}
        assert restore_settings.get("focus-border-toggle") is False
        row.run(act("FocusBorderToggle"))
        wait_borders(around("a"), "the border did not come back")


class TestTilingToggles:
    def test_tiling_off_leaves_windows_and_on_tiles_them(self, nested, restore_settings):
        """Off, every window stays where it is, can be moved, and closing or opening one
        moves no other; on, they are tiled again except the one the user floated."""
        restore_settings.set("tiling-mode-enabled", True)
        before = nested.frames()
        assert nested.run(act("TilingModeToggle")) == before
        nested.on("a", "win.move_resize_frame(false, 200, 150, 640, 480)")
        moved = nested.frames()
        assert _near({"a": moved["a"]}, {"a": (200, 150, 640, 480)}), moved
        # Commands that tile have nothing to act on
        assert nested.run(act("Swap", "Left"), act("WindowExpand", amount=60)) == moved

        assert _near(nested.run(act("TilingModeToggle")), before)

        nested.focus("b")
        floated = nested.run(act("FloatToggle", **FLOAT))
        nested.run(act("TilingModeToggle"))
        assert _near(nested.run(act("TilingModeToggle")), floated)
        assert _near(nested.run(act("FloatToggle", **FLOAT)), before)

    def test_workspace_toggle_is_for_this_workspace(self, row, restore_settings):
        """The windows of the workspace float where they are; another workspace tiles on."""
        restore_settings.set("workspace-skip-tile", "")
        before = row.frames()
        assert row.run(act("WorkspaceActiveTileToggle")) == before
        assert restore_settings.get("workspace-skip-tile") == "0"
        row.on("a", "win.move_resize_frame(false, 200, 150, 640, 480)")
        apart = row.frames()
        assert _near({"a": apart["a"]}, {"a": (200, 150, 640, 480)}), apart
        assert {n: apart[n] for n in "bc"} == {n: before[n] for n in "bc"}

        first, row.windows = row.windows, {}
        row.shell.activate_workspace(1)
        wait_for(
            row.shell.get_active_workspace_index,
            predicate=lambda i: i == 1,
            message="workspace 1 did not open",
        )
        row.open("d", "e")
        frames = row.frames()
        assert frames["d"][2] == pytest.approx(frames["e"][2], abs=PX), frames
        assert frames["d"][0] + frames["d"][2] <= frames["e"][0], frames

        row.windows = first
        row.shell.activate_workspace(0)
        wait_for(
            row.shell.get_active_workspace_index,
            predicate=lambda i: i == 0,
            message="workspace 0 did not come back",
        )
        row.focus("b")
        assert row.frames() == apart
        assert _near(row.run(act("WorkspaceActiveTileToggle")), before)
        assert restore_settings.get("workspace-skip-tile") == ""


class TestMonocle:
    def test_nested_layout_in_and_out(self, nested):
        """All windows on one another over the whole screen, the focused one on top;
        toggled again they sit in one flat split, each the same size."""
        x, y, width, height = nested.work_area()
        gap = nested.frames()["a"][0] - x
        nested.focus("a")
        after = nested.run(act("WorkspaceMonocleToggle"))
        assert after["a"] == after["b"] == after["c"], after
        assert abs(after["a"][2] - (width - 2 * gap)) <= PX, after
        assert after["a"][3] > 0.9 * (height - 2 * gap), after
        assert nested.focused() == nested.top() == "a"
        seen = []
        for _ in range(3):
            nested.run(act("FocusNext"))
            seen.append(nested.top())
        assert sorted(seen) == ["a", "b", "c"] and seen[-1] == "a", seen

        # The column of b and c took a in, so it is a column that is left
        flat = nested.run(act("WorkspaceMonocleToggle"))
        assert {frame[0::2] for frame in flat.values()} == {(x + gap, width - 2 * gap)}, flat
        heights = [frame[3] for frame in flat.values()]
        assert max(heights) - min(heights) <= PX, flat
        assert abs(sum(heights) - (height - 4 * gap)) <= PX, flat
        assert flat["b"][1] < flat["c"][1] < flat["a"][1], flat
        nested.wait_focus("a")


class TestTabBarToggle:
    def test_tabs_hide_and_the_window_takes_their_room(self, tabbed, restore_settings):
        restore_settings.set("showtab-decoration-enabled", True)

        def bars():
            return tabbed.shell.eval(
                """
                (() => {
                  const wm = %s.extWm;
                  const { internals, reduceTree, rect } = globalThis._forgeTestBridge;
                  return JSON.stringify(reduceTree(wm.tree, (acc, n) => {
                    const strip = internals.stripOf(wm.tree, n);
                    return { acc: strip?.mapped && strip.height > 0 ? [...acc, rect(strip)] : acc };
                  }, []));
                })()
                """
                % EXT
            )

        before = tabbed.frames()
        (bar,) = bars()
        x, y, width, height = before["c"]
        assert bar["y"] < y and bar["y"] + bar["height"] <= y + 1, (bar, before)
        after = tabbed.run(act("ShowTabDecorationToggle"))
        assert bars() == []
        assert after["b"] == after["c"] == after["d"] and after["a"] == before["a"]
        assert after["c"][1] == before["a"][1] and after["c"][3] == before["a"][3], after
        assert tabbed.run(act("ShowTabDecorationToggle")) == before
        assert bars() == [bar]


@pytest.fixture
def config_files(shell_proxy, restore_settings):
    """The two portable files, absent before and after the test."""
    # Export turns this on; restored first, so the other restores write no file
    restore_settings.set("config-file-sync-enabled", False)
    folder = Path(shell_proxy.get_config_dir())
    files = [folder / "settings.json", folder / "keybindings.json"]
    assert [f for f in files if f.exists()] == []
    yield files
    restore_settings.set("config-file-sync-enabled", False)
    for f in files:
        f.unlink(missing_ok=True)
    shell_proxy.eval(
        f"{EXT}.kbdSettings.reset('window-golden-ratio');"
        f"{EXT}.kbdSettings.reset('window-focus-next'); 'ok'"
    )


class TestConfigFiles:
    def test_export_then_reload_an_edited_file(self, row, restore_settings, config_files):
        """Export writes only what the user changed; a reload takes over what the files say,
        on screen at once, and puts what they leave out back to its default."""
        settings_file, keys_file = config_files
        restore_settings.set("window-gap-size-increment", 1)
        restore_settings.set("window-gap-size", 9)
        row.shell.eval(f"{EXT}.kbdSettings.set_strv('window-golden-ratio', ['<Super>F5']); 'ok'")

        # Nothing to read yet: a reload changes nothing
        before = row.frames()
        assert row.run(act("ConfigReload")) == before
        assert restore_settings.get("window-gap-size") == 9

        row.run(act("ConfigExport"))
        settings = json.loads(settings_file.read_text())
        keys = json.loads(keys_file.read_text())
        assert settings["version"] == keys["version"] == 2
        flat = {
            k: v
            for section in settings.values()
            if isinstance(section, dict)
            for k, v in section.items()
        }
        assert flat["window-gap-size"] == 9
        assert "window-margin-top" not in flat, "a default was exported"
        assert keys["bindings"] == {"window-golden-ratio": ["<Super>F5"]}
        assert restore_settings.get("config-file-sync-enabled") is True

        section = next(
            k for k, v in settings.items() if isinstance(v, dict) and "window-gap-size" in v
        )
        settings[section]["window-gap-size"] = 3
        settings_file.write_text(json.dumps(settings))
        keys["bindings"] = {"window-focus-next": ["<Super>F6"]}
        keys_file.write_text(json.dumps(keys))
        frames = row.run(act("ConfigReload"))
        assert abs(_gap(frames) - 6) <= 1, frames
        bound = row.shell.eval(
            "JSON.stringify(['window-golden-ratio', 'window-focus-next']"
            f".map((k) => {EXT}.kbdSettings.get_strv(k)))"
        )
        assert bound == [[], ["<Super>F6"]]
