"""
Theme persistence tests for Forge.

A border colour change from Preferences lands in overrides.css, layered over the
bundled stylesheet, and must:

- persist even when overrides.css is read-only (Bug #312 / forge-9sd), and
- win over the bundled value on a real shell. St gives the stylesheet loaded first
  priority, so this also guards the order reloadStylesheet() loads them in.

On first start, the values a pre-overrides stylesheet.css changed move to overrides.css
and the old file moves aside (forge-mrkn).

Drives the real theme-manager path (setCssProperty -> overrides.css -> reloadStylesheet)
via the test bridge, which runs in the gnome-shell process (no GTK prefs UI needed).
"""

import os

from framework.constants import Timeout
from framework.wait import wait_for
from fuzz.engine import EXT_STATE_ACTIVE, EXT_STATE_INACTIVE

MARKER = "rgb(1, 2, 3)"
SELECTOR = ".window-tiled-border"


def _read(path):
    with open(path, "r", encoding="utf-8") as fh:
        return fh.read()


def _write(path, content):
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(content)


def _border(shell_proxy, style_class):
    """The border St resolves for `style_class`: {color, widths [t, r, b, l], radius}."""
    result = shell_proxy.eval(f"globalThis._forgeTestBridge.getStyleBorder('{style_class}')")
    assert isinstance(result, dict), f"getStyleBorder failed: {result!r}"
    return result


def _set_forge_enabled(shell_proxy, enabled):
    shell_proxy.fuzz_ext_set_enabled(enabled)
    state = EXT_STATE_ACTIVE if enabled else EXT_STATE_INACTIVE
    wait_for(
        shell_proxy.fuzz_ext_state,
        predicate=lambda s: s == state,
        timeout=Timeout.DEFAULT,
        message=f"Forge did not reach extension state {state}",
    )


