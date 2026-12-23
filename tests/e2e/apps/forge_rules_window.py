#!/usr/bin/env python3
"""A GTK4 window whose title, class and X11 window type a test chooses and can change.

For the window rules, which match on what a window says about itself. forge_test_window.py
sets the class once and carries a title the fixtures match on; this one takes commands on
stdin while it is open:

    title <text>    set the title (empty for none)
    class <name>    change the X11 WM_CLASS or the Wayland app_id

--type utility|splash|dialog sets _NET_WM_WINDOW_TYPE before the window maps. X11 only:
Wayland has no window types.

The process exits when the window is closed.
"""

import argparse
import ctypes
import sys

import gi

gi.require_version("Gdk", "4.0")
gi.require_version("Gtk", "4.0")
from gi.repository import GLib  # noqa: E402

XA_ATOM = 4
PROP_MODE_REPLACE = 0


class X11Window:
    """The few Xlib calls GDK 4 has no API for, on a connection of their own."""

    class ClassHint(ctypes.Structure):
        _fields_ = [("res_name", ctypes.c_char_p), ("res_class", ctypes.c_char_p)]

    def __init__(self, xid):
        self.xid = ctypes.c_ulong(xid)
        self.lib = ctypes.CDLL("libX11.so.6")
        self.lib.XOpenDisplay.restype = ctypes.c_void_p
        self.lib.XInternAtom.restype = ctypes.c_ulong
        self.display = ctypes.c_void_p(self.lib.XOpenDisplay(None))

    def set_type(self, name):
        atom = self.lib.XInternAtom
        value = ctypes.c_ulong(atom(self.display, f"_NET_WM_WINDOW_TYPE_{name}".encode(), 0))
        prop = ctypes.c_ulong(atom(self.display, b"_NET_WM_WINDOW_TYPE", 0))
        self.lib.XChangeProperty(
            self.display,
            self.xid,
            prop,
            ctypes.c_ulong(XA_ATOM),
            32,
            PROP_MODE_REPLACE,
            ctypes.byref(value),
            1,
        )
        self.lib.XSync(self.display, 0)

    def set_class(self, name):
        hint = self.ClassHint(name.encode(), name.encode())
        self.lib.XSetClassHint(self.display, self.xid, ctypes.byref(hint))
        self.lib.XSync(self.display, 0)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--class", dest="wm_class", required=True)
    parser.add_argument("--title", required=True)
    parser.add_argument("--type", choices=["utility", "splash", "dialog"])
    parser.add_argument("--size", default="500x400", metavar="WxH")
    args = parser.parse_args()

    GLib.set_prgname(args.wm_class)
    from gi.repository import Gdk, Gtk

    loop = GLib.MainLoop()
    window = Gtk.Window(title=args.title)
    window.set_default_size(*(int(n) for n in args.size.split("x")))
    window.connect("close-request", lambda _w: loop.quit() or False)
    window.realize()

    x11 = None
    if type(Gdk.Display.get_default()).__name__ == "X11Display":
        gi.require_version("GdkX11", "4.0")
        from gi.repository import GdkX11

        window.get_display().sync()
        x11 = X11Window(GdkX11.X11Surface.get_xid(window.get_surface()))
    if args.type:
        if x11 is None:
            sys.exit("--type needs X11")
        x11.set_type(args.type.upper())

    def set_class(name):
        if x11:
            x11.set_class(name)
        else:
            gi.require_version("GdkWayland", "4.0")
            from gi.repository import GdkWayland

            GdkWayland.WaylandToplevel.set_application_id(window.get_surface(), name)
            # app_id is sent with the next commit
            window.queue_draw()

    def on_stdin(_source, _condition):
        line = sys.stdin.readline()
        if not line:
            return GLib.SOURCE_REMOVE
        command, _, value = line.rstrip("\n").partition(" ")
        {"title": window.set_title, "class": set_class}[command](value)
        return GLib.SOURCE_CONTINUE

    GLib.io_add_watch(sys.stdin, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP, on_stdin)

    window.present()
    loop.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
