# Layouts

Forge keeps each workspace's windows in a tree of containers, as i3 and sway do.
Each container lays out its children in one layout. Shortcuts below are defaults;
see [keybindings](keybindings.md).

## Splits

A container is a horizontal split (left to right) or a vertical split (top to
bottom). New windows join the focused container.

- `Super+g` flips the focused container's direction.
- `Super+v` / `Super+z` split the focused window vertically / horizontally. Splits
  nest, which is how complex layouts are built.
- **Quarter tiling** (`auto-split-enabled`, off) picks the direction from the
  focused window's shape instead. A direction chosen with `Super+v` / `Super+z`
  still wins.
- **Auto re-orient on close** (`auto-reorient-on-close`, off) flips a nested split to match
  its shape when a child closes, moves out or is dragged out. It overrides directions
  you set by hand.

## Stacked and tabbed

The container shows one child at a time, with a title bar per child: stacked
(`Super+Shift+s`) lists them vertically, tabbed (`Super+Shift+t`) as a tab strip.
A window that joins the container without taking focus stays behind the child it
shows.

- Each mode can be turned off in Preferences → Tiling; its shortcut then does
  nothing.
- When a stacked container's title bars would not fit in it (many windows, or a
  tall title bar height), they shrink so the column and the window both stay
  inside the container.
- **Auto exit tabbed tiling** (on) returns a tabbed container to a split when one
  tab is left, whether the others closed, moved out or were dragged out. A floating
  window is not a tab. A stacked container stays stacked.
- **Default layout for new windows** (`default-window-layout`) sets the layout of a
  container a split creates.
- Tab bar position and height are in Preferences → Appearance. `Ctrl+Alt+y` hides
  the bars; switch children with focus navigation.

## Monocle

Gathers the tiled windows on the workspace's first monitor into one tabbed
container; toggling again leaves them in one flat split. Unbound by default
(`workspace-monocle-toggle`).

## Maximize

Maximizing the focused tiled window works even when it shares the monitor with other tiles. Use the title-bar
button, a double-click on the title bar, `Alt+F10` or the window menu, or let the app maximize itself. The
window keeps its place in the tree.

It stays maximized while it, one of its dialogs, a floating window or a window on another monitor has focus. It
goes back to its tile when you unmaximize it or focus another tile on the same monitor. A new window that tiles
there has the same effect, either by taking focus or through `auto-unmaximize-for-tiling`.

A lone tiled window keeps its maximize (see [`window-maximize-on-single`](theming.md#gaps)). A window that opens
already maximized is tiled as usual. If you kept GNOME's edge tiling, half-tiling a window against a screen edge is undone when
other tiles share the monitor.

Unlike fullscreen (`F11` in most apps), a maximize leaves the top bar showing.

## Snapping

`Ctrl+Alt` chords float the focused window and place it on a third, two thirds or
the center of the screen. `Super+c` tiles it again.

## Resizing

Drag a window's edge, or use the resize shortcuts (Preferences → Keyboard). The neighbour across the edge gives or
takes the space. No window gets smaller than 100 by 60 px, or than its app allows.

## Golden ratio

Resizes the focused window against its neighbour at about 1.618:1, keeping the tree
as is. `Super+=` evens them out again. Unbound by default (`window-golden-ratio`).

## Floating

`Super+c` floats the focused window, and pressed again tiles it. `Super+Shift+c` does the same for all of its app's
windows. Some windows float automatically. [Window rules](rules.md) control which, and what the shortcuts write.

**Its place.** A floating window keeps its place in the tree and returns there when tiled again. While it floats,
the other windows fill its space and keep their proportions. When it tiles again it takes an equal share. The same
goes for a tile you minimize and restore, and for one you move or drop into another container. A workspace or monitor
set not to tile keeps every window's size for when it tiles again.

**Always on top.** A float can end up behind a tile you focus later. **Always on Top mode for floating windows**
in Preferences keeps floats above:

- A pinned float, other than a dialog, drops below a fullscreen window that covers it. A fullscreen float isn't pinned. Both get the
  pin when fullscreen ends.
- With tiling off, only a window that floats for its own reason is pinned: a rule, a dialog, a fixed size, or a
  workspace or monitor set not to tile.
- Turning the setting off, or disabling Forge, removes the pins Forge set. It keeps the ones you set with the
  window menu's **Always on Top**.

A window you set to **Always on Top** yourself floats, unless a title or per-window `tile` rule tiles it.

## Turning tiling off

`Super+w`, or the **Tiling** switch in the top-bar menu (`tiling-mode-enabled`), floats every window where it is.
Turning it back on tiles them again, except those that float for their own reason, such as a rule or a dialog. `Super+Shift+w` does this for the
[current workspace](monitors.md#excluding-monitors-and-workspaces) only.

## Drag to tile

Drag a window over another and a preview shows where it will land (left, right, top,
bottom or center); drop to tile it there. A center drop makes a tabbed or stacked
container (**Drag-and-drop behavior**, `dnd-center-layout`). On a tabbed or stacked
container, a drop in the center joins it and one on a side lands on that side of the
whole container. Escape cancels the drag:
the window goes back to its place and nothing moves.

**Drag-and-drop modifier key** (Preferences → Keyboard, `mod-mask-mouse-tile`)
makes tiling happen only while that key is held. The default, `None`, tiles every
drag. `preview-hint-enabled` turns the preview off.
