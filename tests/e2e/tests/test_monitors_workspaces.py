"""Windows and layouts across workspaces: sent away and back, workspaces that come, go and
change places, non-tiling workspaces, sticky and minimized windows, and switches in the
middle of something."""

import subprocess
import sys
import uuid

import pytest
from conftest import _launched_procs
from framework.constants import TEST_APP_PATH
from framework.pointer_grab import pointer_grab
from framework.wait import wait_for
from framework.window_helper import drain_all_windows

from tests.monitors_desk import Desk, set_forge_enabled

WORKSPACES_JS = "(() => { const m = global.workspace_manager; %s; return 1; })()"
SET_DYNAMIC_JS = (
    "(() => { new (imports.gi.Gio.Settings)({ schema_id: 'org.gnome.mutter' })"
    ".set_boolean('dynamic-workspaces', %s); return 1; })()"
)


class Workspaces:
    """GNOME's workspaces, as its overview and shortcuts change them."""

    def __init__(self, desk):
        self.desk, self.sp = desk, desk.sp

    def _run(self, code):
        self.sp.eval(WORKSPACES_JS % code)

    def _settled(self, count=None):
        if count is not None:
            wait_for(lambda: self.sp.get_workspace_count() == count, message=f"not {count}")
        # Not wait_for_layout_landed: a Wayland window on a hidden workspace may not draw
        self.sp.wait_for_forge_settled()

    def switch(self, index):
        self.sp.activate_workspace(index)
        wait_for(
            lambda: self.sp.get_active_workspace_index() == index,
            message=f"workspace {index} did not open",
        )
        self.desk.settle()

    def append(self):
        count = self.sp.get_workspace_count()
        self._run("m.append_new_workspace(false, global.get_current_time())")
        self._settled(count + 1)

    def remove(self, index):
        count = self.sp.get_workspace_count()
        self._run(
            f"m.remove_workspace(m.get_workspace_by_index({index}), global.get_current_time())"
        )
        self._settled(count - 1)

    def reorder(self, index, to):
        self._run(f"m.reorder_workspace(m.get_workspace_by_index({index}), {to})")
        self._settled()

    def dynamic(self, on):
        self.sp.eval(SET_DYNAMIC_JS % ("true" if on else "false"))

    def is_dynamic(self):
        return self.sp.eval("imports.gi.Meta.prefs_get_dynamic_workspaces() ? 1 : 0") == 1

    def send(self, index, *names):
        """Move windows one after the other, as GNOME's Super+Shift+Page_Down does."""
        for name in names:
            self.desk.js(name, f"win.change_workspace_by_index({index}, false)")
            wait_for(
                lambda name=name: self.desk.state()[name]["workspace"] == index,
                message=f"{name} did not go to workspace {index}",
            )
            self.desk.settle()


@pytest.fixture
def desk(shell_proxy, clean_workspace):
    return Desk(shell_proxy)


@pytest.fixture
def workspaces(desk):
    workspaces = Workspaces(desk)
    assert workspaces.sp.get_workspace_count() == 2, "the session starts with 2 workspaces"
    yield workspaces
    # Closed, not sent to workspace 0: a workspace keeps the split its windows left it with
    assert drain_all_windows(desk.sp) == 0
    workspaces.switch(0)
    if workspaces.is_dynamic():
        # Mutter does not tell Forge of the workspaces it drops when this is turned off
        wait_for(lambda: desk.sp.get_workspace_count() == 2)
        workspaces.dynamic(False)
    while desk.sp.get_workspace_count() < 2:
        workspaces.append()
    while desk.sp.get_workspace_count() > 2:
        workspaces.remove(desk.sp.get_workspace_count() - 1)


def test_windows_sent_away_and_back(desk, workspaces):
    """Each arrives in the layout of the workspace it goes to, and the windows it leaves
    fill its place; a group that loses a window keeps its tabs."""
    desk.open("A", "B")
    desk.act("Split", orientation="vertical")
    desk.open("C")
    desk.act("LayoutTabbedToggle")
    desk.open("D")
    desk.expect("A | {B C D}")

    workspaces.send(1, "D")
    desk.expect("A | {B C}")
    workspaces.switch(1)
    desk.expect("D")
    desk.act("LayoutTabbedToggle")
    desk.open("E")
    desk.expect("{D E}")
    workspaces.switch(0)
    workspaces.send(1, "A")
    desk.expect("{B C}")
    workspaces.switch(1)
    desk.expect("{D E} | A")

    workspaces.send(0, "D", "A")
    desk.expect("E")
    workspaces.switch(0)
    desk.expect("{B C} | D | A")


