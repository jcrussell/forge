"""The theme on screen (docs/user/theming.md): what St computes for the real border and tab
actors when a setting or overrides.css changes, and what a broken overrides.css leaves."""

import json
import os

import pytest
from framework.geometry import as_rect
from framework.profile import FORGE, forge_profile
from framework.wait import wait_for, wait_for_layout

BUNDLED_TILED = "236,94,94,255"
BUNDLED_TABBED = "17,199,224,255"

LOOK = (
    """
(() => {
  const ext = %s, { internals } = globalThis._forgeTestBridge, St = imports.gi.St;
  const win = global.display.get_focus_window();
  const wm = ext.extWm, node = wm.findNodeWindow(win);
  const css = (c) => [c.red, c.green, c.blue, c.alpha].join(",");
  const look = (actor) => {
    if (!actor) return null;
    const n = actor.get_theme_node(), [x, y] = actor.get_transformed_position();
    return {
      visible: actor.is_mapped(),
      border: css(n.get_border_color(St.Side.TOP)),
      width: n.get_border_width(St.Side.TOP),
      radius: n.get_border_radius(St.Corner.TOPLEFT),
      background: css(n.get_background_color()),
      margin: n.get_margin(St.Side.LEFT),
      rect: { x, y, width: actor.width, height: actor.height },
    };
  };
  const strip = internals.stripOf(wm.tree, node.parentNode);
  const frame = win.get_frame_rect();
  return JSON.stringify({
    frame: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
    border: look(internals.bordersOf(wm, win.get_compositor_private()).focus),
    strip: look(strip),
    tab: look(internals.tabOf(wm.tree, node)),
    otherTabs: node.parentNode.childNodes.filter((n) => n !== node)
      .map((n) => look(internals.tabOf(wm.tree, n))),
  });
})()
"""
    % FORGE
)


@pytest.fixture
def profile(shell_proxy, clean_workspace):
    yield from forge_profile(shell_proxy)


@pytest.fixture
def tabs(profile, test_window, launch_window):
    """Two windows as tabs of one group."""
    shell = profile.shell
    assert profile.get("tabbed-tiling-mode-enabled") is True
    shell.activate_window(test_window["title"])
    shell.invoke_forge_action({"name": "LayoutTabbedToggle"})
    wait_for_layout(shell, "TABBED")
    launch_window()
    rects = [w["rect"] for w in shell.get_windows()]
    assert len(rects) == 2 and rects[0] == rects[1], f"precondition: no group: {rects}"


def _look(shell_proxy):
    """What the focused window's border, title bar strip and tabs look like now."""
    shell_proxy.wait_for_layout_landed()
    return shell_proxy.eval(LOOK)


def _save_in_preferences(profile, css):
    """Write overrides.css and announce it, which is what the Appearance page does."""
    profile.write("overrides.css", css)
    stamp = str(profile.shell.eval("String(Date.now())"))
    profile.set("css-updated", "s", stamp)


class TestSettings:
    def test_radius_reaches_the_border_live(self, profile, two_windows):
        shell = profile.shell
        shell.activate_window(two_windows[0]["title"])
        look = _look(shell)["border"]
        assert look["visible"] and look["border"] == BUNDLED_TILED, look
        assert look["radius"] == profile.get("focus-border-radius") == 14

        profile.set("focus-border-radius", "u", 3)
        assert _look(shell)["border"]["radius"] == 3

        profile.set("focus-border-radius", "u", 14)
        assert _look(shell)["border"]["radius"] == 14
        assert "border-radius" not in profile.read("overrides.css"), (
            "a value at its default stayed in overrides.css"
        )

    def test_tab_margin_and_height_reach_the_tabs_live(self, profile, tabs):
        shell = profile.shell
        before = _look(shell)
        assert before["tab"]["visible"] and before["tab"]["margin"] == 1, before
        assert before["border"]["border"] == BUNDLED_TABBED

        profile.set("tabbed-tab-margin", "u", 6)
        look = _look(shell)
        assert look["tab"]["margin"] == 6
        assert look["tab"]["rect"]["x"] == pytest.approx(before["tab"]["rect"]["x"] + 5, abs=1)

        height = profile.get("stacked-tab-bar-height")
        profile.set("stacked-tab-bar-height", "u", height + 20)
        taller = _look(shell)
        assert taller["strip"]["rect"]["height"] == look["strip"]["rect"]["height"] + 20
        assert taller["frame"]["y"] == look["frame"]["y"] + 20, "the window did not make room"


