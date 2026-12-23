"""The user's Forge profile: the files in ~/.config/forge and the stored settings.

forge_profile() hands a test a fresh profile (no files, the session's settings), a
ForgeProfile to edit it with as a user would, and puts everything back afterwards.
"""

import json
import os
import shutil
import tempfile
from pathlib import Path

from .constants import FORGE_UUID, Timeout
from .wait import wait_for

EXT_STATE_ACTIVE = 1
EXT_STATE_INACTIVE = 2

FORGE = "Main.extensionManager.lookup(%s).stateObj" % json.dumps(FORGE_UUID)
SCHEMAS = (
    "({ settings: %(ext)s.getSettings(),"
    " keybindings: %(ext)s.getSettings('org.gnome.shell.extensions.forge.keybindings') })"
) % {"ext": FORGE}
# What GNOME's own settings were before Forge changed them: this session's, never a profile's.
NOT_A_USERS = ["gnome-overrides-snapshot"]


class ForgeProfile:
    """Edits the profile, and tells Forge to read it the ways a user can."""

    def __init__(self, shell_proxy):
        self.shell = shell_proxy
        self.dir = Path(shell_proxy.get_config_dir())
        assert self.dir.name == "forge", f"could not resolve Forge's config dir: {self.dir}"

    # --- files ---

    def path(self, name) -> Path:
        return self.dir / name

    def read(self, name) -> str:
        return self.path(name).read_text(encoding="utf-8")

    def json(self, name):
        return json.loads(self.read(name))

    def write(self, name, content) -> None:
        """Write a file by hand: text as it is, anything else as JSON."""
        path = self.path(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        text = content if isinstance(content, str) else json.dumps(content, indent=2)
        path.write_text(text, encoding="utf-8")

    def link_into_repo(self, name, repo) -> Path:
        """Keep `name` in `repo`, linked from the config directory. Returns the repo's file."""
        target = Path(repo) / name
        target.write_text(self.read(name) if self.path(name).exists() else "")
        self.path(name).unlink(missing_ok=True)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.path(name).symlink_to(target)
        return target

    # --- settings ---

    def get(self, key, schema="settings"):
        """The value of a setting ("settings") or a shortcut ("keybindings")."""
        return self.shell.eval(
            f"JSON.stringify([{SCHEMAS}.{schema}.get_value({json.dumps(key)}).recursiveUnpack()])"
        )[0]

    def set(self, key, type_string, value, schema="settings") -> None:
        """Change a setting or a shortcut through the running extension."""
        obj = "settings" if schema == "settings" else "kbdSettings"
        self.shell.eval(
            f"{FORGE}.{obj}.set_value({json.dumps(key)},"
            f" new imports.gi.GLib.Variant({json.dumps(type_string)}, {json.dumps(value)}))"
        )
        self.shell.wait_for_forge_settled()

    def reset(self, key, schema="settings") -> None:
        obj = "settings" if schema == "settings" else "kbdSettings"
        self.shell.eval(f"{FORGE}.{obj}.reset({json.dumps(key)})")
        self.shell.wait_for_forge_settled()

    def stored(self) -> dict:
        """Every value the user's dconf holds: {schema: {key: GVariant text}}."""
        return self.shell.eval(
            "JSON.stringify(Object.fromEntries(Object.entries(%s).map(([name, s]) => [name,"
            " Object.fromEntries(s.settings_schema.list_keys()"
            ".filter((k) => !%s.includes(k) && s.get_user_value(k) !== null)"
            ".map((k) => [k, s.get_user_value(k).print(true)]))])))"
            % (SCHEMAS, json.dumps(NOT_A_USERS))
        )

    def store(self, values) -> None:
        """Make dconf hold exactly `values` (as stored() returns them). A key this release
        does not have stays out, as dconf would leave it unread."""
        self.shell.eval(
            "(() => { const values = %s; for (const [name, s] of Object.entries(%s))"
            " for (const k of s.settings_schema.list_keys()) {"
            " if (%s.includes(k)) continue;"
            " const text = values[name]?.[k];"
            " if (text === undefined) s.reset(k);"
            " else s.set_value(k, imports.gi.GLib.Variant.parse(null, text, null, null)); } })()"
            % (json.dumps(values), SCHEMAS, json.dumps(NOT_A_USERS))
        )

    # --- telling Forge ---

    def reload(self) -> None:
        """Super+Shift+R."""
        self.shell.invoke_forge_action({"name": "ConfigReload"})
        self.shell.wait_for_layout_landed()

    def export(self) -> None:
        """Preferences > Portability > Export current settings; turns Auto-sync on."""
        self.shell.invoke_forge_action({"name": "ConfigExport"})

    def wait_for_auto_sync(self) -> None:
        """Wait until no auto-sync export is due (half a second after a change)."""
        due = (
            "(() => { const sync = %s.configSync;"
            " return String(sync._timers ? sync._timers.has('export')"
            " : sync._exportDebounceId !== null); })()" % FORGE
        )
        wait_for(
            lambda: str(self.shell.eval(due)).lower(),
            predicate=lambda v: v == "false",
            message="the auto-sync export did not run",
        )

    def set_enabled(self, enabled) -> None:
        self.shell.fuzz_ext_set_enabled(enabled)
        state = EXT_STATE_ACTIVE if enabled else EXT_STATE_INACTIVE
        wait_for(
            self.shell.fuzz_ext_state,
            predicate=lambda s: s == state,
            timeout=Timeout.DEFAULT,
            message=f"Forge did not reach extension state {state}",
        )

    def restart(self, while_off=None) -> None:
        """Turn Forge off and on again, as a new login does; `while_off` runs in between."""
        self.set_enabled(False)
        try:
            if while_off:
                while_off()
        finally:
            self.set_enabled(True)
        self.shell.wait_for_layout_landed()


def forge_profile(shell_proxy):
    """Fixture body: yield a ForgeProfile over an empty config directory with Auto-sync off,
    then restore the session's files and settings."""
    profile = ForgeProfile(shell_proxy)
    stored = profile.stored()
    with tempfile.TemporaryDirectory(prefix="forge-profile-") as kept:
        copy = Path(kept) / "forge"
        if profile.dir.exists():
            shutil.copytree(profile.dir, copy, symlinks=True)

        def clear():
            _make_writable(profile.dir)
            if profile.dir.is_symlink():
                profile.dir.unlink()
            elif profile.dir.exists():
                shutil.rmtree(profile.dir)

        clear()
        profile.dir.mkdir(parents=True)
        try:
            shell_proxy.set_setting("config-file-sync-enabled", "b", False)
            profile.reload()
            yield profile
        finally:

            def put_back():
                clear()
                if copy.exists():
                    # copytree keeps the mtimes, which tell Forge it wrote the files itself
                    shutil.copytree(copy, profile.dir, symlinks=True)
                profile.store(stored)

            if shell_proxy.fuzz_ext_state() == EXT_STATE_ACTIVE:
                profile.restart(put_back)
            else:
                put_back()
                profile.set_enabled(True)


def _make_writable(directory) -> None:
    """Undo what a test took away from a file or folder of its own."""
    if directory.exists():
        os.chmod(directory, 0o755)
        for path in directory.rglob("*"):
            if not path.is_symlink():
                os.chmod(path, 0o755 if path.is_dir() else 0o644)
