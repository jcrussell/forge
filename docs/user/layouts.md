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
- **Auto re-orient on close** (`auto-reorient-on-close`, off) flips a split to match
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

Maximizing the focused tiled window works even when it shares the monitor with
other tiled windows: the title-bar button, a double-click on the title bar,
`Alt+F10`, the window menu, or the app maximizing itself while it has focus. The
window keeps its place in the tree and stays maximized while it, one of its dialogs,
a floating window or a window on another monitor has focus. Focusing another tiled
window on the same monitor puts it back in its tile (a new window that tiles there
usually takes focus, and `auto-unmaximize-for-tiling` unmaximizes it too), as does
unmaximizing it. A window that opens already maximized is tiled as usual. A lone tiled window keeps its
maximize (see `window-maximize-on-single`), and dragging a tiled window against a
screen edge to half-tile it is undone.

Unlike fullscreen (`F11` in most apps), a maximize leaves the top bar showing and
lasts only until focus moves to another tile.

## Snapping

`Ctrl+Alt` chords float the focused window and place it on a third, two thirds or
the center of the screen. `Super+c` tiles it again.

## Golden ratio

Resizes the focused window against its neighbour at about 1.618:1, keeping the tree
as is. `Super+=` evens them out again. Unbound by default (`window-golden-ratio`).

## Floating

`Super+c` floats the focused window. `Super+Shift+c` always floats its app: it
writes a [window rule](rules.md) that floats every open window of the app, above the
tiles, and each one it opens later (or just that window, when another rule outranks
an app-wide one). Press either again to tile. A floating
window keeps its place in the tree and returns there when tiled again. While it
floats, the other windows of its container fill its space and keep the sizes you
gave them; when it tiles again it takes an equal share and they keep their
proportions. So does a window a [window rule](rules.md) or Always on Top floats,
and a tile you minimize and restore. A workspace or monitor set not to tile keeps
every window's size for when it tiles again. Like any window it can end up behind a
tile you focus later; **Always on Top mode for floating windows** in Preferences
keeps floats above; turning it off takes off the pins it set and keeps the ones you
set with the window menu's **Always on Top**, and so does disabling Forge. With
tiling off, a window that floats for its own reason (a window rule, a dialog, a
fixed size) is pinned too; one that floats only because tiling is off is not. A
pinned float drops below a fullscreen window on its monitor, and a fullscreen float
is not pinned; both get the pin when fullscreen ends. Some
windows float automatically; [window rules](rules.md) control which.

## Drag to tile

Drag a window over another and a preview shows where it will land (left, right, top,
bottom or center); drop to tile it there. A center drop makes a tabbed or stacked
container (**Drag-and-drop behavior**, `dnd-center-layout`). Escape cancels the drag:
the window goes back to its place and nothing moves.

**Drag-and-drop modifier key** (Preferences → Keyboard, `mod-mask-mouse-tile`)
makes tiling happen only while that key is held. The default, `None`, tiles every
drag. `preview-hint-enabled` turns the preview off.
