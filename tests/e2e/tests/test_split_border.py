"""forge-36le: the yellow split-direction hint border must render for the
focused tiled window in a split.

The bug was a pure St rendering issue: showWindowBorders() correctly created a
visible, correctly-classed, correctly-positioned split hint St.Bin, but St does
not paint an asymmetric (single-side) border when a border-radius is set, so the
one-edge directional hint never appeared. The fix drops border-radius on the
.window-split-{horizontal,vertical} classes.

This guards the logic invariants the bin depends on (created, focused-visible,
correct directional class + asymmetric border widths). A headless container
cannot raster-capture to assert the painted pixels; the actor/theme-node state
below is the strongest deterministic signal available.
"""

import json

# Force a synchronous border-layout pass, then report the focused window's
# split hint actor + its St theme node's computed per-side border widths.
PROBE_JS = r"""
(() => {
  const ext = Main.extensionManager.lookup('forge@jcrussell.github.io').stateObj;
  const wm = ext && ext.extWm;
  if (!wm) return JSON.stringify({err: 'no-wm'});
  try { wm.updateBorderLayout(); } catch (e) { return JSON.stringify({err: 'ublayout:' + e}); }
  const mw = wm.focusMetaWindow;
  if (!mw) return JSON.stringify({err: 'no-focus'});
  const actor = mw.get_compositor_private();
  const node = wm.findNodeWindow(mw);
  const parent = node && node.parentNode;
  const { internals } = globalThis._forgeTestBridge;
  const sb = actor && internals.bordersOf(wm, actor).split;
  const cls = (a) => a ? (a.get_style_class_name ? a.get_style_class_name() : a.style_class) : null;
  let borderW = null;
  try {
    // St.Side order: TOP=0, RIGHT=1, BOTTOM=2, LEFT=3.
    const tn = sb && sb.get_theme_node && sb.get_theme_node();
    if (tn) borderW = [0,1,2,3].map((s) => tn.get_border_width(s));
  } catch (e) { borderW = 'err:' + e; }
  const fr = mw.get_frame_rect();
  return JSON.stringify({
    parentLayout: parent && parent.layout,
    appearsFocused: mw.appears_focused,
    hasSplitBorder: !!sb,
    splitClass: cls(sb),
    splitVisible: sb ? sb.visible : null,
    splitInGroup: sb ? global.window_group.contains(sb) : false,
    borderWidthsTRBL: borderW,
    splitWidth: sb ? sb.width : null,
    splitHeight: sb ? sb.height : null,
    frameWidth: fr.width,
    frameHeight: fr.height,
    focusBorderRadius: wm.ext.settings.get_uint('focus-border-radius'),
  });
})()
"""


def test_split_border_renders_for_focused_split_window(shell_proxy, two_windows):
    # Headless older Mutter (GNOME 45-48) drops display focus after a mid-test
    # launch, so focusMetaWindow (= global.display.get_focus_window()) is null and
    # the probe returns 'no-focus' (forge-fjs/forge-gwo). Pin focus onto a window in
    # the HSPLIT deterministically before probing, like test_window_swap does.
    pinned = shell_proxy.activate_last_sibling_of("HSPLIT")
    assert "id" in pinned, f"could not pin a window in the HSPLIT: {pinned!r}"
    shell_proxy.wait_for_forge_settled()

    probe = shell_proxy.eval(PROBE_JS)
    print("\nsplit-border probe:", json.dumps(probe, indent=2))

    assert isinstance(probe, dict), f"probe failed: {probe!r}"
    assert "err" not in probe, f"probe error: {probe.get('err')}"

    # Two windows tile side-by-side under the monitor: a horizontal split.
    assert probe["parentLayout"] == "HSPLIT"
    assert probe["appearsFocused"] is True

    # The split-direction bin must exist, carry the directional class, be
    # parented in window_group, and be shown for the focused window.
    assert probe["hasSplitBorder"] is True
    assert "window-split-horizontal" in (probe["splitClass"] or "")
    assert probe["splitInGroup"] is True
    assert probe["splitVisible"] is True

    # The horizontal hint is a single right-edge border (T,R,B,L) = (0,3,0,0).
    # This is what St failed to paint while a border-radius was also set.
    assert probe["borderWidthsTRBL"] == [0, 3, 0, 0], probe["borderWidthsTRBL"]

    # forge: the right-edge hint is shortened along its long (vertical) axis by the
    # focus-border radius at each end so it no longer overshoots the window's rounded
    # corners. Without the fix the bin is frameHeight + 2*inset (longer than the
    # window); with it, 2*radius (28 at the default) exceeds 2*inset (6), making the
    # drawn edge strictly shorter than the window frame.
    assert probe["focusBorderRadius"] > 0, probe["focusBorderRadius"]
    assert probe["splitHeight"] < probe["frameHeight"], (
        probe["splitHeight"],
        probe["frameHeight"],
    )
    # The cross axis (width) stays expanded by the inset so the edge sits flush on the
    # window's outer border rather than inside it.
    assert probe["splitWidth"] >= probe["frameWidth"], (
        probe["splitWidth"],
        probe["frameWidth"],
    )
