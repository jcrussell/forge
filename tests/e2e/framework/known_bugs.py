"""The bugs Forge has that a test shows: each test, its bead, and where the bug is.

conftest.py marks these as strict expected failures, so the test still runs, and passing
fails the run: whoever fixes a bug removes its line here. A test that is parametrized is
named with its parameters, or without them for all.
"""

from .constants import IS_WAYLAND

EVERYWHERE = "everywhere"
# From GNOME 50 Forge knows a window's minimum size
BEFORE_50 = "before GNOME 50"
WAYLAND = "Wayland"
WAYLAND_BEFORE_49 = "Wayland before GNOME 49"

KNOWN_BUGS = {
    "test_change_of_direction_moves_the_other_edge": ("forge-rgtz", EVERYWHERE),
    "test_commands_change_the_place_behind_it[fullscreen]": ("forge-1w5j", WAYLAND_BEFORE_49),
    "test_dialog_of_a_window_outside_the_group_stays_behind_the_shown_tab": (
        "forge-305e",
        EVERYWHERE,
    ),
    "test_directional_focus_passes_a_dialog": ("forge-0qso", EVERYWHERE),
    "test_edge_of_a_window_wider_than_its_slot_does_not_jump": ("forge-fote", BEFORE_50),
    "test_focus_there_and_back_ends_on_top": ("forge-ua53", WAYLAND),
    "test_focus_there_and_back_in_a_burst_ends_on_top": ("forge-ua53", WAYLAND),
    "test_group_resize_starts_from_the_layout_at_the_first_motion": ("forge-tdly", EVERYWHERE),
    "test_held_key_grows_a_window_wider_than_its_slot": ("forge-qfyb", BEFORE_50),
    "test_hidden_tab_that_goes_fullscreen_stays_visible": ("forge-gs9w", EVERYWHERE),
    "test_move_right_crosses_past_a_minimized_window": ("forge-m74h", EVERYWHERE),
    "test_resize_of_a_fullscreen_window": ("forge-fote", EVERYWHERE),
    "test_resize_of_a_tile_with_an_open_dialog": ("forge-dqo3", EVERYWHERE),
    "test_split_hint_follows_the_radius": ("forge-y9n1", EVERYWHERE),
    "test_swap_of_a_fullscreen_window[Left-a]": ("forge-1w5j", WAYLAND_BEFORE_49),
    "test_title_bars_that_do_not_fit_shrink": ("forge-ahk2", EVERYWHERE),
    "test_window_that_opens_during_a_resize_keeps_its_share": ("forge-ygfi", EVERYWHERE),
}


def known_bug(item, shell_major: int):
    """The bead of the bug `item` shows in this session, or None."""
    bead, where = KNOWN_BUGS.get(item.name) or KNOWN_BUGS.get(item.originalname) or (None, None)
    here = {
        None: False,
        EVERYWHERE: True,
        BEFORE_50: shell_major < 50,
        WAYLAND: IS_WAYLAND,
        WAYLAND_BEFORE_49: IS_WAYLAND and shell_major < 49,
    }
    return bead if here[where] else None
