# Multi-monitor

Each monitor has its own tree per workspace, split to suit its shape: landscape
monitors split horizontally, portrait ones vertically. A monitor whose last
window closes goes back to that split. Rotating a monitor keeps the split of the
windows already on it; `Super+g` flips it.

Forge tiles on a monitor as soon as you plug it in. When you unplug one, its windows
join those of the monitor GNOME puts them on, and their old layout is not kept: plugged
in again, the monitor starts empty or with the windows GNOME moves back. A monitor that
stays keeps its layout, such as the external one when you close the lid of a laptop. On
GNOME 45 to 48 it can lose its split direction, tile order and sizes, as GNOME may number
the monitors differently after the change.

## Where new windows open

**New window placement** (`new-window-placement`, Preferences → Tiling):

- `pointer` (default): the monitor with the pointer or the active window.
- `window-actual`: the monitor the window opened on, which respects geometry an app
  restores.

If windows open on the wrong monitor, try the other one.

## Excluding monitors and workspaces

**Non-tiling monitors** (`monitor-skip-tile`) and **Non-tiling workspaces**
(`workspace-skip-tile`), in Preferences → Tiling, take comma-separated indices, e.g.
`0,1`. Windows there never tile, which suits a monitor kept for chat or media.
`Super+Shift+w` adds or removes the current workspace. When a workspace is removed
(with dynamic workspaces, GNOME removes one when it empties), the indices above it
shift down so each mark stays on its workspace, and the removed workspace's mark is
dropped. A workspace GNOME inserts between two others (for example by dropping a
window between them in the overview) does not shift the marks: an index then names
whichever workspace is at that position. When another extension reorders the
workspaces, each workspace keeps its layout and its mark, which moves to its new
index.

## Workspaces on the primary monitor only

With GNOME's default `workspaces-only-on-primary`, the other monitors' windows show on
every workspace. Forge carries those monitors' layouts to the active workspace, so
focus and moves across monitors work everywhere.

## Limitations

- Swap (`Ctrl+Super+h/j/k/l`) works within one monitor and does nothing at its edge. Move
  (`Super+Shift+h/j/k/l`) takes a window across.
- After a display change, if a layout looks wrong, disable and re-enable Forge to
  rebuild the tree.
