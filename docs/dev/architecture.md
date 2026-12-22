# Architecture

Forge organizes a workspace's windows as a **tree** (like i3/sway) and reconciles
that tree onto the screen. Three tiers:

1. **Tree data model** (`lib/extension/tree.js`) — the in-memory layout.
2. **Window manager** (`lib/extension/window.js`) — the event hub that reacts to
   GNOME signals, mutates the tree, and renders it.
3. **GNOME integration** — keybindings, quick-settings indicator, preferences,
   theming, and the Mutter-version shims.

See [rendering.md](rendering.md) for the render pipeline and [compat.md](compat.md)
for Mutter API drift.

## Entry point & lifecycle

`extension.js` is the `ForgeExtension` (a GNOME `Extension` subclass).

- **`enable()`**: loads both GSettings schemas and applies the GNOME overrides in
  `SETTINGS_OVERRIDES` (`lib/shared/gnome-overrides.js`). The originals go into the
  `gnome-overrides-snapshot` key first, so an exit that skips `disable()` can't lose
  them; the next `enable()` reuses the snapshot. Then it constructs `ConfigManager`
  → `ConfigSync` → theme → `WindowManager` → `Keybindings` → `Cheatsheet`, and calls
  `extWm.enable()`.
- **`disable()`**: restores the GNOME settings, clears the snapshot once all of them
  are back, then tears down the subsystems and nulls every reference. A key whose
  live value is no longer the override value was changed by the user while Forge
  was enabled; it keeps that value instead of the original (`_writeBackOriginal`,
  also used by the runtime restore).
- **Session modes** (`_onSessionModeChanged`): on the lock screen Forge keeps the
  tree in memory but drops keybindings and the indicator, and restores them in the
  `user` session. The tree is never serialized, so locking must not lose it.

## The tiling tree

Defined in `tree.js`. Node types (`NODE_TYPES`, `tree.js`):

```
ROOT ─ WORKSPACE ─ MONITOR ─┬─ WINDOW
                            └─ CON ─┬─ WINDOW
                                    └─ CON ─ …      (containers nest)
```

- **`Node`** (`tree.js`) — one monitor, workspace, container (`CON`), or window.
- **Workspace identity:** a `WORKSPACE` node's `nodeValue` is its
  `Meta.Workspace`, and the root's children follow Mutter's index order. A
  `MONITOR` node's `nodeValue` is its `St.Bin`, and it carries `monitorIndex`.
  Look them up with `tree.workspaceNode(workspace)` and
  `tree.monitorNode(workspace, monitorIndex)`. Mutter renumbers workspaces on a
  removal or reorder without any per-window signal, so nothing in the tree is
  keyed by a workspace index: indices appear only where GSettings stores them
  (`workspace-skip-tile`, moved by `WorkspaceManager` on a removal or reorder)
  and in display names.
- **`Tree`** (`tree.js`) `extends Node`; its constructor calls
  `super(NODE_TYPES.ROOT, …)` (`tree.js`), so **the `Tree` instance *is* the
  root node** — there is no `tree.root` property. Walk from `tree` itself.
- **Layouts** (`LAYOUT_TYPES`, `tree.js`): `HSPLIT`, `VSPLIT`, `STACKED`,
  `TABBED`, `PRESET` (+ `ROOT`). A container's layout decides how its children are
  arranged.
