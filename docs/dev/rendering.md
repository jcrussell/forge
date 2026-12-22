# Rendering & placement pipeline

How a tree mutation becomes on-screen geometry. Entry point: `renderTree()` in
`window.js`. See [architecture.md](architecture.md) for the surrounding subsystems.

## `renderTree(from, force)` — `window.js`

Renders are **debounced** through one idle, `timers.idle("render")`, so the bursts
of GNOME signals that follow one user action collapse into one layout pass.

- If render is frozen (`renderFrozen`: a **tile drag** holds it, the grab's
  `MOVE_TILE` state, so every way out of the drag lifts it) or
  `tiling-mode-enabled` is off, it only refreshes decorations/borders and returns.
  A **force** render (`renderTree(from, true)`) renders through a drag's freeze
  once: the next idle, possibly one already pending, renders, and the freeze
  holds again after it.
  A **resize** grab doesn't freeze: once `_handleResizing` has turned the
  grabbed window's size into percents, a normal render lays its neighbours out
  live, and `move()` skips the grabbed window itself.
- Otherwise it schedules the idle body **once** (the `"render"` key of
  `WindowManager.timers`).
- A render asked for while the pass runs makes the idle run one more pass
  (`_renderAgain`). Mutter emits `position-changed`, `size-changed` and
  `window-entered-monitor` from inside the pass's own moves, and their handlers
  can change the tree after the layout read it. The second pass moves nothing
  the first did not, so it settles there; the idle stops after
  `RENDER_PASSES_MAX` passes and logs if it is still asked for.

The idle body first re-checks the same condition (`_renderSuppressed()`), so a
freeze or tiling-off that lands after scheduling skips the render. Otherwise it
(`window.js`) runs this exact order — **the order is
load-bearing**:

```
tree.pruneDeadWindows()              // drop finalized windows; one would throw out of every later step
processFloats()                      // classify every window TILE vs FLOAT
_reconcileFullscreenFloatDemotion()  // after processFloats, which re-pins floats
tree.render(from)                    // compute rects + move tiled windows
_placeDialogs()                      // a dialog over its parent, parent first, where the layout put the tiles (_tileRect)
handleMaximizeOnSingle()             // maximize a lone tiled window per monitor
updateDecorationLayout()             // tab/stack decorations
updateBorderLayout()                 // focus/split borders
```

`Timers` releases the key when the body returns or throws: if a throw left it
scheduled, every future `renderTree()` would no-op and new windows would stay
floating.

## Grabs — `grab.js`

Mutter runs one pointer grab at a time and `resize()` one keyboard resize, so
everything Forge keeps about a grab is one record, `WindowManager.grab` (`Grab`):
its state, the grabbed window (focused or not) and node, the op, the begin frame and pointer, the
resize snapshots (`initRect`, the grabbed window's frame; `pairInitRects`, the
slots a resize starts from, both taken again when the layout changes under it),
`laidOut`, the drop `preview` and its `target`.
Nodes carry none of it.

| State | Entered by | While in it |
|---|---|---|
| `IDLE` | `release()` | — |
| `MOVE_TILE` | a move grab of a tile | the tile is out of the layout (`tree.dragged`), the render is frozen (`Grab.freezesRender`), motion previews the drop |
| `MOVE_FLOAT` | a move of a float or an untracked window, an op that is neither | motion does nothing |
| `RESIZE` | a pointer resize | motion lays the neighbours out live |
| `KEY_RESIZE` | `resize()` | each press resizes from the layout as it is; the `manual-resize-end` timer ends it 120 ms after the last |

Each event is a `Grab` method that does its own work: `begin`, `motion`, `end`,
`keyResize`, `keyTimeout`, `maximized`, `gone` (the grabbed window closed or
was released), `tilingOff`, `reload` and `disable`. A begin while another grab
is held lets go of it first. Tiling turned off and a tree reload (whose new tree has no dragged
node, forge-pqmm) take a tile drag out of the layout: it goes on as a plain move
(`MOVE_FLOAT`) until Mutter's end, which drops nothing; a reload gives any other
grab its window's new node. `tests/unit/grab/grab.test.js` has the state each
event leads to from each state, as a table.
`release()` is the one way out: it destroys the preview, cancels the timer,
puts a dragged tile back in the layout and resets every field. `move()` skips
the window the grab holds, except a keyboard resize the render lays out with its
neighbours (`laidOut`). The window manager reads the record's fields; only
`grab.js` writes them.

