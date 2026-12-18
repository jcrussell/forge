# Theming

Preferences → Appearance covers focus borders, colors, border radius, gaps, screen-edge
margins and the tab bar, and applies changes live. A color or size change reaches
every place that hint is drawn: window borders, drag previews and overview
thumbnails. Each group has a Reset.

## Gaps

- The gap between tiled windows is **Gap size** (`window-gap-size`, 4) times **Gap
  size multiplier** (`window-gap-size-increment`, 0–32); `Ctrl+Super+=` / `Ctrl+Super+-`
  step the multiplier.
- `window-gap-hidden-on-single` drops the gap around a lone window.
- `window-margin-{top,bottom,left,right}` reserves screen edges for panels and docks.
- `window-maximize-on-single` maximizes a lone tiled window. With any screen-edge
  margin set, the lone window tiles inside the margins instead, so it does not cover
  them.

## Custom CSS

Forge always loads its [bundled stylesheet](../../stylesheet.css), which lists every
selector, and layers your changes on top from
`~/.config/forge/overrides.css`. Preferences → Appearance writes there,
and you can add your own rules. A rule in `overrides.css` wins over any bundled rule
that is equally specific, so to restyle a state such as the active tab, write its
selector as the bundled file does. Upgrading Forge never touches the file, so your
changes stay and everything you didn't change follows the new release. Hand edits
load the next time Forge is enabled (or you log in); `Super+Shift+r` does not reload
CSS. Delete `overrides.css` to go back to the defaults.

Two things to know when you edit the file by hand:

- Forge sets `border-radius` on the border and preview selectors and `margin` on
  `.window-tabbed-tab` from its settings when it starts and whenever those settings
  change, overwriting a hand edit of them. Change those two in Preferences → Appearance,
  not in the file. Preferences also rewrites the file when it saves, so make hand edits
  while it is closed.
- Your rule also wins over a bundled rule for a state of the same element. A
  `background-color` or `color` on `.window-tabbed-tab` applies to the active tab too;
  set `.window-tabbed-tab-active` as well to keep it distinct.

Forge before v2026.12 loaded a full copy, `~/.config/forge/stylesheet/forge/stylesheet.css`.
On the first start of a newer Forge, every value in that copy that differs from the bundled
stylesheet moves to `overrides.css`, and the copy is renamed
`stylesheet.css.migrated`. Cheatsheet rules, and selectors or properties the bundled
stylesheet doesn't have, are not carried over; copy them from the `.migrated` file
into `overrides.css` if you want them. If the copy had a syntax error, Forge reads what
comes before it and lists the `.migrated` file in a notification.