- **Leaving a container:** `Tree.detach(node)` is the one way a window or
  container leaves its parent (a close is `removeNode`, which detaches and then
  forgets the node's tabs). It settles what is left in one place: containers left
  empty go, the rest fill the node's share, a tabbed group left with one tab
  becomes a split, an emptied monitor takes its own shape's split, and a
  container left holding only a container is flattened, and so on up the tree. `Tree.attach(node,
  container, anchor, position)` puts a detached node back next to an anchor read
  after the detach (a move or a drop is detach then attach), since the detach may
  have flattened the container the anchor was in. A monitor or workspace never moves: `detach`
  refuses one with a logged error.
- **Shares:** a node's `percent` is its share of its split. In a split where
  windows tile, the tiles either all have no share (an even split) or have
  shares summing to 1, and a float, a minimized window or a container of those
  has none (`verifyIntegrity`'s `share-sum`). `Tree.settle(container)` keeps
  that rule from the container up to its monitor after anything changes which
  children tile or where they are: a tile with no share beside shared ones is
  new there and takes an equal share while the others keep their proportions
  (i3's `con_fix_percent`), and one that left gives its share to the rest.
  `detach`, `attach`, `rehome` and `resetShares` settle; the render's
  `processFloats` settles every window's container once their modes are
  decided, and a minimize or unminimize (the window's `notify::minimized`) settles
  at once. A stacked or tabbed
  group's children, and every window where windows do not tile
  (`Tree.tilesHere`: tiling off, `workspace-skip-tile`, `monitor-skip-tile`),
  keep their shares for when they are a split or tile again. A resize gives
  shares through `Tree.setShares(container, Map)`, and a window's mode is set
  with `Tree.setMode`; only `tree.js` writes a share or a mode
  ([hazards.md § 14](hazards.md#14-shares-settled-piecemeal)).
- **Window modes** (`WINDOW_MODES` in `tree.js`): `TILE`, `FLOAT`, `DEFAULT`.
  Float state is the node's `mode`, **not** tree membership — a floating window
  keeps its node. A tile being dragged keeps `TILE`; the tree holds it out of
  the layout as `tree.dragged` until the grab lets go ([rendering.md](rendering.md#grabs--grabjs)).

## Subsystems

| Module | Responsibility |
| --- | --- |
| `window.js` `WindowManager` | Event hub: binds GNOME signals, tracks windows, owns `renderTree`/`move`, focus. |
| `grab.js` `Grab` | The grab in progress (a pointer drag or resize, a keyboard resize) as one record, `WindowManager.grab`: its state, snapshots and drop preview, one method per event, one `release()` ([rendering.md](rendering.md#grabs--grabjs)). |
| `rules.js` | Whether a window floats: `floatDecision(facts, rules)` returns the float or tile, the step that settled it and the rules that matched, from the facts `WindowManager._windowFacts` reads of the window. No imports; `processFloats` applies it on every render. |
| `arrange.js` | The layout arithmetic: a split's sizes from shares and minimums, a child's slot, the gap inset, the margins, a stacked or tabbed group's content and title bar strip, how far a resize may move an edge, the drop zones of a tile, buffer-scale alignment. Numbers and rects in and out, no imports; the tree and the window manager gather what it reads and apply what it returns ([hazards.md § 15](hazards.md#15-layout-arithmetic-inside-the-tree-and-the-window-manager)). |
| `command.js` `CommandHandler` | Turns a user action into tree mutations. |
| `focus.js` `FocusManager` | Focus tracking and the active-window signal lifecycle. |
| `title-bars.js` `TitleBars` | The tab and strip actors of the stacked and tabbed containers (`Tree.titleBars`), reconciled from the tree; nodes hold none ([hazards.md § 16](hazards.md#16-title-bar-actors-kept-on-tree-nodes)). |
| `decoration.js` `DecorationManager` | Which title bars show and where they stack, and the focus and split borders. |
| `keybindings.js` `Keybindings` | Registers shell keybindings → `CommandHandler`; drag modifier mask. |
| `workspace.js` `WorkspaceManager` | Workspace nodes, each holding its `Meta.Workspace` (`Tree.workspaceNode`), and the per-workspace signal lifecycle. |
| `monitor.js` `MonitorManager` | Monitor-per-workspace nodes, each carrying its monitor index (`Tree.monitorNode`); split orientation per monitor geometry. |
| `cheatsheet.js` `Cheatsheet` | In-shell keybinding overlay (`Super+Shift+/`). |
| `indicator.js` | Quick-settings panel toggle. |
| `lib/shared/settings.js` `ConfigManager` | GSettings + JSON config (`rules.json`, layered over the bundled `config/windows.json`). |
| `lib/shared/config-sync.js` `ConfigSync` | Mirrors GSettings ⇄ `settings.json`/`keybindings.json`. |
| `lib/shared/theme.js` + `lib/css/` | Stylesheet parsing/customization (see rendering.md). |

## Command dispatch flow

```
key chord ─▶ Main.wm.addKeybinding (keybindings.js) ─▶ callback
          ─▶ CommandHandler.execute(action) (command.js, switch on action.name)
          ─▶ WindowManager / Tree mutation ─▶ wm.renderTree(...)
```

`Keybindings.enable()` (`keybindings.js`) registers every entry of `this._bindings`;
each callback dispatches an `action` object into the `execute` switch. Drag-to-tile
is gated by the modifier mask in `allowDragDropTile()` (`keybindings.js`).

## GObject lifecycle discipline

Core classes are GObjects registered with `static { GObject.registerClass(this); }`.
Every subsystem **tracks its signal handlers and disconnects them on teardown**:
GNOME Shell reloads extensions in-process, so a leaked handler outlives `disable()`
and crashes later.

- `WindowManager._bindSignals()` / `_removeSignals()` own the display,
  workspace-manager, settings and overview handlers, tracked with
  `connectObject(..., this)`, and the per-window handlers, whose ids live on the
  window (`windowSignals`) and its actor (`actorSignals`). The per-window
  disconnect tolerates already-finalized windows (Bug #328).
- Managers own their signals, e.g. `WorkspaceManager._workspaceSignals`, unbound in
  `removeWorkspace`/`destroy`.
- Timeouts and idles go through a `Timers` instance (`lib/shared/timers.js`), which
  removes them on teardown and releases a key whose callback throws, so one throw
  can't wedge it ([hazards.md](hazards.md#6-glib-source-id-leaks)).

[hazards.md § 3](hazards.md#3-signal-connectdisconnect-discipline) says which
idiom each kind of source uses and why; hazards.md also lists the guardrails that
enforce this.

## Configuration sources

Two layers, reconciled by `ConfigManager` + `ConfigSync`. The user's files all sit
directly in `~/.config/forge/`, so a dotfiles repo can track or link one directory;
writes go through a symlink rather than replacing it.

- **GSettings** (`org.gnome.shell.extensions.forge` and `.keybindings`): the runtime
  source of truth.
- **`rules.json`**: the user's window rules and the defaults they turned off,
  layered over the bundled `config/windows.json` by `ConfigManager`
  (`lib/shared/settings.js`): `windowProps` is the merged list, and its setter stores
  the difference. Its migration turns the user's pre-v2026.12
  `~/.config/forge/config/windows.json` into it, using `config/windows-legacy.json` to tell deleted defaults from ones
  added since.
- **`settings.json` / `keybindings.json`**: a portable mirror of GSettings, owned by
  `ConfigSync` (`config-sync.js`; its `SETTINGS_KEYS` and `KEYBINDING_KEYS` say what
  syncs). User-facing behavior: [config.md](../user/config.md).
- **`overrides.css`**: the user's changes to the bundled `stylesheet.css`, owned by the
  theme manager ([rendering.md](rendering.md#css--theme-engine)).

A change to a main-schema key reaches the window manager through `SETTING_EFFECTS`
(`window.js`), which lists every key with what its change does: a render, some other
handler, or nothing and why. A new key goes in that table; a unit test fails until it
does, so a setting the layout reads can't keep its old value on screen until something
unrelated renders (forge-0v0i).

### Defaults and user changes

Every source keeps Forge's defaults and the user's changes apart, the way dconf keeps
schema defaults apart from user values, so a release that changes a default reaches
every user who didn't change it:

1. **Defaults ship with the extension and are never copied into the profile.** The
   bundled file (or the schema) is read in place on every start.
2. **The user's file holds only their changes**, and is absent until there is one.
   What applies is the defaults with the user's changes on top.
3. **Writes store differences.** Setting something back to its default removes the
   user's entry, and Reset removes entries rather than writing defaults back.
   Turning a default off is a change too, so it is stored (as a disabled default).
4. **A layout change is a migration step**, appended to `STEPS` in
   `lib/shared/migrate.js`. `migrateConfig()` runs at the start of `enable()` and
   when Preferences opens, before anything reads a config file, so the rest of the
   code knows only the current paths. The `config-version` key records the steps
   done on this machine. A step that is safe to repeat is marked `everyStart` and
   runs on every start, so old-layout files that arrive later (a dotfiles checkout,
   a downgrade) still migrate; others run once. A step that fails returns false
   and runs again on the next start. Keep what differs from the current defaults,
   and rename the old file aside in its own directory (`<name>.migrated`, never
   overwriting an earlier one) so deleting the new file means "back to defaults".
   Never overwrite: a file already at the new path wins, and the old one is renamed
   aside unread. Old files the user should look at are reported, as a notification
   in the shell and a toast in Preferences.
   A default missing from the old copy may be one the user removed or one added after
   the copy was made: tell them apart by the release the copy came from, the one
   whose shipped defaults it matches best (`config/windows-legacy.json` keeps each
   release's), so a removal stays removed and a newer default applies. An older Forge
   still running after an in-place update re-creates the old file from its defaults
   for the rest of that session.
5. **Never overwrite what couldn't be read.** An unreadable or malformed user file
   falls back to the defaults and is refused for writing (or backed up first).
6. **Keep a removed key or path readable for one release**, for an older Forge still
   running in the session after an in-place update.
7. **Test it on a real shell**: that a user's change applies over the defaults, and
   that a migrated profile keeps its changes and gets the new defaults.
