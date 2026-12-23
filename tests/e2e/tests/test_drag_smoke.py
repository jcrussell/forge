"""Smoke test for the fuzzer's drag-drop tile primitive (bridge.fuzzDrag / forge-cnrc).

Confirms the simulated drag actually drives Forge's drop/reparent logic (not a silent
no-op): drag the leftmost window onto the CENTER of the rightmost window and assert a
STACKED/TABBED container appears (a center-drop nests the two windows into one). Runs in the
fuzz lane.
"""

import time

import pytest

# Checks the test tools, not Forge: runs with the fuzzer
pytestmark = pytest.mark.fuzz


def _has_layout(node, layouts):
    if not isinstance(node, dict):
        return False
    if node.get("layout") in layouts:
        return True
    return any(_has_layout(c, layouts) for c in (node.get("children") or []))


def test_drag_smoke(shell_proxy, three_windows):
    before = shell_proxy.get_forge_tree()
    # Three freshly-tiled windows split horizontally — no stacked/tabbed container yet.
    assert not _has_layout(before, {"STACKED", "TABBED"}), "unexpected stacked/tabbed pre-drag"

    res = shell_proxy.fuzz_drag("leftmost", "rightmost", "center")
    time.sleep(1.0)
    after = shell_proxy.get_forge_tree()

    print("DRAG_RESULT=%s" % (res,))
    assert isinstance(res, dict) and res.get("ok"), "fuzzDrag failed: %s" % (res,)
    assert res.get("dropped"), "fuzzDrag found no drop target: %s" % (res,)
    # A center-drop nests src+tgt into a STACKED or TABBED CON — its appearance proves the
    # drop/reparent executed (vs a no-op; node count alone is unreliable — the grab cycle
    # perturbs it regardless).
    assert _has_layout(after, {"STACKED", "TABBED"}), (
        "no stacked/tabbed container after center-drop — reparent did not execute"
    )


def test_drag_path_smoke(shell_proxy, three_windows):
    """The fuzzer's grab-loop drag (bridge.fuzzDragPath) drops through _handleGrabOpEnd:
    Forge drops only a window Mutter moved, so the bridge moves SRC with the pointer as
    Mutter does. A center-drop of the leftmost window on the rightmost nests the two."""
    before = shell_proxy.get_forge_tree()
    assert not _has_layout(before, {"STACKED", "TABBED"}), "unexpected stacked/tabbed pre-drag"
    res = shell_proxy.fuzz_drag_path("leftmost", "rightmost", "center")
    time.sleep(1.0)
    after = shell_proxy.get_forge_tree()
    assert isinstance(res, dict) and res.get("ok"), "fuzzDragPath failed: %s" % (res,)
    assert _has_layout(after, {"STACKED", "TABBED"}), (
        "no stacked/tabbed container after a center-drop drag path: %s" % (res,)
    )
