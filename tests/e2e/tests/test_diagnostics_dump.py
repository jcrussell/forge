"""DiagnosticsDump (forge-rjr9): the redacted snapshot a reporter attaches.

Drives the real command in the real shell and checks the two files it writes:
the snapshot holds the tree and no real window title, and the private map of
titles is readable only by the user.
"""

import glob
import json
import os
import stat

from framework.wait import wait_for


def _diagnostics_dir(shell_proxy):
    cache = shell_proxy.eval("imports.gi.GLib.get_user_cache_dir()")
    assert cache, "could not read the shell's cache dir"
    return os.path.join(cache, "forge", "diagnostics")


def _windows(node):
    found = [node["window"]] if node.get("window") else []
    for child in node.get("children", []):
        found.extend(_windows(child))
    return found


def _tree_titles(node):
    titles = [node["windowTitle"]] if node.get("windowTitle") else []
    for child in node.get("children", []):
        titles.extend(_tree_titles(child))
    return titles


class TestDiagnosticsDump:
    def test_dump_writes_redacted_snapshot_and_private_titles(self, shell_proxy, two_windows):
        directory = _diagnostics_dir(shell_proxy)
        before = set(glob.glob(os.path.join(directory, "forge-diagnostics-*.json")))

        shell_proxy.invoke_forge_action({"name": "DiagnosticsDump"})

        new = wait_for(
            lambda: set(glob.glob(os.path.join(directory, "forge-diagnostics-*.json"))) - before,
            predicate=bool,
            message="DiagnosticsDump wrote no snapshot",
        )
        (snapshot_path,) = new
        stamp = os.path.basename(snapshot_path)[len("forge-diagnostics-") : -len(".json")]
        private_path = os.path.join(directory, "private", f"forge-titles-{stamp}.json")

        with open(snapshot_path, encoding="utf-8") as fh:
            raw = fh.read()
        snapshot = json.loads(raw)
        with open(private_path, encoding="utf-8") as fh:
            private = json.load(fh)

        windows = _windows(snapshot["tree"])
        assert len(windows) >= 2, f"expected the two test windows in the tree, got {windows}"
        for win in windows:
            assert win["title"] in (None, "", f"title-{win['id']}")
            assert "decision" in win and "reason" in win["decision"]

        real_titles = _tree_titles(shell_proxy.get_forge_tree())
        assert real_titles, "the test windows should have titles"
        for title in real_titles:
            assert title not in raw, f"real title {title!r} leaked into the snapshot"
            assert title in private["windowTitles"].values()

        assert stat.S_IMODE(os.stat(private_path).st_mode) == 0o600
        assert stat.S_IMODE(os.stat(os.path.dirname(private_path)).st_mode) == 0o700
