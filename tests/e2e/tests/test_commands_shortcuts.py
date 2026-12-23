"""Every shortcut of the keybindings schema, pressed on the virtual keyboard.

The keys go through Mutter's own keybinding handling, so a pass shows that the shell
has the shortcut registered and that it reaches the right command. Most tests put a
recorder in place of WindowManager.command(): the command is noted and not run, which
keeps one shortcut's effect (a snapped or closed window, a lost focus) out of the next
and makes the whole table quick. What each command then does is in
test_commands_windows.py and test_commands_settings.py.
"""

import json
import os
import re
import xml.etree.ElementTree as ET

import pytest
from framework.constants import FORGE_UUID, Timeout
from framework.wait import WaitTimeoutError, wait_for
from fuzz.engine import EXT_STATE_ACTIVE, EXT_STATE_INACTIVE

EXT = "Main.extensionManager.lookup(%s).stateObj" % json.dumps(FORGE_UUID)
SCHEMA_ID = "org.gnome.shell.extensions.forge.keybindings"
SCHEMA_XML = os.path.join(
    os.path.expanduser("~/.local/share/gnome-shell/extensions"),
    FORGE_UUID,
    "schemas/org.gnome.shell.extensions.forge.gschema.xml",
)
RESIZE_AMOUNT = 23  # not the default, so a shortcut that ignores resize-amount shows

FLOAT = {"mode": "float", "x": "center", "y": "center", "width": 0.65, "height": 0.75}


def _snap(direction, **amount):
    return {"name": "SnapLayoutMove", "direction": direction, **amount}


# The command each shortcut must give Forge, with all of its parameters.
COMMANDS = {
    "window-toggle-float": {"name": "FloatToggle", **FLOAT},
    "window-toggle-always-float": {"name": "FloatClassToggle", **FLOAT},
    **{
        f"window-{verb}-{d}": {"name": verb.capitalize(), "direction": d.capitalize()}
        for verb in ("focus", "swap", "move")
        for d in ("left", "down", "up", "right")
    },
    "con-split-layout-toggle": {"name": "LayoutToggle"},
    "con-split-vertical": {"name": "Split", "orientation": "vertical"},
    "con-split-horizontal": {"name": "Split", "orientation": "horizontal"},
    "con-stacked-layout-toggle": {"name": "LayoutStackedToggle"},
    "con-tabbed-layout-toggle": {"name": "LayoutTabbedToggle"},
    "con-tabbed-showtab-decoration-toggle": {"name": "ShowTabDecorationToggle"},
    "focus-border-toggle": {"name": "FocusBorderToggle"},
    "prefs-tiling-toggle": {"name": "TilingModeToggle"},
    "window-gap-size-increase": {"name": "GapSize", "amount": 1},
    "window-gap-size-decrease": {"name": "GapSize", "amount": -1},
    "workspace-active-tile-toggle": {"name": "WorkspaceActiveTileToggle"},
    "window-reset-sizes": {"name": "WindowResetSizes"},
    "window-golden-ratio": {"name": "WindowGoldenRatio"},
    "prefs-open": {"name": "PrefsOpen"},
    "window-swap-last-active": {"name": "WindowSwapLastActive"},
    "window-focus-next": {"name": "FocusNext"},
    "window-focus-prev": {"name": "FocusPrev"},
    "window-swap-next": {"name": "SwapNext"},
    "window-swap-prev": {"name": "SwapPrev"},
    "window-snap-one-third-right": _snap("Right", amount=1 / 3),
    "window-snap-two-third-right": _snap("Right", amount=2 / 3),
    "window-snap-one-third-left": _snap("Left", amount=1 / 3),
    "window-snap-two-third-left": _snap("Left", amount=2 / 3),
    "window-snap-center": _snap("Center"),
    "prefs-config-reload": {"name": "ConfigReload"},
    "prefs-config-export": {"name": "ConfigExport"},
    "prefs-diagnostics-dump": {"name": "DiagnosticsDump"},
    "window-pointer-to-focus": {"name": "MovePointerToFocus"},
    "workspace-monocle-toggle": {"name": "WorkspaceMonocleToggle"},
    **{
        f"window-resize-{d}-{change}": {
            "name": f"WindowResize{d.capitalize()}",
            "amount": sign * RESIZE_AMOUNT,
        }
        for d in ("left", "right", "top", "bottom")
        for change, sign in (("increase", 1), ("decrease", -1))
    },
    "window-expand": {"name": "WindowExpand", "amount": RESIZE_AMOUNT},
    "window-shrink": {"name": "WindowShrink", "amount": RESIZE_AMOUNT},
}
# These act without a command; each has a test of its own below.
OTHERS = {"prefs-app-launch", "prefs-cheatsheet-toggle", "prefs-lock-screen"}

