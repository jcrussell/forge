"""Where every window of a layout is, to the pixel (docs/user/layouts.md, Splits, Stacked and tabbed).

Two layouts are built with commands and compared with two things under each set of gaps, margins and title bars: the
frames recorded on v2026.12 (LAYOUTS), and the rules the layout has to keep (layout_notation.Screen.check).
That the arithmetic holds for any layout is tests/unit/layouts/geometry.test.js; this is that real windows, title bars
and settings follow it.
"""

import re

import pytest
from framework.geometry import as_rect

from .layout_notation import Screen, parse, windows_in

# A fresh monitor of the test session: 1920x1080 under the 32 px top bar
WORK_AREA = (0, 32, 1920, 1048)

# How far a tile's edge may be from the recorded one: how a split shares out the pixels that do not divide evenly is
# not fixed (layout_notation.py). A split of n tiles has at most n - 1 of them, and nested ones add up.
ROUNDING = 5

SETTINGS = {
    "default": {},
    "gap 0": {"window-gap-size": 0},
    "gap 32": {"window-gap-size": 8, "window-gap-size-increment": 4},
    "margins": {
        "window-margin-left": 11,
        "window-margin-right": 20,
        "window-margin-top": 30,
        "window-margin-bottom": 45,
    },
    "bars at the bottom": {"tab-position": "bottom", "stacked-tab-bar-height": 20},
    "tall bars": {"stacked-tab-bar-height": 80},
    "no bars": {"showtab-decoration-enabled": False},
}

# The frames of each layout under each of SETTINGS on v2026.12: window x,y widthxheight
LAYOUTS = {
    "H[T[A B] V[C D E]]": {
        "default": "A 8,75 948x997  B 8,75 948x997  C 964,40 948x338  D 964,386 948x338  E 964,732 948x340",
        "gap 0": "A 0,67 960x1013  B 0,67 960x1013  C 960,32 960x349  D 960,381 960x349  E 960,730 960x350",
        "gap 32": "A 64,131 864x885  B 64,131 864x885  C 992,96 864x264  D 992,424 864x264  E 992,752 864x264",
        "margins": "A 19,105 932x922  B 19,105 932x922  C 959,70 933x313  D 959,391 933x313  E 959,712 933x315",
        "bars at the bottom": "A 8,40 948x1012  B 8,40 948x1012  C 964,40 948x338  D 964,386 948x338  E 964,732 948x340",
        "tall bars": "A 8,120 948x952  B 8,120 948x952  C 964,40 948x338  D 964,386 948x338  E 964,732 948x340",
        "no bars": "A 8,40 948x1032  B 8,40 948x1032  C 964,40 948x338  D 964,386 948x338  E 964,732 948x340",
    },
    "H[A T[B S[C D]]]": {
        "default": "A 8,40 948x1032  B 964,75 948x997  C 964,145 948x927  D 964,145 948x927",
        "gap 0": "A 0,32 960x1048  B 960,67 960x1013  C 960,137 960x943  D 960,137 960x943",
        "gap 32": "A 64,96 864x920  B 992,131 864x885  C 992,201 864x815  D 992,201 864x815",
        "margins": "A 19,70 932x957  B 959,105 933x922  C 959,175 933x852  D 959,175 933x852",
        "bars at the bottom": "A 8,40 948x1032  B 964,40 948x1012  C 964,40 948x972  D 964,40 948x972",
        "tall bars": "A 8,40 948x1032  B 964,120 948x952  C 964,280 948x792  D 964,280 948x792",
        "no bars": "A 8,40 948x1032  B 964,40 948x1032  C 964,40 948x1032  D 964,40 948x1032",
    },
}


@pytest.fixture
def screen(shell_proxy, restore_settings, launch_window):
    assert as_rect(shell_proxy.get_workspace_rect()) == WORK_AREA
    return Screen(shell_proxy, restore_settings, launch_window)


def _recorded(line):
    """{window: (x, y, width, height)} of a line of LAYOUTS."""
    found = re.findall(r"(\w) (\d+),(\d+) (\d+)x(\d+)", line)
    return {letter: tuple(int(n) for n in rect) for letter, *rect in found}


def _check_recorded(screen, recorded, name):
    """No edge of a frame is further than ROUNDING from the recorded one."""
    frames = screen.frames()
    assert frames.keys() == recorded.keys(), f"{name}: {frames}"
    for letter, (x, y, width, height) in recorded.items():
        fx, fy, fwidth, fheight = frames[letter]
        edges = (fx - x, fy - y, fx + fwidth - x - width, fy + fheight - y - height)
        assert max(abs(edge) for edge in edges) <= ROUNDING, (
            f"{name}: {letter} is at {frames[letter]}, recorded {recorded[letter]}; all: {frames}"
        )


def _check_strips(screen, text, name):
    """The title bars of every group are beside its windows: as wide as they are, not over them."""
    get = screen.settings.get
    bar = get("stacked-tab-bar-height") if get("showtab-decoration-enabled") else 0
    frames = screen.frames()
    groups = []

    def walk(node):
        if not isinstance(node, str):
            if node[0] in "ST":
                groups.append(node)
            for child, _ in node[1]:
                walk(child)

    walk(parse(text))
    strips = screen.strips()
    assert len(strips) == (len(groups) if bar else 0), f"{name}: {strips}"
    for (kind, children), (_layout, (x, y, width, height)) in zip(groups, strips):
        rects = [frames[w] for child, _ in children for w in windows_in(child)]
        left, top = min(r[0] for r in rects), min(r[1] for r in rects)
        right, bottom = max(r[0] + r[2] for r in rects), max(r[1] + r[3] for r in rects)
        assert height == bar * (len(children) if kind == "S" else 1), f"{name}: {strips}"
        assert x <= left and x + width >= right, f"{name}: narrower than {frames}: {strips}"
        assert width <= right - left + 20, f"{name}: wider than {frames}: {strips}"
        beside = y - bottom if get("tab-position") == "bottom" else top - y - height
        assert 0 <= beside <= max(2 * screen.gap(), 4), (
            f"{name}: {beside} px from {frames}: {strips}"
        )


class TestFrames:
    @pytest.mark.parametrize("text", LAYOUTS)
    def test_every_frame_of_a_layout(self, screen, restore_settings, text):
        """Each window is where v2026.12 puts it; the windows fill the work area inside the margins, with even gaps,
        and do not overlap; title bars sit beside the windows of their group."""
        screen.build(text)
        for name, settings in SETTINGS.items():
            for key, value in settings.items():
                restore_settings.set(key, value)
            screen.check(text)
            _check_recorded(screen, _recorded(LAYOUTS[text][name]), name)
            _check_strips(screen, text, name)
            for key in settings:
                restore_settings.restore(key)

    def test_title_bars_that_do_not_fit_shrink(self, screen, restore_settings):
        """Six stacked windows with title bars of 200 px in 1040: the column and the windows stay on the screen
        (forge-ahk2)."""
        screen.open("A")
        screen.command("A", "LayoutStackedToggle")
        for letter in "BCDEF":
            screen.open(letter)
        screen.check("H[S[A B C D E F]]")
        restore_settings.set("stacked-tab-bar-height", 200)
        screen.sp.wait_for_layout_landed()
        ((_, (_, y, _, height)),) = screen.strips()
        frames = screen.frames()
        assert y >= 32 and 6 * 100 < height and y + height <= 1080, (y, height, frames)
        assert all(top + size <= 1080 for _, top, _, size in frames.values()), frames
