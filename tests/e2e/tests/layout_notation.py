"""Layouts written as text, for the test_layout_* tests: build one, and compare the frames on screen with one.

H[A V[B C]:2 T[D E]] is a horizontal split of three: window A, a vertical split of B and C twice as wide as A, and
a tabbed group of D and E. S[...] is a stacked group. A split's children are equal unless a weight follows them.

`Screen.check` reads frames only. It derives the place of every window and container from them, and wants each split
filled to the pixel: the children end to end from the first pixel to the last, on the whole of the other axis,
with the same gap round every window; and the children of a group all in one place, beside its title bars. How the
pixels that do not divide evenly are shared out is left open: up to v2026.12 one tile takes them all, since then
the first tiles take one each. So a tile may be up to one pixel per tile of its split away from its exact share.
"""

import re

from framework.geometry import as_rect
from framework.wait import WaitTimeoutError, wait_for

LAYOUTS = {"H": "HSPLIT", "V": "VSPLIT", "S": "STACKED", "T": "TABBED"}


def parse(text):
    """The layout as nested (kind, [(child, weight)]) tuples; a window is its letter."""
    tokens = re.findall(r"[HVST]\[|\]|[A-Z](?!\[)|:[\d.]+", text)
    assert "".join(tokens) == text.replace(" ", ""), f"not a layout: {text}"

    def node(i):
        token = tokens[i]
        i += 1
        if not token.endswith("["):
            return token, i
        children = []
        while tokens[i] != "]":
            child, i = node(i)
            weight = 1.0
            if tokens[i].startswith(":"):
                weight, i = float(tokens[i][1:]), i + 1
            children.append((child, weight))
        return (token[0], children), i + 1

    return node(0)[0]


def first_window(node):
    return node if isinstance(node, str) else first_window(node[1][0][0])


def windows_in(node):
    return [node] if isinstance(node, str) else [w for c, _ in node[1] for w in windows_in(c)]


