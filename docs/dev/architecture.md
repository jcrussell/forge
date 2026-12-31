# Architecture

Forge organizes a workspace's windows as a **tree**, as i3 and sway do, and reconciles that
tree onto the screen. Three tiers:

1. **Tree** (`lib/extension/tree.js`): the layout in memory.
2. **Window manager** (`lib/extension/window.js`): reacts to GNOME signals, changes the tree
   and renders it.
3. **GNOME integration**: keybindings, the quick-settings indicator, preferences, theming and
   the shims for Mutter's versions.

[rendering.md](rendering.md) follows a change from the tree to the screen.

## Lifecycle

`extension.js` holds `ForgeExtension`.

**`enable()`** applies the GNOME overrides in `SETTINGS_OVERRIDES`
(`lib/shared/gnome-overrides.js`), [migrates the user's files](config.md#changing-a-files-layout),
then builds the subsystems and calls `extWm.enable()`. The original GNOME values go into the
`gnome-overrides-snapshot` key first, so an exit that skips `disable()` can't lose them, and
the next `enable()` reuses that snapshot. If `enable()` throws, it calls `disable()` itself:
GNOME Shell doesn't, and the overrides would stay in the user's settings.

**`disable()`** restores the GNOME settings, clears the snapshot once all of them are back,
then tears down the subsystems and drops every reference. A key that no longer has the
override's value was changed by the user while Forge was on, so it keeps the user's value
(`_writeBackOriginal`).

**On the lock screen** (`_onSessionModeChanged`) Forge drops the keybindings and the indicator
but keeps the tree in memory. The tree is never written to disk, so tearing it down there
would lose the layout.

Every subsystem tracks its signal handlers, timers and actors, and releases them on teardown.
[hazards.md § 3](hazards.md#3-signal-connectdisconnect-discipline) and
[§ 6](hazards.md#6-glib-source-id-leaks) say how.

## The tiling tree

```
ROOT ─ WORKSPACE ─ MONITOR ─┬─ WINDOW
                            └─ CON ─┬─ WINDOW
                                    └─ CON ─ …      (containers nest)
```

Every element is a `Node`. `Tree` extends `Node`, so **the `Tree` instance is the root**: there
is no `tree.root`.

A container (`CON`) or monitor has a layout (`LAYOUT_TYPES`) that arranges its children:
horizontal or vertical split, stacked, or tabbed.

A window has a mode (`WINDOW_MODES`). A floating window keeps its node: float is the node's
`mode`, **not** tree membership. A tile being dragged keeps `TILE` and is held out of the
layout as `tree.dragged` until the grab ends ([rendering.md](rendering.md#grabs--grabjs)).

### Workspaces and monitors

A `WORKSPACE` node's `nodeValue` is its `Meta.Workspace`, and the root's children follow
Mutter's index order. A `MONITOR` node's `nodeValue` is its `St.Bin`, and it carries
`monitorIndex`. Look them up with `tree.workspaceNode(workspace)` and
`tree.monitorNode(workspace, monitorIndex)`.

Mutter can give every monitor another index when one comes or goes. From GNOME 49 it first says
so (`monitors-changing`), then moves the windows one by one, then says it is done
(`monitors-changed`). Forge renumbers its nodes by connector at the first, ignores the moves, and
sends each window to its node at the last, so a monitor that stays keeps its layout. Before 49 a
node keeps its index, and the windows go one by one to the node of the index they are on.

Nothing in the tree is keyed by a workspace index, because Mutter renumbers workspaces without
telling their windows ([hazards.md § 11](hazards.md#11-workspace-index-used-as-identity)).
Indices appear only in display names and where GSettings stores them (`workspace-skip-tile`,
which `WorkspaceManager` updates on a removal or reorder). A removed workspace's node is found
by comparing identities with the live list, and only `disconnect()` is called on the workspace.

### Moving a node

`Tree.detach(node)` is how a window or container leaves its parent, and it settles what stays
behind, up the tree:

- containers left empty are removed;
- the remaining children fill the node's share;
- a tabbed group left with one tab becomes a split (`auto-exit-tabbed`), unless the node goes
  back into it (`detach`'s `into`);
- a nested split takes the direction that suits its shape (`auto-reorient-on-close`, off by
  default);
- a container left holding only a container is flattened, except a stacked or tabbed group
  over a split.

`Tree.attach(node, container, anchor, position)` puts a detached node back. A move or a drop is
detach, then attach, with the anchor read **after** the detach, which may have flattened the
container the anchor was in. A close is `removeNode`: a detach that also gives an emptied monitor
the split that suits its shape, and picks where the next window attaches. A monitor or workspace
never moves, and `detach` refuses one with a logged error.

`Tree.rehome` is for windows that Mutter reports on another workspace or monitor than their node's,
as after a send to another workspace. It moves whole subtrees at once and settles the place they left
by the same rule. Two operations inside `tree.js` need no
detach: a swap trades two windows' places and shares, and a split wraps a node where it is.

A detached node must land. A drop therefore checks that its target is a tile before it takes
the dragged window out, since the target can start to float during the drag.

Container chains are flattened where they are made, never by the render: by `detach`, by
`Tree.rehome`, and by `Tree.flattenChains` after a layout change that can make one (a stacked
or tabbed toggle, a center drop, a group mode turned off or on).

### Shares

A node's `percent` is its share of its split. In a split where windows tile, either no tile has
a share (an even split) or the tiles' shares sum to 1. A float, a minimized window or a
container of those has none.

`Tree.settle(container)` keeps that rule, from the container up to its monitor, after anything
changes which children tile or where they are:

- A tile with no share beside tiles that have one is new. It takes an equal share, and the
  others keep their proportions (i3's `con_fix_percent`).
- When a tile leaves, the rest take its share.

`detach`, `attach`, `rehome`, `resetShares` and `setShares` settle what they touch. When
`rehome` brings windows that kept their shares where nothing tiles, the next render settles them.
`processFloats` settles every window's container on each render once the modes are decided, and
minimizing or restoring a window settles at once.

Shares are kept, not settled, where they don't apply now but will again: for the children of a
stacked or tabbed group, and wherever windows don't tile (`Tree.tilesHere`: tiling off,
`workspace-skip-tile`, `monitor-skip-tile`).

A resize gives shares through `Tree.setShares(container, Map)`, and a window's mode is set with
`Tree.setMode`. Only `tree.js` writes either
([hazards.md § 14](hazards.md#14-shares-settled-piecemeal)).

## Who owns what

Several modules are the single owner of some state, and lint rules keep other code from
writing it.

| Owner | What it owns |
| --- | --- |
| `Tree` (`tree.js`) | The links between nodes, shares and modes. |
| `WindowManager` (`window.js`) | GNOME's signals, `renderTree()` and `move()`. |
| `WindowManager.grab` (`grab.js`) | The grab in progress. |
| `floatDecision` (`rules.js`) | Whether a window floats. |
| `arrange.js` | The layout arithmetic. No imports: numbers and rects in and out. |
| `TitleBars` (`title-bars.js`) | The strips and tabs of stacked and tabbed containers. |
| `DecorationManager` (`decoration.js`) | The borders, and which title bars show and where they stack. |
| `Utils.windowState` (`utils.js`) | What Forge keeps about a window ([exceptions](hazards.md#7-loose-per-window-state)). |
| `Utils.setPin` (`utils.js`, `pin.js`) | Forge's always-on-top pin. |
| `FocusManager` (`focus.js`) | Which window a group shows on focus, focus on hover, and moving the pointer with the focus. |
| `WorkspaceManager`, `MonitorManager` | Creating and removing workspace and monitor nodes. |
| `ConfigManager`, `ConfigSync` (`lib/shared/`) | The [config files](config.md). |
| `compat.js` | Every call that differs between [Mutter versions](compat.md). |

## Command dispatch flow

```
key chord ─▶ Main.wm.addKeybinding (keybindings.js) ─▶ callback
          ─▶ CommandHandler.execute(action) (command.js)
          ─▶ change to the tree or the windows ─▶ wm.renderTree(...)
```

`Keybindings.enable()` registers every binding, and most callbacks pass an `action` object to
`execute`, which looks the handler up by `action.name`. The modifier key for drag-to-tile is
checked in `allowDragDropTile()` (`keybindings.js`).
