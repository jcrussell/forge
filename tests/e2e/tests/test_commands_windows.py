"""What each window command does to the windows on screen: frames, stacking and focus.

The commands run as the shortcuts run them, on the window that has the focus
(ShellProxy.run_commands), one at a time, and every test compares all windows, so a
command that also moves a window it should not fails too. The shortcuts themselves are
in test_commands_shortcuts.py, the commands that switch a setting in
test_commands_settings.py.
"""

import json

import pytest
from framework.wait import wait_for

FLOAT = {"mode": "float", "x": "center", "y": "center", "width": 0.65, "height": 0.75}
GOLDEN = 0.618
# A frame is whole pixels and a share is not, so an amount in pixels lands within this.
PX = 3
BOTH = "Meta.MaximizeFlags?.BOTH ?? 3"


def act(name, direction=None, **parameters):
    if direction:
        parameters["direction"] = direction
    return {"name": name, **parameters}


class Desk:
    """Named windows: open("a"), then their frames, the focus and commands by name."""

    def __init__(self, shell_proxy, launch_window):
        self.shell = shell_proxy
        self._launch = launch_window
        self.windows = {}

    def open(self, *names):
        self.windows.update(zip(names, self._launch.many(len(names)), strict=True))

    def frames(self):
        """{name: (x, y, width, height)}"""
        rects = {w["title"]: w["rect"] for w in self.shell.get_windows()}
        return {
            name: tuple(rects[w["title"]][k] for k in ("x", "y", "width", "height"))
            for name, w in self.windows.items()
        }

    def work_area(self):
        r = self.shell.get_workspace_rect()
        return (r["x"], r["y"], r["width"], r["height"])

    def focused(self):
        """The name of the window with the focus, or None."""
        title = self.shell.eval("global.display.get_focus_window()?.get_title() ?? ''")
        return next((n for n, w in self.windows.items() if w["title"] == title), None)

    def wait_focus(self, name):
        wait_for(self.focused, predicate=lambda n: n == name, message=f"{name} is not focused")

    def focus(self, name):
        self.shell.activate_window(self.windows[name]["title"])
        self.shell.wait_for_layout_landed()

    def on(self, name, js):
        """Run `js` with `win` as the window, then wait for Forge and the frames."""
        self.shell.on_window(self.windows[name], js)
        self.shell.wait_for_layout_landed()

    def state(self, name, js):
        return self.shell.eval(
            "(() => { const win = global.display.list_all_windows()"
            ".find((w) => w.get_title() === %s); return JSON.stringify([%s]); })()"
            % (json.dumps(self.windows[name]["title"]), js)
        )[0]

    def run(self, *actions):
        """Run the commands on the focused window and return the frames they leave."""
        for action in actions:
            self.shell.run_commands([action], gap_ms=0)
            self.shell.wait_for_layout_landed()
        return self.frames()

    def top(self):
        """The name of the topmost window."""
        title = self.shell.eval(
            "global.display.sort_windows_by_stacking("
            "global.workspace_manager.get_active_workspace().list_windows()).at(-1).get_title()"
        )
        return next(n for n, w in self.windows.items() if w["title"] == title)


@pytest.fixture
def desk(shell_proxy, launch_window, restore_settings):
    restore_settings.set("auto-split-enabled", False)
    return Desk(shell_proxy, launch_window)


@pytest.fixture
def row(three_windows, desk):
    """a | b | c, with the focus on b."""
    desk.windows.update(zip("abc", three_windows, strict=True))
    desk.focus("b")
    frames = desk.frames()
    assert frames["a"][0] < frames["b"][0] < frames["c"][0], frames
    return desk


@pytest.fixture
def nested(desk):
    """a on the left, b over c on the right, with the focus on c."""
    desk.open("a", "b")
    desk.focus("b")
    desk.run(act("Split", orientation="vertical"))
    desk.open("c")
    desk.focus("c")
    frames = desk.frames()
    assert frames["a"][0] < frames["b"][0] == frames["c"][0], frames
    assert frames["b"][1] < frames["c"][1], frames
    return desk


@pytest.fixture
def tabbed(desk):
    """a on the left, a tabbed group of b, c, d on the right, with the focus on c."""
    desk.open("a", "b")
    desk.focus("b")
    desk.run(act("LayoutTabbedToggle"))
    desk.open("c", "d")
    desk.focus("c")
    frames = desk.frames()
    assert frames["a"][0] < frames["b"][0], frames
    assert frames["b"] == frames["c"] == frames["d"], frames
    return desk


def _near(actual, expected, tolerance=PX):
    """Same windows, every edge within the tolerance."""
    return actual.keys() == expected.keys() and all(
        abs(edge - wanted) <= tolerance
        for name in expected
        for edge, wanted in zip(_edges(actual[name]), _edges(expected[name]), strict=True)
    )


