#!/usr/bin/env python3
"""Forge e2e test window with GTK3 geometry hints, which GTK4 no longer has.

--inc WxH asks for sizes of whole cells, as terminals do (X11 only: Wayland has no such hint, and there
the app itself takes a size below the one it is given). --max-size WxH gives the window a maximum size.
Takes --class and --title like forge_test_window.py, and exits when its window closes.
"""

import argparse

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GLib  # noqa: E402

BASE = 4  # what is not cells, on each axis


def size(text):
    return tuple(int(n) for n in text.split("x"))


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--class", dest="wm_class", default="forge-test-hints")
    parser.add_argument("--title", default="Forge Test Window")
    parser.add_argument("--inc", type=size)
    parser.add_argument("--max-size", type=size)
    args = parser.parse_args()

    GLib.set_prgname(args.wm_class)
    from gi.repository import Gtk

    window = Gtk.Window(title=args.title)
    window.set_decorated(False)  # the test images have no icons for a GTK3 title bar
    geometry = Gdk.Geometry()
    geometry.base_width = geometry.base_height = BASE
    geometry.min_width = geometry.min_height = 100
    hints = Gdk.WindowHints.BASE_SIZE | Gdk.WindowHints.MIN_SIZE
    if args.inc:
        geometry.width_inc, geometry.height_inc = args.inc
        hints |= Gdk.WindowHints.RESIZE_INC
    if args.max_size:
        geometry.max_width, geometry.max_height = args.max_size
        hints |= Gdk.WindowHints.MAX_SIZE
    window.set_geometry_hints(None, geometry, hints)
    window.set_default_size(504, 304)
    window.connect("destroy", Gtk.main_quit)
    window.show_all()
    Gtk.main()


if __name__ == "__main__":
    main()
