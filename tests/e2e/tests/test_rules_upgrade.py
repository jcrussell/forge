"""A profile one release wrote, opened by another: the rules, settings, shortcuts and theme are
still there, on screen as well as in the files.

data/profiles/<release>/ holds what that release left after a user session: the files of
~/.config/forge, and profile.json with the stored settings and the files' times (Forge compares
those to tell a file it wrote from one edited since). Every profile is opened by whichever Forge
is under test, so running the suite on an older release tests the way back. "unreleased" is what
main wrote after v2026.12.0: the same files, with overrides.css in another order.

To write a profile, run test_write_profile on that release and copy the result:

    FORGE_E2E_WRITE_PROFILE=v2026.12.0  ->  e2e-results/profiles/v2026.12.0/
"""

import json
import os
import shutil
from pathlib import Path

import pytest
from framework.geometry import as_rect, layout_fill_error
from framework.input_simulator import DEFAULT_FLOAT_LAYOUT
from framework.profile import FORGE, forge_profile
from framework.wait import wait_for, wait_for_layout

PROFILES = Path(__file__).resolve().parent.parent / "data" / "profiles"
WRITE = os.environ.get("FORGE_E2E_WRITE_PROFILE")

FLOATED = "forge-test-window-b"  # the user always floats this app
SETTINGS = {
    "window-gap-size-increment": ("u", 3),
    "window-margin-top": ("u", 30),
    "focus-border-radius": ("u", 8),
    "tabbed-tab-margin": ("u", 4),
    "stacked-tab-bar-height": ("u", 50),
    "resize-amount": ("u", 25),
    "auto-split-enabled": ("b", True),
    "split-border-toggle": ("b", False),
    "launch-app-command": ("s", "true"),
    "workspace-skip-tile": ("s", "1"),
}
SHORTCUTS = {
    "window-focus-left": ("as", ["<Super>F9"]),
    "window-focus-right": ("as", []),
    "mod-mask-mouse-tile": ("s", "Ctrl"),
}
LATER = ("window-margin-left", "u", 44)  # changed after Auto-sync was turned off
# Forge's own notes, which each start may rewrite
BOOKKEEPING = {
    "config-last-export",
    "config-last-import",
    "config-sync-mtimes",
    "config-version",
    "css-updated",
    "window-overrides-reload-trigger",
}
COLOURS = {
    (".window-tiled-border", "border-color"): "rgb(1, 2, 3)",
    (".window-tiled-border", "border-width"): "5px",
    (".window-tabbed-tab-active", "background-color"): "rgb(4, 5, 6)",
}
RADIUS_SELECTORS = [
    *(f".window-{k}-border" for k in ("tiled", "split", "stacked", "tabbed", "floated")),
    *(f".window-tilepreview-{k}" for k in ("tiled", "stacked", "swap", "tabbed")),
]
MY_CSS = "/* mine */\n.window-tilepreview-swap {\n  border-width: 4px;\n}"
TITLE_RULE = {"wmTitle": "Splash of colour", "mode": "float"}


@pytest.fixture
def profile(shell_proxy, clean_workspace):
    yield from forge_profile(shell_proxy)


def _press(shell_proxy, action, window):
    shell_proxy.activate_window(window["title"])
    shell_proxy.wait_for_forge_settled()
    shell_proxy.invoke_forge_action({"name": action, **DEFAULT_FLOAT_LAYOUT})
    shell_proxy.wait_for_layout_landed()


