"""What the settings tests (test_settings_*.py) look at: frames, borders, title bars, the tray
icon and stacking, as they are on screen; and how they write a setting while Forge is off."""

import json

from framework.constants import FORGE_UUID, Timeout
from framework.geometry import as_rect
from framework.wait import wait_for
from fuzz.engine import EXT_STATE_ACTIVE, EXT_STATE_INACTIVE

CLASS_B = "forge-test-window-b"

_SCREEN_JS = r"""
(() => {
  const St = imports.gi.St;
  const rect = (a) => {
    const [x, y] = a.get_transformed_position();
    return [Math.round(x), Math.round(y), Math.round(a.width), Math.round(a.height)];
  };
  const cls = (a) => (a.get_style_class_name ? a.get_style_class_name() : null) || "";
  const shown = global.window_group.get_children().filter((a) => a.mapped && a.width > 1);
  const borders = [];
  const strips = [];
  const previews = [];
  for (const a of shown) {
    const kind = /\bwindow-(tiled|stacked|tabbed|floated)-border\b/.exec(cls(a))?.[1];
    const split = /\bwindow-split-(horizontal|vertical)\b/.exec(cls(a))?.[1];
    if (kind || split) {
      const node = a.get_theme_node();
      const c = node.get_border_color(St.Side.TOP);
      borders.push({
        kind: kind ?? `split-${split}`,
        rect: rect(a),
        color: [c.red, c.green, c.blue],
        radius: node.get_border_radius(St.Corner.TOPLEFT),
      });
    } else if (cls(a).startsWith("window-tilepreview-")) {
      previews.push(cls(a).slice("window-tilepreview-".length));
    } else if (a instanceof St.BoxLayout && cls(a) === "window-tabbed-bg") {
      const tabs = a.get_children().filter((t) => t.mapped);
      strips.push({ rect: rect(a), tabs: tabs.map(rect) });
    }
  }
  const icon = (a) =>
    (a.mapped && a instanceof St.Icon && a.icon_name === "view-grid-symbolic") ||
    a.get_children().some(icon);
  return JSON.stringify({
    borders,
    strips,
    previews,
    tray: icon(Main.panel.statusArea.quickSettings),
  });
})()
"""


def screen(shell_proxy) -> dict:
    """Forge's borders, title bar strips, drop previews and tray icon on screen now."""
    result = shell_proxy.eval(_SCREEN_JS)
    assert isinstance(result, dict), result
    return result


def border_kinds(shell_proxy) -> list:
    """The focus and split borders on screen, sorted: 'tiled', 'split-horizontal', ..."""
    return sorted(b["kind"] for b in screen(shell_proxy)["borders"])


def frames(shell_proxy) -> dict:
    """{title: (x, y, width, height)} of the windows of the active workspace."""
    return {w["title"]: as_rect(w["rect"]) for w in shell_proxy.get_windows()}


def landed(shell_proxy, *windows) -> list:
    """The frames of `windows` once Forge's layout has landed."""
    shell_proxy.wait_for_layout_landed()
    now = frames(shell_proxy)
    return [now[w["title"]] for w in windows]


def near(a, b, tolerance=2) -> bool:
    """Whether two rects are the same but for rounding."""
    return all(abs(p - q) <= tolerance for p, q in zip(a, b))


def columns(area, n, gap, margins=(0, 0, 0, 0)) -> list:
    """The frames of n equal tiles side by side in `area` (a dict), inside `margins`
    (top, bottom, left, right). Each tile keeps `gap` free on every side and so does the
    screen edge: 2 * gap between two tiles and at the edges."""
    top, bottom, left, right = margins
    x, y = area["x"] + left + gap, area["y"] + top + gap
    width = area["width"] - left - right - 2 * gap
    height = area["height"] - top - bottom - 2 * gap
    return [
        (
            round(x + i * width / n) + gap,
            y + gap,
            round(width / n) - 2 * gap,
            height - 2 * gap,
        )
        for i in range(n)
    ]


def assert_frames(actual, expected, message=""):
    assert len(actual) == len(expected) and all(near(a, e) for a, e in zip(actual, expected)), (
        f"{message}: frames {actual}, expected {expected}"
    )


def is_above(shell_proxy, upper, lower) -> bool:
    """Whether window `upper` is stacked over `lower` on screen."""
    order = shell_proxy.eval(
        "JSON.stringify(global.window_group.get_children().filter((a) => a.meta_window)"
        ".map((a) => a.meta_window.get_title()))"
    )
    return order.index(upper["title"]) > order.index(lower["title"])


def on_top_titles(shell_proxy) -> set:
    """The titles of the windows that are Always on Top."""
    return set(
        shell_proxy.eval(
            "JSON.stringify(global.display.list_all_windows()"
            ".filter((w) => w.is_above()).map((w) => w.get_title()))"
        )
    )


def close(shell_proxy, window):
    """Close `window` and wait until it is gone and Forge has laid the rest out."""
    shell_proxy.on_window(window, "win.delete(global.display.get_current_time_roundtrip())")
    wait_for(
        lambda: window["title"] not in frames(shell_proxy),
        message=f"{window['title']} did not close",
    )
    shell_proxy.wait_for_layout_landed()


def set_forge_enabled(shell_proxy, enabled):
    """Turn the extension on or off and wait until the shell has done it."""
    shell_proxy.fuzz_ext_set_enabled(enabled)
    state = EXT_STATE_ACTIVE if enabled else EXT_STATE_INACTIVE
    wait_for(
        shell_proxy.fuzz_ext_state,
        predicate=lambda s: s == state,
        timeout=Timeout.DEFAULT,
        message=f"Forge did not reach extension state {state}",
    )
    if enabled:
        shell_proxy.wait_for_layout_landed()


def write_while_disabled(shell_proxy, values):
    """Write {key: value} to Forge's settings while it is disabled, so that only its next
    start can apply them. The caller has restored each key before, or registered it."""
    assert shell_proxy.fuzz_ext_state() == EXT_STATE_INACTIVE
    shell_proxy.eval(
        "(() => { const s = Main.extensionManager.lookup(%s).stateObj.getSettings();"
        " for (const [key, value] of Object.entries(%s)) {"
        "   const type = s.get_value(key).get_type_string();"
        "   s.set_value(key, new imports.gi.GLib.Variant(type, value)); }"
        " return 'ok'; })()" % (json.dumps(FORGE_UUID), json.dumps(values))
    )