def _edges(frame):
    x, y, width, height = frame
    return (x, y, x + width, y + height)


def _shift(frames, **by):
    """`frames` with edges moved: _shift(f, a=(left, top, right, bottom))."""
    moved = dict(frames)
    for name, deltas in by.items():
        x, y, right, bottom = (e + d for e, d in zip(_edges(frames[name]), deltas, strict=True))
        moved[name] = (x, y, right - x, bottom - y)
    return moved


class TestResize:
    """WindowResize{Left,Right,Top,Bottom} move one edge, and the neighbour with it."""

    def test_float_moves_only_its_own_edge(self, row):
        before = row.run(act("FloatToggle", **FLOAT))
        for edge, name in enumerate(("Left", "Top", "Right", "Bottom")):
            deltas = [0, 0, 0, 0]
            deltas[edge] = -30 if edge < 2 else 30
            after = row.run(act(f"WindowResize{name}", amount=30))
            assert _near(after, _shift(before, b=deltas)), (name, before, after)
            before = after

    def test_maximized_window_goes_back_to_its_tile_first(self, row):
        before = row.frames()
        row.on("b", f"win.maximize({BOTH})")
        wait_for(
            lambda: row.frames()["b"][2] == row.work_area()[2],
            message="precondition: b is not maximized",
        )
        assert _near(row.run(act("WindowResizeRight", amount=60)), before)
        after = row.run(act("WindowResizeRight", amount=60))
        assert _near(after, _shift(before, b=(0, 0, 60, 0), c=(60, 0, 0, 0))), (before, after)


class TestNextAndPrevious:
    """FocusNext/Prev and SwapNext/Prev go around the window's own container."""

    def test_focus_shows_the_tab(self, tabbed):
        """In a tabbed group the window that takes focus is the one on top; the window
        beside the group is not part of the round."""
        for command, order in (("FocusNext", "dbc"), ("FocusPrev", "bdc")):
            for name in order:
                tabbed.run(act(command))
                tabbed.wait_focus(name)
                assert tabbed.top() == name


# Commands that place or resize the focused window, or look for another one.
PLACING = [
    *(act(verb, d) for verb in ("Focus", "Swap", "Move") for d in ("Left", "Right", "Up", "Down")),
    *(act(name) for name in ("FocusNext", "FocusPrev", "SwapNext", "SwapPrev")),
    *(act(name) for name in ("WindowSwapLastActive", "WindowGoldenRatio", "WindowResetSizes")),
    *(
        act(f"WindowResize{e}", amount=n)
        for e in ("Left", "Right", "Top", "Bottom")
        for n in (60, -60)
    ),
    act("WindowExpand", amount=60),
    act("WindowShrink", amount=60),
]
# The rest that act on a window or a container.
LAYOUT = [
    act("FloatToggle", **FLOAT),
    act("FloatClassToggle", **FLOAT),
    act("Split", orientation="vertical"),
    act("Split", orientation="horizontal"),
    *(act(name) for name in ("LayoutToggle", "LayoutStackedToggle", "LayoutTabbedToggle")),
    *(act("SnapLayoutMove", d, amount=1 / 3) for d in ("Left", "Right", "Center")),
    *(act(name) for name in ("WorkspaceMonocleToggle", "MovePointerToFocus")),
]


class TestOnACoveringWindow:
    """A fullscreen or maximized tile keeps covering the screen while a command changes
    its place, and has that place once it is a tile again."""

    @pytest.mark.parametrize(
        "cover, uncover, keeps_on_focus_out",
        [
            ("win.make_fullscreen()", "win.unmake_fullscreen()", True),
            (f"win.maximize({BOTH})", f"win.unmaximize({BOTH})", False),
        ],
        ids=["fullscreen", "maximized"],
    )
    def test_commands_change_the_place_behind_it(self, row, cover, uncover, keeps_on_focus_out):
        at = row.frames()
        row.on("b", cover)
        covering = row.frames()["b"]
        assert covering[2] == row.work_area()[2], "precondition: b does not cover the screen"
        for action, a, c in (
            (act("Swap", "Left"), at["b"], at["c"]),
            (act("SwapPrev"), at["b"], at["a"]),
            (act("Move", "Left"), at["c"], at["a"]),
        ):
            after = row.run(action)
            assert _near(after, {"a": a, "b": covering, "c": c}), (action, after)
            assert row.focused() == row.top() == "b", action
        after = row.run(act("WindowExpand", amount=60))
        assert _near(after, {**after, "b": covering, "c": at["a"]}), after
        row.on("b", uncover)
        tiled = {"a": at["c"], "b": at["b"], "c": at["a"]}
        expected = _shift(tiled, a=(60, 0, 0, 0), b=(0, 0, 60, 0))
        assert _near(row.frames(), expected), (expected, row.frames())

        # Focus goes to the neighbour, over a fullscreen window and out of a maximized one
        row.on("b", cover)
        after = row.run(act("Focus", "Left"))
        row.wait_focus("c")
        assert row.top() == "c"
        assert _near({"b": after["b"]}, {"b": covering if keeps_on_focus_out else expected["b"]})

    @pytest.mark.parametrize("direction, other", [("Left", "a"), ("Right", "c")])
    def test_swap_of_a_fullscreen_window(self, row, direction, other):
        """The other window takes its place in the row, not the screen (forge-1w5j). One of
        the two neighbours is exactly as wide as that place."""
        place = row.frames()["b"]
        row.on("b", "win.make_fullscreen()")
        after = row.run(act("Swap", direction))
        assert _near({other: after[other]}, {other: place}), after

    def test_resize_of_a_fullscreen_window(self, row):
        """Its edge moves by the amount, from where it is in the row and not from the
        edge of the screen."""
        before = row.frames()
        row.on("b", "win.make_fullscreen()")
        covering = row.frames()["b"]
        after = row.run(act("WindowResizeRight", amount=60))
        assert after["b"] == covering, after
        row.on("b", "win.unmake_fullscreen()")
        expected = _shift(before, b=(0, 0, 60, 0), c=(60, 0, 0, 0))
        assert _near(row.frames(), expected), (before, row.frames())