class TestOverrides:
    def test_colour_and_size_from_preferences_apply_live(self, profile, two_windows):
        """The border takes the new colour and gets thicker around the same window; the look
        of everything else is the bundled one."""
        shell = profile.shell
        shell.activate_window(two_windows[0]["title"])
        before = _look(shell)
        _save_in_preferences(
            profile, ".window-tiled-border { border-color: rgb(1, 2, 3); border-width: 6px; }"
        )
        look = _look(shell)
        assert look["border"]["border"] == "1,2,3,255"
        assert look["border"]["width"] == 6
        assert look["frame"] == before["frame"]
        x, y, w, h = as_rect(look["border"]["rect"])
        fx, fy, fw, fh = as_rect(look["frame"])
        assert x < fx and y < fy and x + w > fx + fw and y + h > fy + fh
        bundled = shell.eval("globalThis._forgeTestBridge.getStyleBorder('window-stacked-border')")
        assert bundled["color"] == "247,162,43,255"

        _save_in_preferences(profile, "")
        look = _look(shell)["border"]
        assert (look["border"], look["width"]) == (BUNDLED_TILED, 3)

    def test_tab_colours_apply_live(self, profile, tabs):
        shell = profile.shell
        look = _look(shell)
        assert look["tab"]["background"] == BUNDLED_TABBED
        assert [t["background"] for t in look["otherTabs"]] == ["54,47,45,255"]
        _save_in_preferences(
            profile,
            ".window-tabbed-tab { background-color: rgb(4, 5, 6); }\n"
            ".window-tabbed-tab-active { background-color: rgb(1, 2, 3); }\n",
        )
        look = _look(shell)
        assert look["tab"]["background"] == "1,2,3,255"
        assert [t["background"] for t in look["otherTabs"]] == ["4,5,6,255"]

    def test_hand_edit_loads_at_the_next_start_only(self, profile, two_windows):
        """Super+Shift+R does not reload CSS. Deleting the file goes back to the defaults."""
        shell = profile.shell
        css = "/* mine */\n.window-tiled-border { border-color: rgb(1, 2, 3); }\n"
        profile.write("overrides.css", css)
        shell.activate_window(two_windows[0]["title"])
        profile.reload()
        assert _look(shell)["border"]["border"] == BUNDLED_TILED

        profile.restart()
        assert _look(shell)["border"]["border"] == "1,2,3,255"
        assert profile.read("overrides.css") == css, "Forge rewrote the file with nothing to add"

        # A setting Forge keeps in the file is added; the user's rule and comment stay
        profile.set("focus-border-radius", "u", 5)
        look = _look(shell)["border"]
        assert (look["border"], look["radius"]) == ("1,2,3,255", 5)
        assert "/* mine */" in profile.read("overrides.css")

        profile.path("overrides.css").unlink()
        profile.restart()
        look = _look(shell)["border"]
        assert (look["border"], look["radius"]) == (BUNDLED_TILED, 5)

    @pytest.mark.parametrize("problem", ["syntax error", "unreadable"])
    def test_file_forge_cannot_read_is_kept(self, profile, two_windows, problem):
        """Forge starts and draws its borders, and a radius change, which goes to that file,
        leaves it as the user wrote it."""
        shell = profile.shell
        css = ".window-tiled-border { border-color: rgb(1, 2, 3); }\n}\n.window-tabbed-tab { "
        if problem == "unreadable":
            css = ".window-tiled-border { border-color: rgb(1, 2, 3); }\n"
        profile.write("overrides.css", css)
        path = profile.path("overrides.css")
        if problem == "unreadable":
            os.chmod(path, 0o000)

        profile.restart()
        shell.activate_window(two_windows[0]["title"])
        look = _look(shell)["border"]
        assert look["visible"] and look["width"] == 3 and look["radius"] == 14, look
        if problem == "unreadable":
            assert look["border"] == BUNDLED_TILED

        profile.set("focus-border-radius", "u", 5)
        assert _look(shell)["border"]["visible"]
        os.chmod(path, 0o644)
        assert profile.read("overrides.css") == css


class TestLightAndDark:
    def test_colours_survive_a_change_of_style(self, profile, two_windows):
        """GNOME loads its other stylesheet when the user picks Light or Dark; the user's
        colours still win over the bundled ones, on the border already on screen."""
        shell = profile.shell
        shell.activate_window(two_windows[0]["title"])
        _save_in_preferences(profile, ".window-tiled-border { border-color: rgb(1, 2, 3); }")
        interface = "imports.gi.Gio.Settings.new('org.gnome.desktop.interface')"
        sheet = (
            "imports.gi.St.ThemeContext.get_for_stage(global.stage).get_theme()"
            ".default_stylesheet.get_uri()"
        )
        prior = shell.eval(f"{interface}.get_string('color-scheme')")
        seen = set()
        try:
            for scheme in ("prefer-light", "prefer-dark", "prefer-light"):
                before = shell.eval(sheet)
                shell.eval(f"{interface}.set_string('color-scheme', {json.dumps(scheme)})")
                wait_for(
                    lambda: shell.eval(sheet),
                    predicate=lambda now, before=before: now != before or not seen,
                    message=f"{scheme} did not change GNOME's stylesheet",
                )
                shell.wait_for_forge_settled()
                seen.add(shell.eval(sheet))
                look = _look(shell)["border"]
                assert look["border"] == "1,2,3,255", scheme
                assert look["radius"] == 14, scheme
            assert len(seen) == 2, f"precondition: GNOME kept one stylesheet: {seen}"
        finally:
            shell.eval(f"{interface}.set_string('color-scheme', {json.dumps(prior)})")