TAB_BARS_JS = """
String(global.window_group.get_children().filter((a) =>
  a.visible && a.get_style_class_name?.() === "window-tabbed-bg").length)
"""


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="forge-m6pu",
)
def test_last_tab_left_by_a_send_has_no_bar(desk, workspaces):
    """docs/user/layouts.md, auto exit tabbed tiling: a group left with one tab is a split
    again, however the others left it."""
    desk.open("A", "B")
    desk.act("Split", orientation="vertical")
    desk.open("C")
    desk.act("LayoutTabbedToggle")
    wait_for(lambda: int(desk.sp.eval(TAB_BARS_JS)) == 1, message="no title bar to lose")
    workspaces.send(1, "C")
    wait_for(lambda: desk.layout() == "A | B")
    assert int(desk.sp.eval(TAB_BARS_JS)) == 0, desk.frames()


def test_whole_group_sent_away_and_back(desk, workspaces):
    """Every window of a tabbed group sent at once, as GNOME does when it inserts a
    workspace, stays a tabbed group."""
    desk.open("A", "B")
    desk.act("Split", orientation="vertical")
    desk.open("C")
    desk.act("LayoutTabbedToggle")
    desk.expect("A | {B C}")
    both = "for (const w of global.get_window_actors().map((a) => a.meta_window)) if (%s.includes(w.get_title())) w.change_workspace_by_index(%d, false)"
    titles = str([desk.titles["B"], desk.titles["C"]])
    for index, here, there in [(1, "A", "{B C}"), (0, "", "A | {B C}")]:
        workspaces._run(both % (titles, index))
        wait_for(lambda index=index: desk.state()["C"]["workspace"] == index)
        desk.expect(here)
        workspaces.switch(index)
        desk.expect(there)


def test_workspaces_added_removed_and_reordered(desk, workspaces):
    """Each workspace keeps its windows, their arrangement and their sizes."""
    desk.open("A", "B")
    desk.act("WindowResizeRight", on="A", amount=150)
    workspaces.switch(1)
    desk.open("C", "D")
    desk.act("LayoutToggle")
    desk.act("WindowResizeBottom", on="C", amount=150)
    desk.expect("C / D")
    frames = desk.frames()
    assert frames["A"][2] > frames["B"][2] + 100 and frames["C"][3] > frames["D"][3] + 100

    workspaces.append()
    workspaces.append()
    workspaces.reorder(1, 3)
    workspaces.switch(3)
    desk.expect("C / D")
    workspaces.remove(1)
    workspaces.switch(2)
    desk.expect("C / D")
    workspaces.switch(0)
    desk.expect("A | B")
    assert desk.frames() == frames

    # The windows of a workspace that goes join the one before it
    workspaces.switch(2)
    workspaces.remove(2)
    workspaces.switch(1)
    assert {desk.state()[n]["workspace"] for n in "CD"} == {1}
    assert sorted(desk.layout().split(" / ")) == ["C", "D"] or desk.layout() == "C | D"
    desk.expect_filled(0)


def test_dynamic_workspaces(desk, workspaces, restore_settings):
    """docs/user/monitors.md: when GNOME removes an emptied workspace, the later ones keep
    their layouts, and a non-tiling mark goes with its workspace."""
    workspaces.dynamic(True)
    desk.open("A", "B")
    wait_for(lambda: desk.sp.get_workspace_count() == 2)
    workspaces.switch(1)
    desk.open("C")
    wait_for(lambda: desk.sp.get_workspace_count() == 3)
    workspaces.switch(2)
    desk.open("D", "E")
    desk.act("LayoutToggle")
    desk.expect("D / E")
    wait_for(lambda: desk.sp.get_workspace_count() == 4)
    desk.act("WorkspaceActiveTileToggle")
    assert desk.sp.get_setting("workspace-skip-tile") == "2"

    desk.close("C")
    wait_for(lambda: desk.sp.get_workspace_count() == 3, message="GNOME kept the empty one")
    desk.settle()
    assert desk.sp.get_active_workspace_index() == 1
    assert desk.sp.get_setting("workspace-skip-tile") == "1"
    desk.act("WorkspaceActiveTileToggle")
    assert desk.sp.get_setting("workspace-skip-tile") == ""
    desk.expect("D / E")
    workspaces.switch(0)
    desk.expect("A | B")


def test_non_tiling_workspace(desk, workspaces, restore_settings):
    """Super+Shift+w: the workspace stops tiling with every window where it is, new windows
    keep their size, and back on, the layout returns with the sizes it had."""
    desk.open("A", "B")
    desk.act("Split", orientation="vertical")
    desk.open("C")
    desk.act("WindowResizeRight", on="A", amount=150)
    desk.expect("A | (B / C)")
    before = desk.frames()

    restore_settings.set("workspace-skip-tile", desk.sp.get_setting("workspace-skip-tile"))
    desk.act("WorkspaceActiveTileToggle")
    assert desk.frames() == before
    desk.js("A", "win.move_resize_frame(true, 300, 200, 700, 500)")
    wait_for(lambda: desk.frames()["A"] == [300, 200, 700, 500])
    desk.open("D")
    assert desk.frames()["D"][2] == 800
    assert desk.frames()["A"] == [300, 200, 700, 500]
    desk.close("D")

    # Another workspace goes on tiling
    workspaces.switch(1)
    desk.open("E", "F")
    desk.expect("E | F")
    workspaces.switch(0)
    desk.act("WorkspaceActiveTileToggle")
    desk.expect("A | (B / C)")
    after = desk.frames()
    assert {n: after[n] for n in "ABC"} == before