class TestFloat:
    @pytest.mark.parametrize("command", ["FloatToggle", "FloatNonPersistentToggle"])
    def test_float_takes_the_given_place_and_back(self, row, command):
        """65 % by 75 % of the work area in its centre; the others share the row."""
        before = row.frames()
        x, y, width, height = row.work_area()
        after = row.run(act(command, **FLOAT))
        try:
            fx, fy, fw, fh = after["b"]
            assert abs(fw - 0.65 * width) <= PX and abs(fh - 0.75 * height) <= PX, after
            assert abs(fx - x - (width - fw) / 2) <= PX, after
            assert abs(fy - y - (height - fh) / 2) <= PX, after
            assert row.top() == "b"
        finally:
            back = row.run(act(command, **FLOAT))
        assert _near(back, before), (before, back)


class TestSnap:
    """SnapLayoutMove floats the window on a part of the screen."""

    def test_thirds_and_center(self, row):
        x, y, width, height = row.work_area()
        before = row.frames()
        gap = (before["a"][0] - x) // 2  # half of it is around the row, half around each tile
        third = round(width / 3)
        for direction, thirds in (("Left", 1), ("Left", 2), ("Right", 1), ("Right", 2)):
            after = row.run(act("SnapLayoutMove", direction, amount=thirds / 3))
            left = x if direction == "Left" else x + width - thirds * third
            slot = (left + gap, y + gap, thirds * third - 2 * gap, height - 2 * gap)
            assert _near({"b": after["b"]}, {"b": slot}), (direction, thirds, after)
            assert row.top() == "b"
            # The two tiles left share the screen
            assert after["a"][0] == before["a"][0], after
            assert abs(after["a"][2] - after["c"][2]) <= PX, after
            assert abs(after["c"][0] + after["c"][2] - (x + width - 2 * gap)) <= PX, after

        row.on("b", f"win.move_resize_frame(false, {x + 20}, {y + 30}, 700, 500)")
        after = row.run(act("SnapLayoutMove", "Center"))
        centred = (x + (width - 700) // 2, y + (height - 500) // 2, 700, 500)
        assert _near({"b": after["b"]}, {"b": centred}), after

        assert _near(row.run(act("FloatToggle", **FLOAT)), before)


class TestPointerToFocus:
    def test_pointer_goes_into_the_focused_window(self, row, input_sim):
        frames = row.frames()
        x, y, width, height = frames["a"]
        row.shell.simulate_mouse_move(x + width // 2, y + height // 2)

        def pointer():
            return row.shell.eval("JSON.stringify(global.get_pointer().slice(0, 2))")

        def inside(name):
            fx, fy, fw, fh = frames[name]
            return lambda p: fx <= p[0] < fx + fw and fy <= p[1] < fy + fh

        wait_for(pointer, predicate=inside("a"), message="the pointer did not start in a")
        row.run(act("MovePointerToFocus"))
        wait_for(pointer, predicate=inside("b"), message="the pointer did not go to b")
        # Already inside: it stays where the user has it
        x, y, width, height = frames["b"]
        spot = [x + 50, y + height - 60]
        row.shell.simulate_mouse_move(*spot)
        wait_for(pointer, predicate=lambda p: p == spot, message="the pointer did not move")
        row.run(act("MovePointerToFocus"))
        assert pointer() == spot
        assert row.focused() == "b"
