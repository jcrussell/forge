"""Forge's files (docs/user/config.md, rules.md): what is written, what is read and when,
and that a file Forge could not read is never lost."""

import json
import os

import pytest
from framework.geometry import as_rect, layout_fill_error
from framework.input_simulator import DEFAULT_FLOAT_LAYOUT
from framework.profile import forge_profile
from framework.wait import wait_for

GAP = "window-gap-size-increment"
KEY = "window-focus-left"
FLOAT_WINDOW = {"name": "FloatToggle", **DEFAULT_FLOAT_LAYOUT}
CLASS = "forge-test-window"
OTHER = "forge-test-window-b"


@pytest.fixture
def profile(shell_proxy, clean_workspace):
    yield from forge_profile(shell_proxy)


def _gap(shell_proxy):
    """The space on screen between the two tiles."""
    shell_proxy.wait_for_layout_landed()
    a, b = sorted(as_rect(w["rect"]) for w in shell_proxy.get_windows())
    return b[0] - (a[0] + a[2])


def _tiles(shell_proxy):
    """The titles of the windows that fill the work area, if just some of them do."""
    shell_proxy.wait_for_layout_landed()
    windows = shell_proxy.get_windows()
    area = as_rect(shell_proxy.get_workspace_rect())
    for group in (windows, *[[w] for w in windows]):
        if layout_fill_error([as_rect(w["rect"]) for w in group], area) is None:
            return {w["title"] for w in group}
    return set()


class TestAutoSync:
    def test_changes_reach_the_files(self, profile):
        """With Auto-sync on, a changed setting or shortcut is written, and one put back to
        its default is taken out again. The files hold only changes, as version 2."""
        profile.set("focus-border-radius", "u", 20)
        profile.export()
        assert profile.get("config-file-sync-enabled") is True
        settings = profile.json("settings.json")
        assert settings["version"] == 2
        assert settings["appearance"] == {"focus-border-radius": 20}
        assert profile.json("keybindings.json")["bindings"] == {}

        # One at a time: a change to either writes both files
        def radius_and(**more):
            return lambda s: s["appearance"] == {"focus-border-radius": 20, **more}

        steps = [
            (lambda: profile.set(GAP, "u", 3), "settings.json", radius_and(**{GAP: 3})),
            (
                lambda: profile.set(KEY, "as", ["<Super>F9"], "keybindings"),
                "keybindings.json",
                lambda k: k["bindings"] == {KEY: ["<Super>F9"]},
            ),
            (lambda: profile.reset(GAP), "settings.json", radius_and()),
            (
                lambda: profile.reset(KEY, "keybindings"),
                "keybindings.json",
                lambda k: k["bindings"] == {},
            ),
        ]
        for number, (change, name, written) in enumerate(steps):
            profile.wait_for_auto_sync()
            change()
            wait_for(
                lambda name=name: profile.json(name),
                predicate=written,
                message=f"change {number} did not reach {name}",
            )

    def test_a_change_just_before_forge_stops_is_written(self, profile):
        profile.export()
        profile.set(GAP, "u", 3)
        profile.set_enabled(False)
        assert profile.json("settings.json")["appearance"].get(GAP) == 3
        profile.set_enabled(True)
        assert profile.get(GAP) == 3

    def test_off_leaves_the_files_and_the_newer_settings_alone(self, profile):
        """With Auto-sync off a change stays out of the files, and the older values in them
        do not come back at the next start."""
        profile.set(GAP, "u", 2)
        profile.export()
        profile.wait_for_auto_sync()
        profile.set("config-file-sync-enabled", "b", False)
        files = {n: profile.read(n) for n in ("settings.json", "keybindings.json")}

        profile.set(GAP, "u", 5)
        profile.set(KEY, "as", ["<Super>F9"], "keybindings")
        profile.wait_for_auto_sync()
        profile.restart()

        assert {n: profile.read(n) for n in files} == files
        assert profile.get(GAP) == 5
        assert profile.get(KEY, "keybindings") == ["<Super>F9"]

    def test_an_edit_by_hand_is_not_overwritten_and_applies_at_the_next_start(self, profile):
        """A setting changed in the shell while an edited file waits does not write over it."""
        profile.set(GAP, "u", 2)
        profile.export()
        profile.wait_for_auto_sync()
        edited = {"version": 2, "appearance": {GAP: 6, "window-margin-left": 40}}
        profile.write("settings.json", edited)

        profile.set("window-margin-right", "u", 10)
        profile.wait_for_auto_sync()
        assert profile.json("settings.json") == edited

        profile.restart()
        assert profile.get(GAP) == 6
        assert profile.get("window-margin-left") == 40