# A chord nothing in GNOME or Forge uses, pressed to know that the keys before it
# have been handled. (Not Ctrl+Alt+F<n>: X11 reads that as a switch of the console.)
SENTINEL = "<Ctrl><Super>F9"
SPARE = "<Ctrl><Super>F8"


def _defaults():
    """{key: [accelerators]} of the installed schema's shortcut keys."""
    schemas = ET.parse(SCHEMA_XML).getroot().iter("schema")
    schema = next(s for s in schemas if s.get("id") == SCHEMA_ID)
    return {
        k.get("name"): re.findall(r"'([^']+)'", k.findtext("default"))
        for k in schema.iter("key")
        if k.get("type") == "as"
    }


def _press(shell_proxy, accelerator):
    modifiers = [m.lower() for m in re.findall(r"<(\w+)>", accelerator)]
    key = accelerator.rsplit(">", 1)[-1]
    # Mutter reads key names in any case, Clutter's constants have one
    key = {"Period": "period"}.get(key, key)
    shell_proxy.simulate_key_combo("+".join([*modifiers, key]))


class Keys:
    """Press shortcuts and read the commands Forge received."""

    def __init__(self, shell_proxy):
        self._sp = shell_proxy
        self._changed = set()

    def bind(self, key, accelerators):
        """Write a shortcut as `gsettings set` or Preferences would."""
        self._changed.add(key)
        self._sp.eval(f"{EXT}.kbdSettings.set_strv({json.dumps(key)}, {json.dumps(accelerators)})")

    def commands(self):
        """The commands received since the last call."""
        return self._sp.eval("JSON.stringify(globalThis._forgeTestReceived.splice(0))")

    def press_for_command(self, accelerator):
        """Press once and return the commands that arrived."""
        _press(self._sp, accelerator)
        try:
            return wait_for(self.commands, predicate=bool, timeout=1, interval=0.03)
        except WaitTimeoutError:
            return []

    def press_until_bound(self, accelerator):
        """Press until a command arrives: Mutter takes a changed shortcut on a later turn."""
        return wait_for(
            lambda: self.press_for_command(accelerator),
            predicate=bool,
            message=f"{accelerator} never reached Forge",
        )

    def press_unbound(self, accelerators):
        """Press each, then the sentinel; the commands that came before the sentinel's."""
        for accelerator in accelerators:
            _press(self._sp, accelerator)
        before = self._sentinels()
        _press(self._sp, SENTINEL)
        wait_for(self._sentinels, predicate=lambda n: n > before, message="sentinel not seen")
        return self.commands()

    def _sentinels(self):
        return self._sp.eval("globalThis._forgeTestSentinels")

    def restore(self):
        for key in self._changed:
            self._sp.eval(f"{EXT}.kbdSettings.reset({json.dumps(key)})")


@pytest.fixture
def keys(shell_proxy, clean_workspace):
    """Keys, with Forge's commands recorded instead of run."""
    grabbed = shell_proxy.eval(
        """
        (() => {
          const wm = %s.extWm;
          globalThis._forgeTestReceived = [];
          globalThis._forgeTestRecorded = wm;
          wm.command = (action) => { globalThis._forgeTestReceived.push(action); };
          globalThis._forgeTestSentinels = 0;
          const action = global.display.grab_accelerator(%s, Meta.KeyBindingFlags.NONE);
          Main.wm.allowKeybinding(
            Meta.external_binding_name_for_action(action), imports.gi.Shell.ActionMode.ALL);
          const id = global.display.connect('accelerator-activated', (_d, activated) => {
            if (activated === action) globalThis._forgeTestSentinels++;
          });
          globalThis._forgeTestUngrab = () => {
            global.display.disconnect(id);
            global.display.ungrab_accelerator(action);
          };
          return String(action !== Meta.KeyBindingAction.NONE);
        })()
        """
        % (EXT, json.dumps(SENTINEL))
    )
    assert grabbed is True or grabbed == "true", "could not grab the sentinel chord"
    pressed = Keys(shell_proxy)
    try:
        yield pressed
    finally:
        pressed.restore()
        shell_proxy.eval(
            "delete globalThis._forgeTestRecorded.command; delete globalThis._forgeTestRecorded;"
            " globalThis._forgeTestUngrab(); 'ok'"
        )


def _match(actual, expected):
    """Equal commands; amounts such as 1/3 to float precision."""
    if len(actual) != 1:
        return False
    return actual[0] == pytest.approx(expected) if "amount" in expected else actual[0] == expected


