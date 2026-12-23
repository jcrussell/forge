#!/usr/bin/env python3
"""Forge e2e test window: one plain GTK4 toplevel per process.

The e2e fixtures launch this instead of a real application. It is deliberately
not a Gtk.Application: it owns no D-Bus name, so every launch is its own process
and a window lives exactly as long as that process. (gnome-text-editor's
single-instance primary idled out between tests and took freshly opened windows
down with it — forge-obka.)

--class sets the X11 WM_CLASS and the Wayland app_id (both come from the GLib
program name). --title gives each window a unique token the fixtures match on.

A dialog is a modal child with transient-for set to the main window, which is
what Forge's dialog float rule keys on, titled "<title> (dialog)". --dialog opens
one at startup; SIGUSR1 opens one later and SIGUSR2 closes it, so a test can
open a dialog over a window that is already tiled. --modeless makes it one that
does not block the main window, which a user can maximize on Wayland.

SIGHUP adds " (renamed)" to the title. SIGWINCH presents the main window, which
asks for attention when another window has the focus. A right click opens a menu
at the pointer, wider than what is left of a tile near its edge.

--min-size WxH gives the main window a minimum size and --fixed makes it
non-resizable, for layouts whose slot the window cannot take.

The process exits when its main window is closed.
"""

import argparse
import signal
import sys

import gi

gi.require_version("Gtk", "4.0")
from gi.repository import GLib  # noqa: E402

DEFAULT_SIZE = (800, 600)
DIALOG_SIZE = (400, 200)
MENU_SIZE = (300, 200)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--class", dest="wm_class", default="forge-test-window")
    parser.add_argument("--title", default="Forge Test Window")
    parser.add_argument("--dialog", action="store_true", help="open the dialog at startup")
    parser.add_argument("--modeless", action="store_true", help="make the dialog not modal")
    parser.add_argument("--min-size", metavar="WxH", help="minimum size of the main window")
    parser.add_argument("--fixed", action="store_true", help="make the main window non-resizable")
    args = parser.parse_args()

    # Must happen before GTK initializes the display connection.
    GLib.set_prgname(args.wm_class)
    from gi.repository import Gdk, Gtk

    loop = GLib.MainLoop()
    main_window = Gtk.Window(title=args.title)
    main_window.set_default_size(*DEFAULT_SIZE)
    if args.min_size:
        main_window.set_size_request(*(int(n) for n in args.min_size.split("x")))
    if args.fixed:
        main_window.set_resizable(False)
    main_window.connect("close-request", lambda _w: loop.quit() or False)
    dialog = None

    # The menu: a popover is a popup window of its own on X11 and Wayland
    content = Gtk.Box()
    main_window.set_child(content)
    menu = Gtk.Popover(has_arrow=False)
    menu.set_child(Gtk.Label(label="Menu", width_request=MENU_SIZE[0], height_request=MENU_SIZE[1]))
    menu.set_parent(content)

    def open_menu(_gesture, _presses, x, y):
        at = Gdk.Rectangle()
        at.x, at.y, at.width, at.height = int(x), int(y), 1, 1
        menu.set_pointing_to(at)
        menu.popup()

    right_click = Gtk.GestureClick(button=3)
    right_click.connect("pressed", open_menu)
    content.add_controller(right_click)

    def rename(*_args):
        main_window.set_title(f"{args.title} (renamed)")
        return GLib.SOURCE_CONTINUE

    def ask_for_attention(*_args):
        main_window.present()
        return GLib.SOURCE_CONTINUE

    def open_dialog(*_args):
        nonlocal dialog
        if dialog is None:
            dialog = Gtk.Window(title=f"{args.title} (dialog)")
            dialog.set_default_size(*DIALOG_SIZE)
            dialog.set_transient_for(main_window)
            dialog.set_modal(not args.modeless)
            dialog.connect("close-request", lambda _w: close_dialog() or True)
            dialog.present()
        return GLib.SOURCE_CONTINUE

    def close_dialog(*_args):
        nonlocal dialog
        if dialog is not None:
            dialog.destroy()
            dialog = None
        return GLib.SOURCE_CONTINUE

    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGUSR1, open_dialog)
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGUSR2, close_dialog)

    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGHUP, rename)
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGWINCH, ask_for_attention)

    main_window.present()
    if args.dialog:
        open_dialog()

    loop.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