def test_window_on_all_workspaces(desk, workspaces):
    """GNOME's "Always on Visible Workspace": the window is in the layout of the workspace
    shown, and the windows it leaves close up."""
    desk.open("A", "B")
    workspaces.switch(1)
    desk.open("C")
    workspaces.switch(0)
    desk.js("B", "win.stick()")
    desk.expect("A | B")
    workspaces.switch(1)
    desk.expect("C | B")
    desk.act("Focus", on="C", direction="Right")
    desk.expect_focus("B")
    workspaces.switch(0)
    desk.expect("A | B")
    desk.js("B", "win.unstick()")
    workspaces.switch(1)
    desk.expect("C")


NUM_WORKSPACES_JS = (
    "(() => { new (imports.gi.Gio.Settings)({ schema_id: 'org.gnome.desktop.wm.preferences' })"
    ".set_int('num-workspaces', %d); return 1; })()"
)


def test_window_on_all_workspaces_after_fewer_workspaces(desk, workspaces):
    """The same after the number of workspaces is lowered in GNOME's settings."""
    desk.sp.eval(NUM_WORKSPACES_JS % 3)
    wait_for(lambda: desk.sp.get_workspace_count() == 3)
    desk.sp.wait_for_forge_settled()
    desk.sp.eval(NUM_WORKSPACES_JS % 2)
    wait_for(lambda: desk.sp.get_workspace_count() == 2)
    try:
        workspaces.switch(1)
        desk.open("A")
        workspaces.switch(0)
        desk.open("B")
        desk.js("B", "win.stick()")
        workspaces.switch(1)
        desk.expect("A | B")
    finally:
        # Forge builds its record of the workspaces anew
        set_forge_enabled(desk.sp, False)
        set_forge_enabled(desk.sp, True)


def test_minimized_window_across_a_switch(desk, workspaces):
    """A minimized window gives up its place and takes it again, also when the workspace was
    left meanwhile; a minimized tab returns to its group."""
    desk.open("A", "B", "C")
    desk.js("B", "win.minimize()")
    desk.expect("A | C")
    workspaces.switch(1)
    workspaces.switch(0)
    desk.expect("A | C")
    desk.js("B", "win.unminimize()")
    desk.expect("A | B | C")

    desk.act("LayoutTabbedToggle", on="C")
    desk.open("D")
    desk.expect("A | B | {C D}")
    desk.js("C", "win.minimize()")
    workspaces.switch(1)
    workspaces.switch(0)
    desk.js("C", "win.unminimize()")
    desk.expect("A | B | {C D}")


def test_switch_during_a_drag(desk, workspaces):
    """The dragged window comes along to the new workspace and tiles there on release; the
    one left behind fills the first workspace, and no preview stays."""
    desk.open("A", "B")
    with pointer_grab(desk.sp, {"title": desk.titles["B"]}, "move") as pointer:
        pointer.move_by(-100, 50)
        desk.sp.activate_workspace(1)
        wait_for(lambda: desk.sp.get_active_workspace_index() == 1)
        pointer.move_by(-100, 50)
    desk.expect("B")
    assert desk.sp.get_preview_hint_state()["visible"] == 0
    workspaces.switch(0)
    desk.expect("A")


SWITCH_ON_OPEN_JS = """
(() => {
  const id = global.display.connect("window-created", () => {
    global.display.disconnect(id);
    global.workspace_manager.get_workspace_by_index(1).activate(global.get_current_time());
  });
  return "ok";
})()
"""


def test_switch_while_a_window_opens(desk, workspaces):
    """The window tiles on the workspace it opened on."""
    desk.open("A")
    assert desk.sp.eval(SWITCH_ON_OPEN_JS) == "ok"
    title = f"late-{uuid.uuid4().hex[:8]}"
    desk.titles["B"] = title
    _launched_procs.append(subprocess.Popen([sys.executable, str(TEST_APP_PATH), "--title", title]))
    wait_for(lambda: "B" in desk.state() and desk.state()["B"]["rect"][2], timeout=10)
    wait_for(lambda: desk.sp.get_active_workspace_index() == 1)
    home = desk.state()["B"]["workspace"]
    workspaces.switch(0)
    workspaces.switch(home)
    desk.expect("A | B" if home == 0 else "B")
    workspaces.switch(1 - home)
    desk.expect("" if home == 0 else "A")