class TestReload:
    def test_applies_all_three_files_to_the_screen(self, profile, test_window, launch_window):
        """Super+Shift+R: the gap and the margin change under the open windows, the shortcut
        changes, the rule floats its app, and what the files don't list is at its default."""
        shell = profile.shell
        launch_window(OTHER)
        profile.set("window-margin-top", "u", 60)
        profile.set("window-focus-right", "as", ["<Super>F8"], "keybindings")
        gap = _gap(shell)
        area = as_rect(shell.get_workspace_rect())

        def top():
            return min(w["rect"]["y"] for w in shell.get_windows()) - area[1]

        assert top() >= 60, "precondition: the margin is not on screen"

        profile.write("settings.json", {"version": 2, "appearance": {GAP: 5}})
        profile.write("keybindings.json", {"version": 2, "bindings": {KEY: ["<Super>F9"]}})
        profile.reload()
        assert _gap(shell) >= gap + 20
        assert top() < 60, "the margin the file does not list is still there"
        assert profile.get(KEY, "keybindings") == ["<Super>F9"]
        assert profile.get("window-focus-right", "keybindings") != ["<Super>F8"]

        profile.write("rules.json", {"overrides": [{"wmClass": OTHER, "mode": "float"}]})
        profile.reload()
        assert _tiles(shell) == {test_window["title"]}

    def test_a_change_after_a_reload_reaches_the_file(self, profile):
        profile.export()
        profile.write("settings.json", {"version": 2, "appearance": {GAP: 6}})
        profile.reload()
        assert profile.get(GAP) == 6
        profile.wait_for_auto_sync()

        profile.set(GAP, "u", 3)
        profile.wait_for_auto_sync()
        assert profile.json("settings.json")["appearance"] == {GAP: 3}

    def test_what_forge_cannot_use_stays_in_the_file(self, profile):
        """A mistyped name or section, and a value outside its key's range, with changes after."""
        profile.export()
        written = {
            "version": 2,
            "behavior": {"auto-split-enable": True},
            "appearance": {"window-gap-size": 40, "window-margin-left": 7},
            "appearence": {GAP: 6},
        }
        profile.write("settings.json", written)
        profile.reload()
        assert profile.get("window-margin-left") == 7
        for gap in (3, 4):
            profile.set(GAP, "u", gap)
            profile.wait_for_auto_sync()
        file = profile.json("settings.json")
        assert file["behavior"] == written["behavior"]
        assert file["appearence"] == written["appearence"]
        assert file["appearance"] == {**written["appearance"], GAP: 4}


BROKEN = {
    "cut short": '{"version": 2, "appearance": {',
    "empty": "",
    "a list": "[]",
    "a group of the wrong type": '{"version": 2, "appearance": [], "bindings": [], "behavior": 1}',
}


