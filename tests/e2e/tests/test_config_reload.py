"""Config sync E2E tests: ConfigReload (forge-a34.5) and ConfigExport (forge-og5).

ConfigReload re-reads rules.json into the WindowManager's cached
windowProps; ConfigExport writes the current GSettings to portable config files.
"""

import contextlib
import json
import os

from framework.constants import FORGE_UUID, Timeout
from framework.wait import wait_for
from fuzz.engine import EXT_STATE_ACTIVE, EXT_STATE_INACTIVE

# A wmClass that does not exist in the bundled config/windows.json, so its
# presence in the WM's overrides is unambiguous proof the file was re-read.
PROBE_CLASS = "ForgeReloadProbe"


@contextlib.contextmanager
def _windows_json(shell_proxy, edit):
    """Rewrite the user's rules.json with edit(data); restore the file and
    reload afterwards so the change does not leak into later tests."""
    config_dir = shell_proxy.get_config_dir()
    assert config_dir, "could not resolve Forge config dir from the extension"
    win_json = os.path.join(config_dir, "rules.json")
    original = None
    if os.path.exists(win_json):
        with open(win_json, encoding="utf-8") as f:
            original = f.read()
    try:
        os.makedirs(os.path.dirname(win_json), exist_ok=True)
        data = edit(json.loads(original) if original else {"overrides": []})
        with open(win_json, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
        yield
    finally:
        if original is not None:
            with open(win_json, "w", encoding="utf-8") as f:
                f.write(original)
        elif os.path.exists(win_json):
            os.remove(win_json)
        shell_proxy.invoke_forge_action({"name": "ConfigReload"})


def _read(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def _write(path, content):
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(content)


def _set_forge_enabled(shell_proxy, enabled):
    shell_proxy.fuzz_ext_set_enabled(enabled)
    state = EXT_STATE_ACTIVE if enabled else EXT_STATE_INACTIVE
    wait_for(
        shell_proxy.fuzz_ext_state,
        predicate=lambda s: s == state,
        timeout=Timeout.DEFAULT,
        message=f"Forge did not reach extension state {state}",
    )


def _float_rule_in_windows_json(shell_proxy, wm_class):
    """Add a class float rule to the user's rules.json for the duration."""

    def edit(data):
        data.setdefault("overrides", []).append({"wmClass": wm_class, "mode": "float"})
        return data

    return _windows_json(shell_proxy, edit)


class TestConfigReload:
    def test_reload_reapplies_windows_json(self, shell_proxy):
        """ConfigReload should refresh the WM's cached overrides from rules.json.

        configMgr.windowProps re-parses the file on every read, but the WM keeps a
        cached copy (ext.extWm.windowProps) that only refreshes on reload. So we
        edit the user's rules.json, confirm the WM hasn't picked it up yet, trigger
        ConfigReload, and confirm it has.
        """
        # Baseline: the probe override is absent from the WM's cached overrides.
        assert PROBE_CLASS not in shell_proxy.get_wm_override_classes()

        with _float_rule_in_windows_json(shell_proxy, PROBE_CLASS):
            # The file changed, but nothing has told the WM to reload — its cached
            # overrides must NOT include the probe yet.
            assert PROBE_CLASS not in shell_proxy.get_wm_override_classes(), (
                "WM should not see the new override before ConfigReload"
            )

            shell_proxy.invoke_forge_action({"name": "ConfigReload"})

            # Now the WM's cached overrides must include the probe (file re-read).
            classes = wait_for(
                shell_proxy.get_wm_override_classes,
                predicate=lambda cs: PROBE_CLASS in cs,
                message="ConfigReload should re-read rules.json into the WM cache",
            )
            assert PROBE_CLASS in classes

    def test_reload_applies_a_new_rule_to_open_windows(self, shell_proxy, two_windows):
        """A rule added to rules.json floats the app's open windows on reload,
        not only at the next unrelated render."""
        wm_class = two_windows[0].get("wmClass")
        assert shell_proxy.count_tiled_windows_of_class(wm_class) == 2

        with _float_rule_in_windows_json(shell_proxy, wm_class):
            shell_proxy.invoke_forge_action({"name": "ConfigReload"})
            tiled = wait_for(
                lambda: shell_proxy.count_tiled_windows_of_class(wm_class),
                predicate=lambda n: n == 0,
                message="open windows did not follow the reloaded rule",
            )
            assert tiled == 0


class TestOverridesSymlink:
    def test_css_change_writes_through_a_symlinked_overrides_css(self, shell_proxy):
        """An overrides.css linked from a dotfiles repo stays a link when the theme
        manager saves a change: the change lands in the repo's file."""
        theme = "Main.extensionManager.lookup(%s).stateObj.theme" % json.dumps(FORGE_UUID)
        link = shell_proxy.eval(f"{theme}.configMgr.overridesFile.get_path()")
        config_dir = shell_proxy.get_config_dir()
        repo = os.path.join(os.path.dirname(config_dir), "forge-dotfiles-probe")
        target = os.path.join(repo, "overrides.css")
        saved = _read(link) if os.path.exists(link) else None
        edit = '"%s", "border-width", "%s"'
        try:
            os.makedirs(repo, exist_ok=True)
            _write(target, saved or "")
            if os.path.lexists(link):
                os.remove(link)
            os.makedirs(os.path.dirname(link), exist_ok=True)
            os.symlink(target, link)

            assert shell_proxy.eval(
                f"{theme}.setCssProperty({edit % ('.window-tiled-border', '7px')})"
            )

            assert os.path.islink(link), "the save replaced the symlink with a regular file"
            assert "border-width: 7px" in _read(target)
        finally:
            shell_proxy.eval(f'{theme}.removeCssOverride(".window-tiled-border", "border-width")')
            if os.path.lexists(link):
                os.remove(link)
            if saved is not None:
                _write(link, saved)
            if os.path.exists(target):
                os.remove(target)
            if os.path.isdir(repo):
                os.rmdir(repo)


class TestConfigExport:
    def test_export_writes_portable_config(self, shell_proxy, restore_settings):
        """ConfigExport should write settings.json + keybindings.json and flip sync on.

        ConfigExport -> configSync.enablePortableConfig() -> exportAll(), which
        writes both portable files into confDir/config and sets
        config-file-sync-enabled=true (config-sync.js).
        """
        config_dir = shell_proxy.get_config_dir()
        assert config_dir, "could not resolve Forge config dir from the extension"
        settings_json = os.path.join(config_dir, "settings.json")
        keybindings_json = os.path.join(config_dir, "keybindings.json")

        # Capture prior state so the test leaves no portable config behind.
        saved = {}
        for path in (settings_json, keybindings_json):
            saved[path] = open(path, encoding="utf-8").read() if os.path.exists(path) else None
        # Recording the flag via restore_settings ensures it's reset on teardown.
        restore_settings.set("config-file-sync-enabled", False)

        try:
            shell_proxy.invoke_forge_action({"name": "ConfigExport"})

            for path in (settings_json, keybindings_json):
                assert os.path.exists(path), f"ConfigExport should write {path}"
            wait_for(
                lambda: restore_settings.get("config-file-sync-enabled"),
                predicate=bool,
                message="ConfigExport should enable config-file-sync-enabled",
            )
        finally:
            for path, content in saved.items():
                if content is None:
                    if os.path.exists(path):
                        os.remove(path)
                else:
                    with open(path, "w", encoding="utf-8") as f:
                        f.write(content)

    def test_portable_files_hold_only_changed_keys(self, shell_proxy, restore_settings):
        """forge-exgz: export writes only keys the user changed, and importing a key at
        its default resets it instead of storing the default as the user's value."""
        config_dir = shell_proxy.get_config_dir()
        assert config_dir, "could not resolve Forge config dir from the extension"
        paths = [os.path.join(config_dir, f"{n}.json") for n in ("settings", "keybindings")]
        saved = {p: open(p, encoding="utf-8").read() if os.path.exists(p) else None for p in paths}
        restore_settings.set("config-file-sync-enabled", False)
        restore_settings.set("focus-border-radius", 20)

        def stored_at_default(keys):
            """Of `keys`, those dconf holds no value for, or holds the default for."""
            js = (
                "(() => { const s = Main.extensionManager.lookup(%s).stateObj.settings;"
                " return JSON.stringify(%s.filter((k) => { const u = s.get_user_value(k);"
                " return !u || u.equal(s.get_default_value(k)); })); })()"
            ) % (json.dumps(FORGE_UUID), json.dumps(keys))
            return shell_proxy.eval(js)

        try:
            shell_proxy.invoke_forge_action({"name": "ConfigExport"})
            with open(paths[0], encoding="utf-8") as f:
                exported = json.load(f)
            keys = [k for group in exported.values() if isinstance(group, dict) for k in group]
            assert "focus-border-radius" in keys
            assert stored_at_default(keys) == [], "export wrote keys at their default"

            # The same file with the radius back at its default. Import resets every
            # key a file doesn't list, so keep the rest (the session's logging keys).
            exported["appearance"]["focus-border-radius"] = 14
            with open(paths[0], "w", encoding="utf-8") as f:
                json.dump(exported, f)
            shell_proxy.invoke_forge_action({"name": "ConfigReload"})
            wait_for(
                lambda: stored_at_default(["focus-border-radius"]),
                predicate=lambda left: left == ["focus-border-radius"],
                message="importing the default should reset the key, not store it",
            )
        finally:
            for path, content in saved.items():
                if content is None:
                    if os.path.exists(path):
                        os.remove(path)
                else:
                    with open(path, "w", encoding="utf-8") as f:
                        f.write(content)

    def test_export_writes_through_a_symlinked_file(self, shell_proxy, restore_settings):
        """A settings.json linked from a dotfiles repo stays a link when Forge writes
        it: the export lands in the repo's file."""
        config_dir = shell_proxy.get_config_dir()
        assert config_dir, "could not resolve Forge config dir from the extension"
        link = os.path.join(config_dir, "settings.json")
        repo = os.path.join(os.path.dirname(config_dir), "forge-dotfiles-probe")
        target = os.path.join(repo, "settings.json")
        saved = _read(link) if os.path.exists(link) else None
        restore_settings.set("config-file-sync-enabled", False)
        restore_settings.set("focus-border-radius", 20)
        try:
            os.makedirs(repo, exist_ok=True)
            _write(target, "{}")
            if os.path.lexists(link):
                os.remove(link)
            os.makedirs(os.path.dirname(link), exist_ok=True)
            os.symlink(target, link)

            shell_proxy.invoke_forge_action({"name": "ConfigExport"})

            assert os.path.islink(link), "export replaced the symlink with a regular file"
            assert json.loads(_read(target))["appearance"]["focus-border-radius"] == 20
        finally:
            if os.path.lexists(link):
                os.remove(link)
            if saved is not None:
                _write(link, saved)
            if os.path.exists(target):
                os.remove(target)
            if os.path.isdir(repo):
                os.rmdir(repo)

    def test_bundled_rules_apply_under_the_users_file(self, shell_proxy):
        """forge-2rpc: rules.json holds only the user's side: their rules apply,
        every bundled rule applies too, and one listed in disabledDefaults doesn't."""
        user_side = {
            "overrides": [{"wmClass": PROBE_CLASS, "mode": "float"}],
            "disabledDefaults": [{"wmClass": "zoom", "mode": "float"}],
        }
        with _windows_json(shell_proxy, lambda _data: user_side):
            shell_proxy.invoke_forge_action({"name": "ConfigReload"})
            classes = wait_for(
                shell_proxy.get_wm_override_classes,
                predicate=lambda cs: PROBE_CLASS in cs,
                message="ConfigReload did not apply rules.json",
            )
            assert "Conky" in classes, "a bundled rule was not applied"
            assert "zoom" not in classes, "a disabled bundled rule still applies"

    def test_legacy_windows_json_migrates_on_enable(self, shell_proxy):
        """forge-2rpc: a pre-v2026.12 config/windows.json (a full copy of the bundled
        rules of its release) becomes rules.json on the next start. Here a v48 copy:
        a default the user deleted from it stays off, their own rule stays, and the
        rules bundled since v48 (the Brave tile rule among them) apply."""
        config_dir = shell_proxy.get_config_dir()
        folder = os.path.join(config_dir, "config")
        paths = {
            "rules.json": os.path.join(config_dir, "rules.json"),
            "windows.json": os.path.join(folder, "windows.json"),
        }
        paths["migrated"] = paths["windows.json"] + ".migrated"
        saved = {k: _read(p) for k, p in paths.items() if os.path.exists(p)}
        legacy_table = shell_proxy.eval(
            "Main.extensionManager.lookup(%s).stateObj.configMgr"
            ".legacyWindowRulesFile.get_path()" % json.dumps(FORGE_UUID)
        )
        releases = json.loads(_read(legacy_table))["releases"]
        v48 = next(r["rules"] for r in releases if r["release"].startswith("v48"))
        conky = {"wmClass": "Conky", "mode": "float"}
        assert conky in v48 and not any(r.get("wmClass") == "Brave-browser" for r in v48)
        copy = [r for r in v48 if r != conky] + [{"wmClass": PROBE_CLASS, "mode": "float"}]
        try:
            if os.path.exists(paths["rules.json"]):
                os.remove(paths["rules.json"])
            os.makedirs(folder, exist_ok=True)
            _write(paths["windows.json"], json.dumps({"overrides": copy}))

            _set_forge_enabled(shell_proxy, False)
            _set_forge_enabled(shell_proxy, True)

            classes = wait_for(
                shell_proxy.get_wm_override_classes,
                predicate=lambda cs: PROBE_CLASS in cs,
                message="the user's rule from windows.json was not migrated",
            )
            assert "Conky" not in classes, "a default the user deleted came back"
            assert "Brave-browser" in classes, "a rule bundled since v48 was not applied"
            migrated = json.loads(_read(paths["rules.json"]))
            assert "docs/user/rules.md" in migrated.pop("$comment"), migrated
            assert migrated == {
                "overrides": [{"wmClass": PROBE_CLASS, "mode": "float"}],
                "disabledDefaults": [conky],
            }, migrated
            assert not os.path.exists(paths["windows.json"])
            assert os.path.exists(paths["migrated"])
        finally:
            for key, path in paths.items():
                if key in saved:
                    _write(path, saved[key])
                elif os.path.exists(path):
                    os.remove(path)
            _set_forge_enabled(shell_proxy, False)
            _set_forge_enabled(shell_proxy, True)

    def test_old_layout_moves_up_on_enable(self, shell_proxy, restore_settings):
        """config/keybindings.json moves up to ~/.config/forge on enable. A settings.json
        already there wins: the old one is renamed .migrated, unread, and enable()
        reports it in a notification without failing."""
        config_dir = shell_proxy.get_config_dir()
        old = {
            n: os.path.join(config_dir, "config", f"{n}.json") for n in ("settings", "keybindings")
        }
        new = {n: os.path.join(config_dir, f"{n}.json") for n in old}
        aside = old["settings"] + ".migrated"
        touched = [*old.values(), *new.values(), aside]
        saved = {p: _read(p) for p in touched if os.path.exists(p)}
        restore_settings.set("config-file-sync-enabled", False)
        try:
            for path in touched:
                if os.path.exists(path):
                    os.remove(path)
            # The session's own settings, so whatever startup imports changes nothing.
            shell_proxy.invoke_forge_action({"name": "ConfigExport"})
            restore_settings.set("config-file-sync-enabled", False)
            keybindings = _read(new["keybindings"])
            os.makedirs(os.path.dirname(old["settings"]), exist_ok=True)
            os.replace(new["keybindings"], old["keybindings"])
            _write(old["settings"], '{"version": 1, "old": true}')
            current = _read(new["settings"])

            _set_forge_enabled(shell_proxy, False)
            _set_forge_enabled(shell_proxy, True)

            assert restore_settings.get("config-version") == 1
            assert _read(new["keybindings"]) == keybindings
            assert not os.path.exists(old["keybindings"])
            assert _read(new["settings"]) == current, "the newer file was overwritten"
            assert _read(aside) == '{"version": 1, "old": true}'
            titles = shell_proxy.eval(
                "JSON.stringify(Main.messageTray.getSources()"
                ".flatMap((s) => s.notifications.map((n) => `${n.title}\\n${n.body ?? n.bannerBodyText}`)))"
            )
            assert any(aside in t for t in titles), titles
        finally:
            for path in touched:
                if path in saved:
                    _write(path, saved[path])
                elif os.path.exists(path):
                    os.remove(path)
            _set_forge_enabled(shell_proxy, False)
            _set_forge_enabled(shell_proxy, True)