## `processFloats()` — `window.js`

Runs **every render**, re-deciding tile-vs-float for each window except one
mid-drag and one Mutter has unmanaged (its close animation, whose null workspace
would read as one that tiles; [hazards.md 2a](hazards.md#2a-unmanaged-but-not-finalized-window)):

```
nodeWindow.float = isFloatingExempt(w) || !workspaceTiled(w) || !monitorTiled(w)
```

There is **no persisted-float guard**. Consequence: any `Meta.Window` property
change that should affect tiling (e.g. `notify::wm-class`, `notify::above`) must be
wired to a per-window signal (`_bindWindowSignals`, from `trackWindow`) that calls `renderTree()`, or the
float decision is never re-evaluated.

## `tree.render → processNode → apply` — `tree.js`

- **`Tree.render(from)`** (`tree.js`) walks the tree.
- **`processNode`** (`tree.js`) runs two passes. `_layOut` walks the tree and sets
  each node's `rect`, and each window's `renderRect`, from its share of the
  parent, applying gaps/margins; it touches no actor. `_applyStrip` then draws the
  title bars of each container the walk placed: it creates the containers' tabs
  and the strip, sizes it and attaches the tabs. A throw on one strip's size,
  position or tab is caught and that strip rebuilt; any other throw in a
  group's title bars is logged and skips the rest of that group's. Neither
  stops the windows being placed.
  Sibling sizes come from their shares
  (`computeSizes`), which `Tree.settle` keeps to the share rule
  ([architecture.md](architecture.md#the-tiling-tree)). The tree gathers what
  the layout reads (shares, minimum sizes, gaps, margins, bar height) and the
  arithmetic is `arrange.js`: `sizes`, `splitSlot`, `inset`, `applyMargins`,
  `groupLayout` and `tabStrip`.
- **`apply`** (`tree.js`) moves **every `mode === TILE` window** to its computed
  `renderRect` via `extWm.move()`.
- **`_raiseShownMembers`** (`tree.js`), after the layout: where Mutter stacks
  another member of a stacked/tabbed group above the one it shows (a new window
  maps on top, a rule reload re-tiles a raised float), it raises the shown
  member (`_raiseShownMember`) and then, in their order, the windows that were
  above it except the group's hidden members, their root ancestors (raising one
  raises its dialogs) and the windows whose root ancestor is not raised, so only
  the shown member moves relative to the others. A hidden member Mutter keeps
  above the shown one, its dialog or an Always on Top window, stays there: no
  raise can change that. A hidden member that is fullscreen and above the shown
  one stays there too, as in i3. It never lowers a window, and waits while a
  tile drag freezes the render. A focus restacks the focused window's groups
  (`updateGroupFocus`), over a fullscreen member as well.

### The four rects of a window

| Rect | What it is | Written by |
|---|---|---|
| `node.rect` | its slot: its share of the parent, gap included. A monitor's is its work area less the margins and the gap; a stacked or tabbed group's children share the one beside the title bars | `_layOut`, and the few operations that place a window before the next layout |
| `node.renderRect` | the slot less the gap: where the layout wants the frame. Windows only; what `apply` hands to `move()` | `_layOut` |
| `requestedRect` (window record) | what `move()` last sent Mutter: the rect it was given, after `Arrange.placement` | `move()` |
| `get_frame_rect()` | where the window is: what Mutter, or on Wayland the app, last committed. Never below the window's minimum size | Mutter |

They differ while a request is on its way (Wayland), when a window's minimum is
larger than its slot, and when a float or a keyboard resize is moved by itself.
A resize or a drop that compares with the layout reads `rect`; one that asks where
a window is or is going uses `_targetRect` or `_tileRect`.

### `move()` — the universal placement chokepoint (`window.js`)

Every tiled window is positioned here. It early-returns on a missing or grabbed
window (`apply()` leaves out a **fullscreen** one) and otherwise always calls `Compat.unmaximize()` before
`move_resize_frame`. The exception to "grabbed" is a keyboard resize of a tiled
window with a resize pair (`grab.laidOut`, see [Grabs](#grabs)):
`resize()` sets the percents from the size it asks for and the render places
that window with its neighbours, so a held key stops at a neighbour's minimum
size. A float or a lone window is moved directly and the render leaves it alone.

`move()` asks Mutter for a program move (`move_resize_frame(false, …)`). When
Mutter clamps a user action's size to the window's size hints, it resizes from
the old rect and drops the move, so a window with a minimum larger than its slot
stayed where it was (forge-kf27). Only a keyboard resize passes `userAction:
true`. Mutter records a window's monitor, where it returns it after a monitor
change, only for a user action or `move_to_monitor()`, so `move()` calls
`move_to_monitor()` first when the target lands on another monitor.

What `move()` asks for is `Arrange.placement`: the rect aligned to the buffer
scale on Wayland and moved, never shrunk, into the work area of the monitor it
lands on, counting the window's minimum size.

`move()` records the rect it asked for in the window's record (`Utils.windowState(metaWindow).requestedRect`). On Wayland the
frame only changes when the app commits, and GNOME 45-48 drop a request that
matches the current frame, so an app can commit an older request afterwards.
`updateMetaPositionSize()` renders again when a tiled window's frame differs from
its requested rect (`_isOffItsTile`), whatever has focus.

### Fullscreen / maximize gotchas

A fullscreen window keeps `mode === TILE` (fullscreen doesn't change node mode), so:

- `apply()` must **filter `is_fullscreen`** out of its tiled children, or it
  re-slices the fullscreen window to a split rect.
- `apply()` also **skips a maximize Forge keeps** (`_keepsMaximizedTile`): the
  sole tiled window on its monitor (except one `window-maximize-on-single`
  maximized, once that setting is off or a screen-edge margin is set:
  `_maximizesOnSingle`), or a placed window's full maximize while
  no other tiled window on its monitor has focus. `move()` would unmaximize it, so
  the focus render that re-slices it is what ends the maximize. The same
  predicate decides whether `updateMetaPositionSize()` rejects a maximize.
- `handleMaximizeOnSingle()` (`window.js`) maximizes the sole tiled window per
  monitor while `_maximizesOnSingle()` holds (the setting is on and no
  `window-margin-*` is set) — but must **skip a lone fullscreen window** (it reads
  as not-maximized).
- `updateDecorationLayout()` (`window.js`) hides decorations on monitors with a
  maximized/fullscreen window, and its filter must also exclude **minimized**
  windows.

Headless E2E can't discriminate these geometry bugs (Mutter clamps fullscreen/
maximize itself) — prove them with unit tests at the `move()`/`apply()` level.

## Tree reload vs. render

`tree.reload()` (`tree.js`) is the **only full tree wipe**: it clears children and
recreates `WORKSPACE`/`MONITOR` nodes. `reloadTree` (`window.js`) then re-tracks
the windows **flat** (default `HSPLIT`/`VSPLIT`) and puts the `STACKED`/`TABBED`
groups back: `snapshotLayoutGroups` before the wipe, `restoreLayoutGroups` after
(forge-bqa, forge-4y80). A group, with any split nested inside it, comes back
where at least two of its windows land under one parent again, with equal
shares. **Splits nested outside a stacked/tabbed group, every share, and a group
whose windows scattered are lost across a reload.** It runs from `enable()`,
where the tree is new and empty so there is nothing to keep, and from the
no-monitor-node fallback inside `trackWindow`.

Everything else **preserves** the tree by routing to `renderTree` (which never
clears containers): workareas-changed, workspace add/remove/reorder,
active-workspace, and monitors-changed all re-track or re-render without wiping.
Each `WORKSPACE` node holds its `Meta.Workspace`, so a reorder only sorts the
root's children back into index order (`WorkspaceManager.sortWorkspaceNodes`).
So a plain resume or monitor change does **not** lose layout — only a window-created
event that can't find its monitor/workspace node reloads. Confirm the trigger from logs before
"fixing" lost-layout reports.

## Floating subsystem

Float is the node's `mode` (`FLOAT`), set by `processFloats` each render — a float
keeps its tree node, it is not detached.

- **`isFloatingExempt`** precedence: a per-window/class **tile** override wins first,
  then float-by-type, then float overrides. Toggled via `toggleFloatingMode`
  (`window.js`); `Super+c` = per-window, `Super+Shift+c` = class-wide. A
  per-window remove must never delete a class-wide override.
- **Stacking:** a focused float is raised by the focus handler (`raise-float`).
  `processFloats` raises a tiled window that a rule starts to float (the class
  toggle's other windows, a title rule after a retitle), since the tiles that take
  its space would cover its old frame.
- **Pin state** (`pin.js`): who holds a window's always-on-top pin, Forge
  (`FORGE`, lowered as `DEMOTED` under a fullscreen window) or nobody (`NONE`,
  where an above window is the user's pin), is one value in the window's record.
  Every change is an event through `Utils.setPin`, which moves it by `PIN_TABLE`
  and makes Mutter match (`holdsPin`); the caller checks the setting, `is_above()`
  and fullscreen first. A new pin behaviour is a row in the table, and
  `tests/unit/pin/pin.test.js` spells out every (state, event) cell.
- **Always-on-top** is re-pinned (`make_above`) by `processFloats` on every render,
  so any code changing a float's above-state must run *after* `processFloats` in the
  same idle. To put a float beneath a fullscreen window you need `unmake_above()`
  **and** `lower()` (unpin alone doesn't restack); restore re-raises with
  `make_above()`. A pinned float that is itself fullscreen is unpinned the same way
  (not lowered) while it is fullscreen, so no fullscreen window holds Forge's pin
  (Bug #289); the float setter gives a float that is fullscreen when it would pin it
  the same lowered pin, which the reconcile restores when fullscreen ends. Guard Forge's own toggles with a suppress flag so `notify::above`
  isn't read as a user pin. While renders are suppressed `renderTree` runs the
  fullscreen reconcile at once, and so do `restoreAlwaysFloat` and
  `_pinWithTilingOff` after they pin. With tiling off no render runs, so
  `_pinWithTilingOff` pins a window that floats for its own reason
  (`_floatsForOwnReason`, as `processFloats` decides it) when it is tracked, when
  its class, title or type changes and when it moves to another workspace or
  monitor, and lifts Forge's pin from one that no longer does; a change to
  `workspace-skip-tile` or `monitor-skip-tile` and a rules reload re-decide every
  window's pin (`_pinAllWithTilingOff`). `restoreAlwaysFloat` pins only those.
  `disable()` lifts every pin Forge holds (the `disable` event) and leaves the user's.

## CSS / theme engine

`ThemeManagerBase` (`lib/shared/theme.js`) parses the bundled `stylesheet.css` and
the user's `overrides.css` with the CSS parser in `lib/css/`. `getCssProperty` returns
the override, else the bundled value. `setCssProperty` writes only a difference from
the bundled value, and `removeCssOverride` (the Reset buttons) drops it, so a change
to the bundled CSS reaches every user without a version bump. `migrateConfig` (`lib/shared/migrate.js`) first converts the pre-overrides full copy
(`convertLegacyStylesheet`) and renames it `stylesheet.css.migrated`. Preferences bumps
`css-updated` after a write and the shell reloads St.
The shell writes too, but only `focus-border-radius` and `tabbed-tab-margin`:
`syncSettingsToCss()` runs at `enable()` and when either key changes, so a value set
by gsettings or a `settings.json` import reaches the stylesheet without Preferences.
It re-reads `overrides.css` before writing, so edits Preferences made are kept.
Preferences does not re-read: it writes from the copy it loaded when it opened. Its
spin rows are bound to the same two keys and write the same values, so the shell's
writes survive, but a hand edit made while Preferences is open is lost on its next
save.
`updateDecorationLayout()` / `updateBorderLayout()` apply the style classes to the
actors. User view: [theming.md](../user/theming.md).

St gives the stylesheet loaded **first** priority at equal specificity:
`st_theme_load_stylesheet` prepends to its list and a node reads its properties from
the last match back. So `ExtensionThemeManager.reloadStylesheet()` unloads the
bundled file GNOME auto-loaded before `enable()`, then loads `overrides.css` and the
bundled file in that order, each in its own try. Because the overrides win any tie,
a bundled modifier rule that must beat its base class (`.window-split-border.window-split-horizontal`,
`.window-tabbed-border.window-tabbed-bg`) names the base class too.
