"""forge-zo4 (gh-460): always-on-top floats demote under a fullscreen window.

When a window goes fullscreen, Forge-pinned always-on-top floats on the same
monitor must drop below it instead of rendering over the fullscreen surface.
_reconcileFullscreenFloatDemotion() unmake_above()'s them while a fullscreen
window is present and re-pins them once it clears.

This verifies the real in-fullscreen-changed -> reconcile path end-to-end AND
the previously-unverified Mutter assumption that unmake_above() actually lowers
the float BELOW the fullscreen window in the stacking order.
"""

import pytest
from framework.constants import Timing
from framework.wait import wait_for

FLOAT_TOGGLE = {
    "name": "FloatToggle",
    "mode": "float",
    "x": "center",
    "y": "center",
    "width": 0.65,
    "height": 0.75,
}

_NORMAL_WINS = (
    "let ws=global.workspace_manager.get_active_workspace();"
    "let wins=global.display.list_all_windows().filter(w=>"
    " w.get_window_type()===Meta.WindowType.NORMAL && w.get_workspace()===ws);"
)


def _count_above_normal(shell_proxy) -> int:
    return shell_proxy.eval(
        "(function(){" + _NORMAL_WINS + "return wins.filter(w=>w.is_above()).length;})();"
    )


def _fullscreen_a_tiled_window(shell_proxy) -> str:
    return shell_proxy.eval(
        "(function(){" + _NORMAL_WINS + "let t=wins.find(w=>!w.is_above());"
        "if(!t) return 'none';t.make_fullscreen();return 'ok';})();"
    )


def _unfullscreen_all(shell_proxy) -> str:
    return shell_proxy.eval(
        "(function(){global.display.list_all_windows().forEach(w=>{"
        "if(w.is_fullscreen()) w.unmake_fullscreen();});return 'ok';})();"
    )


def _fullscreen_stacked_above_float(shell_proxy) -> str:
    return shell_proxy.eval(
        "(function(){" + _NORMAL_WINS + "let fs=wins.find(w=>w.is_fullscreen());"
        "let fl=wins.find(w=>!w.is_fullscreen());"
        "if(!fs||!fl) return 'missing';"
        "let stack=global.display.sort_windows_by_stacking(wins);"
        "return stack.indexOf(fs) > stack.indexOf(fl) ? 'fs-above' : 'fs-below';})();"
    )


def _above_ids(shell_proxy) -> list:
    return shell_proxy.eval(
        "(function(){" + _NORMAL_WINS + "return JSON.stringify("
        "wins.filter(w=>w.is_above()).map(w=>String(w.get_id())));})();"
    )


@pytest.mark.parametrize("tiling", [True, False], ids=["tiling-on", "tiling-off"])
class TestFullscreenDemoteFloat:
    def test_float_demotes_under_fullscreen_and_restores(
        self, shell_proxy, restore_settings, two_windows, tiling
    ):
        """With tiling off no render runs, so the demotion must not depend on one
        (forge-5230)."""
        restore_settings.set_float_always_on_top(True)
        shell_proxy.ensure_focus()

        # Float the focused window; with float-always-on-top it is pinned above.
        shell_proxy.invoke_forge_action(FLOAT_TOGGLE)
        wait_for(
            lambda: _count_above_normal(shell_proxy),
            predicate=lambda n: n == 1,
            timeout=Timing.LAYOUT_CHANGE * 6,
            message="floated window was not pinned always-on-top",
        )
        if not tiling:
            # The toggled float keeps its pin; the other window floats only
            # because tiling is off and gets none.
            restore_settings.set_tiling_mode_enabled(False)
            shell_proxy.wait_for_forge_settled()
            assert _count_above_normal(shell_proxy) == 1

        # The other window goes fullscreen -> the float must be demoted.
        assert _fullscreen_a_tiled_window(shell_proxy) == "ok"
        wait_for(
            lambda: _count_above_normal(shell_proxy),
            predicate=lambda n: n == 0,
            timeout=Timing.LAYOUT_CHANGE * 6,
            message="float was not demoted (still always-on-top) under the fullscreen window",
        )

        # The Mutter assumption: the fullscreen window is now stacked above the float.
        assert _fullscreen_stacked_above_float(shell_proxy) == "fs-above", (
            "unmake_above() did not lower the float below the fullscreen window"
        )

        # Exiting fullscreen restores the float above.
        assert _unfullscreen_all(shell_proxy) == "ok"
        wait_for(
            lambda: _count_above_normal(shell_proxy),
            predicate=lambda n: n == 1,
            timeout=Timing.LAYOUT_CHANGE * 6,
            message="float was not restored always-on-top after leaving fullscreen",
        )

    def test_fullscreen_float_is_pinned_only_after_fullscreen(
        self, shell_proxy, restore_settings, two_windows, tiling
    ):
        """A float that is fullscreen when Always on Top mode turns on is not
        pinned (Bug #289); it is pinned once it leaves fullscreen (forge-bidd)."""
        restore_settings.set_float_always_on_top(False)
        shell_proxy.ensure_focus()
        shell_proxy.invoke_forge_action(FLOAT_TOGGLE)
        float_id = str(shell_proxy.eval("global.display.get_focus_window().get_id()"))
        if not tiling:
            restore_settings.set_tiling_mode_enabled(False)
        shell_proxy.wait_for_forge_settled()
        assert (
            shell_proxy.eval(
                "(function(){let w=global.display.get_focus_window();"
                "w.make_fullscreen();return 'ok';})();"
            )
            == "ok"
        )
        wait_for(
            lambda: shell_proxy.eval("global.display.get_focus_window().is_fullscreen()"),
            predicate=bool,
            message="the float did not go fullscreen",
        )

        restore_settings.set_float_always_on_top(True)
        shell_proxy.wait_for_forge_settled()
        assert _above_ids(shell_proxy) == [], "a fullscreen float was pinned always-on-top"

        assert _unfullscreen_all(shell_proxy) == "ok"
        wait_for(
            lambda: _above_ids(shell_proxy),
            predicate=lambda ids: [str(i) for i in ids] == [float_id],
            timeout=Timing.LAYOUT_CHANGE * 6,
            message="the float was not pinned after leaving fullscreen",
        )