def test_every_default_shortcut_sends_its_command(shell_proxy, restore_settings, keys):
    """Each accelerator the schema ships reaches Forge as the documented command."""
    defaults = _defaults()
    assert set(COMMANDS) | OTHERS == set(defaults), "a shortcut without an entry in this test"
    restore_settings.set("resize-amount", RESIZE_AMOUNT)

    wrong = {}
    for key, accelerators in defaults.items():
        if key in OTHERS:
            continue
        for accelerator in accelerators:
            received = keys.press_for_command(accelerator)
            if not _match(received, COMMANDS[key]):
                wrong[f"{key} {accelerator}"] = received
    assert wrong == {}


def test_unbound_shortcuts_work_once_bound(shell_proxy, keys):
    """The actions without a default shortcut take the one the user gives them."""
    unbound = [key for key, accelerators in _defaults().items() if not accelerators]
    assert "workspace-monocle-toggle" in unbound and len(unbound) >= 8, unbound
    for key in unbound:
        keys.bind(key, [SPARE])
        assert _match(keys.press_until_bound(SPARE), COMMANDS[key]), key
        keys.bind(key, [])


def test_changed_shortcut_replaces_the_old_one(shell_proxy, keys):
    """A new value acts at once, the old one no longer does; clearing it unbinds it."""
    assert _match(keys.press_for_command("<Super>g"), COMMANDS["con-split-layout-toggle"])

    keys.bind("con-split-layout-toggle", [SPARE, "<Super>F7"])
    for accelerator in (SPARE, "<Super>F7"):
        assert _match(keys.press_until_bound(accelerator), COMMANDS["con-split-layout-toggle"]), (
            accelerator
        )
    assert keys.press_unbound(["<Super>g"]) == [], "the old shortcut still acts"
    # The others keep theirs
    assert _match(keys.press_for_command("<Super>z"), COMMANDS["con-split-horizontal"])

    keys.bind("con-split-layout-toggle", [])
    # Mutter drops it on a later turn, with the change that binds the next one
    keys.bind("window-focus-next", ["<Super>F6"])
    assert _match(keys.press_until_bound("<Super>F6"), COMMANDS["window-focus-next"])
    assert keys.press_unbound([SPARE, "<Super>F7", "<Super>g"]) == [], "a cleared shortcut acts"


def _set_enabled(shell_proxy, enabled):
    shell_proxy.fuzz_ext_set_enabled(enabled)
    state = EXT_STATE_ACTIVE if enabled else EXT_STATE_INACTIVE
    wait_for(
        shell_proxy.fuzz_ext_state,
        predicate=lambda s: s == state,
        timeout=Timeout.DEFAULT,
        message=f"Forge did not reach extension state {state}",
    )


def _still_registered(shell_proxy):
    """Forge's shortcuts the shell still has; asking Mutter removes them."""
    return shell_proxy.eval(
        "JSON.stringify(%s.filter((k) => global.display.remove_keybinding(k)))"
        % json.dumps(sorted(_defaults()))
    )


def test_disable_removes_the_shortcuts(shell_proxy, keys):
    """Disabling Forge takes every shortcut from the shell, and enabling it gives them back."""
    # Of these GNOME has no use, so pressing them with Forge disabled does nothing
    chords = {"<Super>g": "con-split-layout-toggle", "<Shift><Super>j": "window-move-down"}
    for chord, key in chords.items():
        assert _match(keys.press_for_command(chord), COMMANDS[key]), chord

    _set_enabled(shell_proxy, False)
    try:
        after_disable = keys.press_unbound(chords)
        registered = _still_registered(shell_proxy)
    finally:
        _set_enabled(shell_proxy, True)
    assert after_disable == [], "a shortcut still acts with Forge disabled"
    assert registered == [], "shortcuts left in the shell with Forge disabled"

    # The re-enabled Forge has a new WindowManager: watch that one
    shell_proxy.eval(
        f"{EXT}.extWm.command = (action) => {{ globalThis._forgeTestReceived.push(action); }}; 'ok'"
    )
    try:
        for chord, key in chords.items():
            assert _match(keys.press_until_bound(chord), COMMANDS[key]), chord
    finally:
        shell_proxy.eval(f"delete {EXT}.extWm.command; 'ok'")


def test_shortcuts_act_on_the_focused_window(shell_proxy, two_windows):
    """Nothing recorded or replaced: Super+h and Super+Right move the focus."""
    left, right = two_windows
    shell_proxy.activate_window(right["title"])
    shell_proxy.wait_for_layout_landed()
    for chord, focused in (("<Super>h", left), ("<Super>Right", right)):
        _press(shell_proxy, chord)
        wait_for(
            lambda: shell_proxy.get_focused_window()["title"],
            predicate=lambda title, focused=focused: title == focused["title"],
            message=f"{chord} did not move the focus",
        )