class Screen:
    """The test's windows by letter, on a monitor that starts empty and splits horizontally."""

    def __init__(self, shell_proxy, settings, launch_window):
        self.sp, self.settings, self._launch = shell_proxy, settings, launch_window
        self.titles = {}
        for key, value in {
            "auto-split-enabled": False,
            "move-pointer-focus-enabled": False,
            "window-gap-size": 4,
            "window-gap-size-increment": 1,
            "stacked-tab-bar-height": 35,
        }.items():
            settings.set(key, value)

    # --- Doing ---------------------------------------------------------------------------------

    def open(self, letter, app="forge-test-window", args=None):
        self.titles[letter] = self._launch(app, args)["title"]

    def focus(self, letter):
        self.sp.activate_window(self.titles[letter])

    def command(self, letter, name, **action):
        """Focus the window and run a Forge command on it, as its shortcut does."""
        self.focus(letter)
        self.sp.wait_for_forge_settled()
        self.sp.invoke_forge_action({"name": name, **action})
        self.sp.wait_for_layout_landed()

    def run(self, letter, js):
        """Run `js` with `win` as the Meta.Window: what the app or Mutter does to its window."""
        self.sp.on_window({"title": self.titles[letter]}, js)
        self.sp.wait_for_layout_landed()

    def close(self, letter):
        title = self.titles.pop(letter)
        self.sp.on_window(
            {"title": title}, "win.delete(global.display.get_current_time_roundtrip())"
        )
        wait_for(
            lambda: all(w["title"] != title for w in self.sp.get_windows()),
            interval=0.03,
            message=f"{letter} did not close",
        )
        self.sp.wait_for_layout_landed()

    def minimize(self, letter):
        self.run(letter, "win.minimize()")

    def unminimize(self, letter):
        self.run(
            letter, "win.unminimize(); win.activate(global.display.get_current_time_roundtrip())"
        )

    def float(self, letter):
        """Float the window, or tile it again (Super+c)."""
        self.command(
            letter, "FloatToggle", mode="float", x="center", y="center", width=0.3, height=0.3
        )

    def split(self, letter, orientation):
        self.command(letter, "Split", orientation=orientation)

    def move(self, letter, direction):
        self.command(letter, "Move", direction=direction)

    def swap(self, letter, direction):
        self.command(letter, "Swap", direction=direction)

    def build(self, text):
        """Open windows and arrange them as `text`, with commands; equal shares. Checks the result."""
        root = parse(text)
        assert root[0] in "HV", "the monitor itself is a split"
        self._fill(root, None)
        self.check(text)

    def _fill(self, node, wrapped):
        """Make the container `node` round `wrapped`, its first window (None: the empty monitor)."""
        kind, children = node
        if wrapped is None:
            self.open(first_window(node))
            if kind == "V":
                self.command(first_window(node), "LayoutToggle")
        else:
            self.split(wrapped, "vertical" if kind == "V" else "horizontal")
        for child, _ in children[1:]:
            self.open(first_window(child))
        for child, _ in children:
            if not isinstance(child, str):
                self._fill(child, first_window(child))
        if kind in "ST":  # last: a window in a group cannot be split
            member = next(c for c, _ in children if isinstance(c, str))
            self.command(member, "LayoutTabbedToggle" if kind == "T" else "LayoutStackedToggle")

    # --- Looking -------------------------------------------------------------------------------

    def frames(self):
        """{letter: (x, y, width, height)} of the windows on screen."""
        by_title = {w["title"]: as_rect(w["rect"]) for w in self.sp.get_windows()}
        return {letter: by_title[t] for letter, t in self.titles.items() if t in by_title}

    def gap(self):
        get = self.settings.get
        return get("window-gap-size") * get("window-gap-size-increment")

    def area(self):
        """Where the tiles go: the work area without the screen-edge margins and one gap."""
        x, y, width, height = as_rect(self.sp.get_workspace_rect())
        top, bottom, left, right = (
            self.settings.get(f"window-margin-{side}")
            for side in ("top", "bottom", "left", "right")
        )
        gap = self.gap()
        return (
            x + left + gap,
            y + top + gap,
            width - left - right - 2 * gap,
            height - top - bottom - 2 * gap,
        )

    def mismatch(self, text, tolerance=0):
        """What of `text` the frames on screen are not, or None. `tolerance` px are added to what
        a share may be off by."""
        frames, gap = self.frames(), self.gap()
        get = self.settings.get
        bar = get("stacked-tab-bar-height") if get("showtab-decoration-enabled") else 0
        bottom = get("tab-position") == "bottom"

        def place(node):
            """The rect of a window with its gap, or of a container, from the frames in it."""
            if isinstance(node, str):
                x, y, width, height = frames[node]
                return (x - gap, y - gap, width + 2 * gap, height + 2 * gap)
            kind, children = node
            rects = [place(child) for child, _ in children]
            if kind in "ST":
                assert len(set(rects)) == 1, f"the windows of {node} are not in one place: {rects}"
                x, y, width, height = rects[0]
                bars = bar * (len(rects) if kind == "S" else 1)
                return (x, y if bottom else y - bars, width, height + bars)
            axis = 0 if kind == "H" else 1
            for one, next_one in zip(rects, rects[1:]):
                assert next_one[axis] == one[axis] + one[axis + 2], (
                    f"{node}: not end to end: {rects}"
                )
            other = 1 - axis
            assert len({(r[other], r[other + 2]) for r in rects}) == 1, (
                f"{node}: the other axis differs: {rects}"
            )
            size = sum(r[axis + 2] for r in rects)
            total = sum(weight for _, weight in children)
            for rect, (child, weight) in zip(rects, children):
                exact = size * weight / total
                assert abs(rect[axis + 2] - exact) <= len(rects) + tolerance, (
                    f"{child} is {rect[axis + 2]} px of {size}, not {exact:.0f}: {rects}"
                )
            whole = list(rects[0])
            whole[axis + 2] = size
            return tuple(whole)

        try:
            root = parse(text)
            assert set(windows_in(root)) <= set(frames), f"not on screen: {frames}"
            assert place(root) == self.area(), f"{place(root)} does not fill {self.area()}"
        except AssertionError as e:
            return f"{text}: {str(e).splitlines()[0]}\nframes: {frames}"
        return None

    def check(self, text, tolerance=0):
        """The frames on screen are the layout `text`: see the top of the file."""
        self.sp.wait_for_layout_landed()
        try:
            wait_for(lambda: self.mismatch(text, tolerance) is None, timeout=1.5)
        except WaitTimeoutError:
            raise AssertionError(self.mismatch(text, tolerance)) from None

    def strips(self):
        """The title bar strips on screen, as {layout: rect of the strip} by container kind."""
        return self.sp.eval(
            """JSON.stringify((() => {
                const B = globalThis._forgeTestBridge;
                return B.reduceTree(B.root(), (acc, n) => {
                    const strip = B.internals.stripOf(B.root(), n);
                    if (strip?.mapped) acc.push([n.layout, [strip.x, strip.y, strip.width, strip.height]]);
                    return { acc };
                }, []);
            })())"""
        )