@pytest.mark.skipif(not WRITE, reason="writes a fixture: set FORGE_E2E_WRITE_PROFILE")
def test_write_profile(profile, launch_window):
    """The user session behind each profile."""
    shell = profile.shell
    profile.restart(lambda: profile.store({}))

    # Preferences > Windows, and the toggles
    profile.write("rules.json", {"overrides": [TITLE_RULE]})
    profile.reload()
    one_window = launch_window()
    for wm_class in (FLOATED, "zoom"):
        _press(shell, "FloatClassToggle", launch_window(wm_class, []))
    _press(shell, "FloatToggle", one_window)

    # Preferences > Appearance, which writes a change of radius or margin to the CSS itself
    for key, (kind, value) in SETTINGS.items():
        profile.set(key, kind, value)
    for key, (kind, value) in SHORTCUTS.items():
        profile.set(key, kind, value, "keybindings")
    colours = {
        **COLOURS,
        **{(s, "border-radius"): "8px" for s in RADIUS_SELECTORS},
        (".window-tabbed-tab", "margin"): "4px",
    }
    for (selector, prop), value in colours.items():
        done = shell.eval(
            f"String({FORGE}.theme.setCssProperty({json.dumps(selector)},"
            f" {json.dumps(prop)}, {json.dumps(value)}))"
        )
        assert str(done).lower() == "true", (selector, prop, done)
    profile.write("overrides.css", f"{profile.read('overrides.css')}\n\n{MY_CSS}\n")

    # Preferences > Portability: export, Auto-sync off again, and one more change
    profile.export()
    profile.wait_for_auto_sync()
    profile.set("config-file-sync-enabled", "b", False)
    profile.set(*LATER)
    profile.set_enabled(False)

    out = Path(os.environ["FORGE_E2E_RESULTS_DIR"]) / "profiles" / WRITE
    shutil.copytree(profile.dir, out / "forge")
    files = sorted(p.name for p in profile.dir.iterdir())
    assert files == ["keybindings.json", "overrides.css", "rules.json", "settings.json"]
    note = {
        "stored": profile.stored(),
        "mtimes_us": {n: profile.path(n).stat().st_mtime_ns // 1000 for n in files},
    }
    (out / "profile.json").write_text(json.dumps(note, indent=2, sort_keys=True) + "\n")


def _values(stored):
    """The user's choices among the stored values."""
    return {
        name: {k: v for k, v in values.items() if k not in BOOKKEEPING}
        for name, values in stored.items()
    }


def _rects(shell_proxy):
    return {w["title"]: as_rect(w["rect"]) for w in shell_proxy.get_windows()}


@pytest.mark.parametrize("release", sorted(p.name for p in PROFILES.iterdir()))
def test_profile_of_another_release(profile, launch_window, release):
    shell = profile.shell
    note = json.loads((PROFILES / release / "profile.json").read_text())

    def move_in():
        shutil.copytree(PROFILES / release / "forge", profile.dir, dirs_exist_ok=True)
        for name, stamp in note["mtimes_us"].items():
            os.utime(profile.path(name), ns=(stamp * 1000, stamp * 1000))
        profile.store(note["stored"])

    profile.restart(move_in)
    assert shell.is_forge_enabled()

    # Settings and shortcuts: every one as it was stored, the one newer than the files too
    for key, (_, value) in SETTINGS.items():
        assert profile.get(key) == value, key
    assert profile.get(LATER[0]) == LATER[2]
    for key, (_, value) in SHORTCUTS.items():
        assert profile.get(key, "keybindings") == value, key
    assert _values(profile.stored()) == _values(note["stored"])

    # Files: the exported ones untouched, the rules without the closed window's
    for name in ("settings.json", "keybindings.json", "overrides.css"):
        assert profile.read(name) == (PROFILES / release / "forge" / name).read_text(), name
    written = json.loads((PROFILES / release / "forge" / "rules.json").read_text())
    assert any("wmId" in r for r in written["overrides"]), "precondition: no per-window rule"
    assert profile.json("rules.json")["overrides"] == [
        r for r in written["overrides"] if "wmId" not in r
    ]
    assert profile.json("rules.json")["disabledDefaults"] == written["disabledDefaults"]

    # On screen: the user's app and a default float; the default they turned off tiles
    first = launch_window()
    for wm_class in (FLOATED, "org.gnome.Calculator"):
        launch_window(wm_class, [])
    zoom = launch_window("zoom", [])
    rects, area = _rects(shell), as_rect(shell.get_workspace_rect())
    tiles = [rects[w["title"]] for w in (first, zoom)]
    inside = (area[0] + 44, area[1] + 30, area[2] - 44, area[3] - 30)
    assert layout_fill_error(tiles, inside) is None, rects
    assert all(x >= inside[0] and y >= inside[1] for x, y, _, _ in tiles), rects

    # The theme, on the border and the tabs
    border = _border(shell)
    assert border == {"color": "1,2,3,255", "width": 5, "radius": 8}
    swap = shell.eval("globalThis._forgeTestBridge.getStyleBorder('window-tilepreview-swap')")
    assert swap["widths"] == [4, 4, 4, 4] and swap["radius"] == 8, swap
    shell.invoke_forge_action({"name": "LayoutTabbedToggle"})
    wait_for_layout(shell, "TABBED")
    shell.wait_for_layout_landed()
    assert _tab(shell) == {"background": "4,5,6,255", "margin": 4}

    # And it goes on working: Auto-sync brings the files up to date, still with every change
    profile.set("config-file-sync-enabled", "b", True)
    profile.set("window-margin-top", "u", 20)
    settings = wait_for(
        lambda: profile.json("settings.json"),
        predicate=lambda s: s["appearance"].get("window-margin-top") == 20,
        message="Auto-sync did not write the profile's settings.json",
    )
    changed = {
        k: v for group in settings.values() if isinstance(group, dict) for k, v in group.items()
    }
    expected = {k: v for k, (_, v) in SETTINGS.items()} | {LATER[0]: LATER[2]}
    expected["window-margin-top"] = 20
    assert {k: changed.get(k) for k in expected} == expected


FOCUSED = (
    "const { internals } = globalThis._forgeTestBridge, St = imports.gi.St;"
    " const wm = %s.extWm, win = global.display.get_focus_window();"
    " const css = (c) => [c.red, c.green, c.blue, c.alpha].join(',');" % FORGE
)


def _border(shell_proxy):
    """The focused window's border as St draws it."""
    shell_proxy.wait_for_forge_settled()
    return shell_proxy.eval(
        "(() => { %s"
        " const n = internals.bordersOf(wm, win.get_compositor_private()).focus.get_theme_node();"
        " return JSON.stringify({ color: css(n.get_border_color(St.Side.TOP)),"
        " width: n.get_border_width(St.Side.TOP),"
        " radius: n.get_border_radius(St.Corner.TOPLEFT) }); })()" % FOCUSED
    )


def _tab(shell_proxy):
    """The focused window's tab as St draws it."""
    return shell_proxy.eval(
        "(() => { %s"
        " const n = internals.tabOf(wm.tree, wm.findNodeWindow(win)).get_theme_node();"
        " return JSON.stringify({ background: css(n.get_background_color()),"
        " margin: n.get_margin(St.Side.LEFT) }); })()" % FOCUSED
    )