def test_app_launch_shortcut_runs_the_command(shell_proxy, restore_settings, tmp_path, keys):
    """launch-app-command runs with its arguments; a command that isn't there says so in a
    notification; an empty one does nothing."""
    chord = _defaults()["prefs-app-launch"][0]
    launched = tmp_path / "launched here"
    restore_settings.set("launch-app-command", f"touch '{launched}'")
    _press(shell_proxy, chord)
    wait_for(launched.exists, message="the launch command did not run")

    texts = (
        "JSON.stringify(Main.messageTray.getSources().flatMap((s) => s.notifications)"
        ".map((n) => `${n.title} ${n.body ?? n.bannerBodyText}`))"
    )
    restore_settings.set("launch-app-command", "forge-no-such-program --flag")
    try:
        _press(shell_proxy, chord)
        wait_for(
            lambda: shell_proxy.eval(texts),
            predicate=lambda all_: any("forge-no-such-program" in text for text in all_),
            message="no notification about the command that failed",
        )
        shown = len(shell_proxy.eval(texts))
        restore_settings.set("launch-app-command", "")
        keys.press_unbound([chord])
        assert len(shell_proxy.eval(texts)) == shown
    finally:
        shell_proxy.eval(
            "Main.messageTray.getSources().forEach((s) => s.destroy()); 'ok'",
        )


def test_lock_shortcut_locks_the_session(shell_proxy, keys):
    """Super+q asks logind to lock (the container has no lock screen to look at)."""
    shell_proxy.eval(
        """
        (() => {
          const GLib = imports.gi.GLib;
          const spawn = GLib.spawn_command_line_async;
          globalThis._forgeTestSpawned = [];
          GLib.spawn_command_line_async = (line) => globalThis._forgeTestSpawned.push(line);
          globalThis._forgeTestUnspawn = () => { GLib.spawn_command_line_async = spawn; };
          return 'ok';
        })()
        """
    )
    try:
        keys.press_unbound([_defaults()["prefs-lock-screen"][0]])
        spawned = shell_proxy.eval("JSON.stringify(globalThis._forgeTestSpawned)")
    finally:
        shell_proxy.eval("globalThis._forgeTestUnspawn(); 'ok'")
    assert spawned == ["loginctl lock-session"]


SHEET = """
(() => {
  const sheet = Main.layoutManager.uiGroup.get_children()
    .find((a) => a.get_style_class_name?.() === 'forge-cheatsheet' && a.visible);
  if (!sheet) return JSON.stringify(null);
  const rows = {};
  const walk = (actor) => {
    if (actor.get_style_class_name?.() === 'forge-cheatsheet-row') {
      const [chord, text] = actor.get_children().map((label) => label.text);
      rows[text] = chord;
    } else actor.get_children().forEach(walk);
  };
  walk(sheet);
  return JSON.stringify(rows);
})()
"""


def _sheet(shell_proxy):
    """{description: shortcut} of the cheatsheet on screen, or None."""
    rows = shell_proxy.eval(SHEET)
    return rows if isinstance(rows, dict) else None


def _wait_for_sheet(shell_proxy, shown):
    return wait_for(
        lambda: {"rows": _sheet(shell_proxy)},
        predicate=lambda sheet: (sheet["rows"] is not None) == shown,
        message=f"the cheatsheet should {'open' if shown else 'close'}",
    )["rows"]


def test_cheatsheet_lists_the_bound_shortcuts(shell_proxy, keys):
    """Its shortcut opens and closes it, Escape closes it, and it shows what is bound now."""
    toggle = _defaults()["prefs-cheatsheet-toggle"][0]
    keys.bind("con-split-layout-toggle", [SPARE])
    keys.bind("window-toggle-float", [])
    keys.press_until_bound(SPARE)

    _press(shell_proxy, toggle)
    rows = _wait_for_sheet(shell_proxy, True)
    try:
        assert rows["Focus window left"] == "Super+H, Super+\u2190"
        assert rows["Snap 1/3 left"] == "Ctrl+Alt+D"
        assert rows["Toggle split direction"] == "Ctrl+Super+F8"
        bound = [k for k, v in _defaults().items() if v and k != "window-toggle-float"]
        assert len(rows) == len(bound), sorted(rows)
        for unbound in ("Toggle float", "Golden ratio resize", "Toggle monocle mode"):
            assert unbound not in rows
    finally:
        _press(shell_proxy, toggle)
    _wait_for_sheet(shell_proxy, False)

    _press(shell_proxy, toggle)
    _wait_for_sheet(shell_proxy, True)
    _press(shell_proxy, "Escape")
    _wait_for_sheet(shell_proxy, False)