class TestFilesForgeCannotRead:
    @pytest.mark.parametrize("text", BROKEN.values(), ids=BROKEN)
    def test_auto_sync_does_not_write_over_a_broken_file(self, profile, text):
        """Not on the first change nor on a later one, and an export by hand does."""
        profile.export()
        profile.write("settings.json", text)
        profile.restart()
        for gap in (3, 4):
            profile.set(GAP, "u", gap)
            profile.wait_for_auto_sync()
            assert profile.read("settings.json") == text

        profile.export()
        assert profile.json("settings.json")["appearance"] == {GAP: 4}

    def test_read_only_files_stay_as_they_are(self, profile):
        """Read-only files (a dotfiles repo, the Nix store) apply; an export over them fails,
        does not turn Auto-sync on, and leaves them alone."""
        text = json.dumps({"version": 2, "appearance": {GAP: 6}})
        profile.write("settings.json", text)
        os.chmod(profile.path("settings.json"), 0o444)
        profile.restart()
        assert profile.get(GAP) == 6

        profile.set(GAP, "u", 3)
        profile.export()
        assert profile.read("settings.json") == text
        assert profile.get("config-file-sync-enabled") is False
        assert profile.get(GAP) == 3

    @pytest.mark.parametrize(
        "text",
        ['{"overrides": [', "[]", '{"overrides": {}}'],
        ids=["cut short", "a list", "a group of the wrong type"],
    )
    def test_broken_rules_fall_back_to_the_defaults_and_are_kept(
        self, profile, test_window, launch_window, text
    ):
        """The defaults apply, and the file is copied to rules.json.bak before Forge writes
        its first rule over it."""
        shell = profile.shell
        profile.write("rules.json", text)
        profile.reload()
        launch_window("zoom", [])
        assert _tiles(shell) == {test_window["title"]}, "a default rule did not apply"
        assert profile.read("rules.json") == text

        shell.activate_window(test_window["title"])
        shell.invoke_forge_action(FLOAT_WINDOW)
        shell.wait_for_layout_landed()
        assert _tiles(shell) == set(), "the toggle did not float the window"
        assert profile.read("rules.json.bak") == text
        assert profile.json("rules.json")["overrides"] == [
            {"wmClass": CLASS, "wmId": test_window["id"], "mode": "float"}
        ]

    def test_rules_with_a_malformed_entry_are_backed_up(self, profile, test_window, launch_window):
        """The good rule applies. Forge's next write drops the bad one, so the file as the
        user wrote it goes to rules.json.bak."""
        shell = profile.shell
        good = {"wmClass": OTHER, "mode": "float"}
        text = json.dumps({"overrides": [good, {"wmClass": 5, "mode": "float"}]})
        profile.write("rules.json", text)
        profile.reload()
        launch_window(OTHER)
        assert _tiles(shell) == {test_window["title"]}
        assert not profile.path("rules.json.bak").exists()

        shell.activate_window(test_window["title"])
        shell.invoke_forge_action(FLOAT_WINDOW)
        assert profile.read("rules.json.bak") == text
        assert profile.json("rules.json")["overrides"][0] == good

    @pytest.mark.parametrize("mode", [0o000, 0o444], ids=["unreadable", "read-only"])
    def test_rules_forge_may_not_write_are_left_alone(self, profile, test_window, mode):
        """The toggle still floats the window for now."""
        shell = profile.shell
        text = json.dumps({"overrides": [{"wmClass": OTHER, "mode": "float"}]})
        profile.write("rules.json", text)
        os.chmod(profile.path("rules.json"), mode)
        profile.reload()
        assert _tiles(shell) == {test_window["title"]}

        shell.activate_window(test_window["title"])
        shell.invoke_forge_action(FLOAT_WINDOW)
        shell.wait_for_layout_landed()

        assert _tiles(shell) == set(), "the toggle did not float the window"
        os.chmod(profile.path("rules.json"), 0o644)
        assert profile.read("rules.json") == text


class TestSymlinks:
    def test_linked_files_are_written_in_the_repo(self, profile, test_window, tmp_path):
        """rules.json and keybindings.json linked one by one (settings.json and overrides.css
        have their tests in test_config_reload.py)."""
        shell = profile.shell
        profile.write("rules.json", {"overrides": []})
        profile.write("keybindings.json", {"version": 2, "bindings": {KEY: ["<Super>F9"]}})
        rules = profile.link_into_repo("rules.json", tmp_path)
        keys = profile.link_into_repo("keybindings.json", tmp_path)
        profile.restart()
        assert profile.get(KEY, "keybindings") == ["<Super>F9"], "the linked file was not read"

        shell.activate_window(test_window["title"])
        shell.invoke_forge_action(FLOAT_WINDOW)
        profile.set(KEY, "as", ["<Super>F10"], "keybindings")
        profile.export()

        assert profile.path("rules.json").is_symlink()
        assert profile.path("keybindings.json").is_symlink()
        assert json.loads(rules.read_text())["overrides"][0]["wmId"] == test_window["id"]
        assert json.loads(keys.read_text())["bindings"] == {KEY: ["<Super>F10"]}

    def test_linked_directory(self, profile, test_window, tmp_path):
        """The whole of ~/.config/forge linked into a repo."""
        shell = profile.shell
        repo = tmp_path / "forge"
        repo.mkdir()
        (repo / "settings.json").write_text(
            json.dumps({"version": 2, "appearance": {GAP: 6}}), encoding="utf-8"
        )
        profile.dir.rmdir()
        profile.dir.symlink_to(repo)
        profile.restart()
        assert profile.get(GAP) == 6, "the file in the linked directory was not read"

        shell.activate_window(test_window["title"])
        shell.invoke_forge_action(FLOAT_WINDOW)
        profile.set("focus-border-radius", "u", 20)
        profile.export()

        assert profile.dir.is_symlink()
        assert sorted(p.name for p in repo.iterdir()) == [
            "keybindings.json",
            "overrides.css",
            "rules.json",
            "settings.json",
        ]