class TestThemePersistence:
    def test_color_override_persists_and_applies(self, shell_proxy):
        config_dir = shell_proxy.get_config_dir()
        assert config_dir, "could not resolve Forge config dir"
        overrides = os.path.join(config_dir, "stylesheet", "forge", "overrides.css")
        existed = os.path.exists(overrides)
        original = _read(overrides) if existed else None
        bridge = "globalThis._forgeTestBridge"

        bundled = _border(shell_proxy, SELECTOR[1:])["color"]
        assert bundled.startswith("236,94,94,"), f"bundled colour not applied: {bundled!r}"

        try:
            # Bug #312's precondition: a read-only overrides file.
            os.makedirs(os.path.dirname(overrides), exist_ok=True)
            if not existed:
                _write(overrides, "/* test */\n")
            os.chmod(overrides, 0o444)

            result = shell_proxy.eval(
                f"{bridge}.setThemeColor('{SELECTOR}', 'border-color', '{MARKER}')"
            )
            assert result == "ok", f"setThemeColor returned {result!r}"

            content = wait_for(
                lambda: _read(overrides),
                predicate=lambda c: MARKER in c,
                message="colour change did not persist to a read-only overrides.css",
            )
            assert MARKER in content

            applied = _border(shell_proxy, SELECTOR[1:])["color"]
            assert applied == "1,2,3,255", f"override did not win over the bundled CSS: {applied!r}"
        finally:
            try:
                os.chmod(overrides, 0o644)
            except OSError:
                pass
            if existed:
                _write(overrides, original)
            elif os.path.exists(overrides):
                os.remove(overrides)
            # Restart Forge so the shell's theme manager re-reads the restored files.
            _set_forge_enabled(shell_proxy, False)
            _set_forge_enabled(shell_proxy, True)

    def test_legacy_stylesheet_migrates_on_enable(self, shell_proxy):
        config_dir = shell_proxy.get_config_dir()
        assert config_dir, "could not resolve Forge config dir"
        folder = os.path.join(config_dir, "stylesheet", "forge")
        overrides = os.path.join(folder, "overrides.css")
        legacy = os.path.join(folder, "stylesheet.css")
        migrated_copy = legacy + ".migrated"
        saved = {p: _read(p) for p in (overrides, legacy, migrated_copy) if os.path.exists(p)}
        # A pre-overrides copy: a Preferences colour, an old cheatsheet rule, and the tab
        # box-shadow (mutter#4973) the bundled stylesheet no longer has.
        legacy_css = (
            f"{SELECTOR} {{ border-color: {MARKER}; border-width: 3px; }}\n"
            ".forge-cheatsheet-title { font-weight: normal; }\n"
            ".window-tabbed-tab { box-shadow: 0 0 4px black; }\n"
        )

        try:
            os.makedirs(folder, exist_ok=True)
            if os.path.exists(overrides):
                os.remove(overrides)
            _write(legacy, legacy_css)

            _set_forge_enabled(shell_proxy, False)
            _set_forge_enabled(shell_proxy, True)

            migrated = wait_for(
                lambda: _read(overrides) if os.path.exists(overrides) else "",
                predicate=lambda c: MARKER in c,
                message="the legacy colour did not move to overrides.css",
            )
            assert "border-width" not in migrated, migrated
            assert "box-shadow" not in migrated, migrated
            assert "forge-cheatsheet" not in migrated, migrated
            assert not os.path.exists(legacy), "the legacy stylesheet was not moved aside"
            assert _read(legacy + ".migrated") == legacy_css, "the legacy stylesheet was modified"

            applied = _border(shell_proxy, SELECTOR[1:])["color"]
            assert applied == "1,2,3,255", f"the migrated colour is not applied: {applied!r}"
        finally:
            for path in (overrides, legacy, migrated_copy):
                if path in saved:
                    _write(path, saved[path])
                elif os.path.exists(path):
                    os.remove(path)
            # Restart Forge so the shell's theme manager re-reads the restored files.
            _set_forge_enabled(shell_proxy, False)
            _set_forge_enabled(shell_proxy, True)

    # forge-36le: the one-edge split hint needs its modifier's zero widths and zero
    # radius. A Preferences override for the base class loads first, so it wins any
    # tie; the modifiers name the base class too, so they still win.
    def test_overrides_keep_the_one_edge_split_hint(self, shell_proxy):
        config_dir = shell_proxy.get_config_dir()
        assert config_dir, "could not resolve Forge config dir"
        overrides = os.path.join(config_dir, "stylesheet", "forge", "overrides.css")
        existed = os.path.exists(overrides)
        original = _read(overrides) if existed else None
        bridge = "globalThis._forgeTestBridge"
        try:
            for prop, value in (("border-width", "5px"), ("border-radius", "20px")):
                result = shell_proxy.eval(
                    f"{bridge}.setThemeColor('.window-split-border', '{prop}', '{value}')"
                )
                assert result == "ok", f"setThemeColor({prop}) returned {result!r}"

            base = _border(shell_proxy, "window-split-border")
            assert base["widths"] == [5, 5, 5, 5] and base["radius"] == 20, base
            hsplit = _border(shell_proxy, "window-split-border window-split-horizontal")
            assert hsplit["widths"] == [0, 5, 0, 0] and hsplit["radius"] == 0, hsplit
            vsplit = _border(shell_proxy, "window-split-border window-split-vertical")
            assert vsplit["widths"] == [0, 0, 5, 0] and vsplit["radius"] == 0, vsplit

            result = shell_proxy.eval(
                f"{bridge}.setThemeColor('.window-tabbed-border', 'border-radius', '20px')"
            )
            assert result == "ok", f"setThemeColor(tabbed radius) returned {result!r}"
            background_tab = _border(shell_proxy, "window-tabbed-border window-tabbed-bg")
            assert background_tab["radius"] == 8, background_tab
        finally:
            if existed:
                _write(overrides, original)
            elif os.path.exists(overrides):
                os.remove(overrides)
            _set_forge_enabled(shell_proxy, False)
            _set_forge_enabled(shell_proxy, True)
