"""A new window that Mutter opens on a workspace other than the active one.

An app launched for a workspace opens its window there even when the user has
since switched away: its startup sequence carries the workspace. On X11 Mutter
puts the window on that workspace before it emits window-created, so Forge,
which tracks a new window on the active workspace, hears nothing more about the
window itself: only the workspace's window-added tells it where the window is.
Without that, the window's node stays on the active workspace, which keeps a
slot for a window that is not there.

X11 only: Mutter creates a native Wayland window on the active workspace, so the
test cannot open one elsewhere.
"""

import os
import subprocess
import sys
import uuid

import pytest
from framework.constants import TEST_APP_PATH, Timeout
from framework.wait import wait_for, wait_for_stable

# What GNOME Shell does to launch an app on a workspace, up to spawning it. Also
# records the workspace each window is on when window-created is emitted.
PREPARE_LAUNCH_JS = """
(function() {
    const { Gio } = imports.gi;
    globalThis._createdOn = {};
    globalThis._createdOnId = global.display.connect_after('window-created', (_d, w) => {
        globalThis._createdOn[w.get_id()] = w.get_workspace()?.index() ?? -1;
    });
    const context = global.create_app_launch_context(0, %d);
    const info = Gio.AppInfo.create_from_commandline(
        'forge-test-window', 'forge-test-window', Gio.AppInfoCreateFlags.SUPPORTS_STARTUP_NOTIFICATION);
    return context.get_startup_notify_id(info, []);
})();
"""

FORGET_LAUNCH_JS = """
(function() {
    global.display.disconnect(globalThis._createdOnId);
    delete globalThis._createdOnId;
    delete globalThis._createdOn;
    return 'OK';
})();
"""

WHERE_JS = """
(function() {
    const w = global.get_window_actors().map((a) => a.meta_window)
        .find((mw) => mw.get_title() === '%s');
    if (!w) return null;
    const wm = Main.extensionManager.lookup('forge@jcrussell.github.io').stateObj.extWm;
    let node = wm.findNodeWindow(w);
    while (node && !node.isWorkspace()) node = node.parentNode;
    return JSON.stringify({
        window: w.get_workspace().index(),
        node: node ? globalThis._forgeTestBridge.internals.workspaceIndex(node) : null,
        created: globalThis._createdOn[w.get_id()] ?? null,
    });
})();
"""


@pytest.fixture
def open_on_workspace(shell_proxy, clean_workspace):
    """Return a callable that opens a test window launched for a workspace; gives its title."""
    procs = []

    def _open(index):
        startup_id = shell_proxy.eval(PREPARE_LAUNCH_JS % index)
        title = f"other-workspace-{uuid.uuid4().hex[:8]}"
        env = {**os.environ, "DESKTOP_STARTUP_ID": startup_id}
        cmd = [sys.executable, str(TEST_APP_PATH), "--title", title]
        procs.append(subprocess.Popen(cmd, stdout=subprocess.DEVNULL, env=env))
        return title

    yield _open
    for proc in procs:
        proc.terminate()
        proc.wait(timeout=5)
    if procs:
        shell_proxy.eval(FORGET_LAUNCH_JS)


def _wait_for_forge_idle(shell_proxy):
    """Nothing pending but first frames. A window on a workspace that is not
    shown draws none, so wait_for_forge_settled would wait forever."""
    wait_for(
        shell_proxy.pending_work,
        predicate=lambda p: not any(p[key] for key in p.keys() - {"busy", "awaitingFrames"}),
        timeout=Timeout.DEFAULT,
        message="Forge still has work pending",
    )


@pytest.mark.workspace
def test_new_window_launched_for_another_workspace_tiles_there(
    shell_proxy, window_helper, test_window, open_on_workspace
):
    """The window's node is on its own workspace, and the active one keeps no slot for it."""
    if os.environ.get("WAYLAND_DISPLAY") and not os.environ.get("DISPLAY"):
        pytest.skip("a native Wayland window always opens on the active workspace")
    before = window_helper.get_window_rect(test_window["wmClass"])

    title = open_on_workspace(1)
    wait_for(
        lambda: shell_proxy.eval(WHERE_JS % title),
        predicate=lambda where: where is not None and where["window"] == 1,
        timeout=Timeout.WINDOW,
        message="the launched window did not open on workspace 1",
    )
    _wait_for_forge_idle(shell_proxy)
    where = shell_proxy.eval(WHERE_JS % title)
    after = wait_for_stable(lambda: window_helper.get_window_rect(test_window["wmClass"]))

    assert where["created"] == 1, "Mutter moved the window later: this test shows nothing"
    assert (where["node"], after) == (1, before), (
        f"Forge has the window on workspace {where['node']}, and the window on "
        f"workspace 0 went from {before} to {after}"
    )
