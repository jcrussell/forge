# Rendering and placement

How a change to the tree becomes geometry on screen. [architecture.md](architecture.md)
describes the tree itself.

## `renderTree(from, force)`

One user action causes a burst of GNOME signals, so renders are **debounced** through one idle
(the `"render"` key of `WindowManager.timers`): however many calls arrive, the layout runs once.

- **Suppressed renders.** While a tile drag freezes the render (`renderFrozen`) or
  `tiling-mode-enabled` is off, `renderTree` lays nothing out. It refreshes decorations and borders, and
  reconciles the pins under a fullscreen window. The idle
  checks the same condition again when it runs. A **force** render goes through a freeze once.
- **Resizes** don't freeze the render. `_handleResizing` turns the grabbed window's size into
  shares, a normal render lays out its neighbours live, and `move()` skips the grabbed window.
- **A render asked for during a pass** makes the idle run once more. Mutter emits
  `position-changed`, `size-changed` and `window-entered-monitor` from inside the pass's own
  moves, and their handlers can change the tree after the layout read it. The idle stops after
  `RENDER_PASSES_MAX` passes, and logs if yet another is asked for.

The idle's steps run in this order, and **the order is load-bearing**:

```
tree.pruneDeadWindows()              // one finalized window would throw out of every later step
processFloats()                      // decide which windows tile and which float
_reconcileFullscreenFloatDemotion()  // after processFloats, which pins floats
tree.render(from)                    // compute the rects and move the tiled windows
_placeDialogs()                      // put dialogs over their parents, where the tiles now are
handleMaximizeOnSingle()             // maximize a lone tiled window per monitor
updateDecorationLayout()             // title bars
updateBorderLayout()                 // focus and split borders
```

## Deciding what floats

`processFloats()` decides **on every render** whether each window tiles or floats. A window
tiles unless a rule or its own nature floats it, or its workspace or monitor is set not to tile.
It skips a window being dragged, and one Mutter has unmanaged
([hazards.md § 2a](hazards.md#2a-unmanaged-but-not-finalized-window)).

Nothing remembers that a window floats. **A window property that affects tiling must therefore
be wired to a signal that calls `renderTree()`** (`_bindWindowSignals`), or the decision is
never taken again when it changes. The title, the transient parent and the fixed size have no such
signal: a change to them applies at the next render, whatever causes it.

`floatDecision(facts, rules)` in `rules.js` makes the decision, with the precedence users see
in [Window rules](../user/rules.md#precedence). It returns the outcome, the step that settled it
and the rules that matched, which is what a diagnostics snapshot reports.
`WindowManager._windowFacts` is the only place that reads the window for it. To add a reason to
float, add a fact there and a step in `floatDecision`, with a row in the table in
`tests/unit/extension/rules.test.js`.

`toggleFloatingMode` writes the rules behind the float shortcuts. Removing a per-window rule
must never delete a class-wide one.

## Layout

**`Tree.processNode`** runs two passes. `_layOut` walks the tree and computes each node's `rect`
and each window's `renderRect`, without touching an actor. `TitleBars` then brings the strips
and tabs in line with the tree. The arithmetic is in `arrange.js`; the tree gathers what it reads
(shares, minimum sizes, gaps, margins, title bar height).

**`Tree.apply`** then moves every tiled window to its `renderRect` through `move()`.

**`_raiseShownMembers`** last restores the stacking of stacked and tabbed groups. Mutter can put
a hidden member above the one the group shows: a new window maps on top, and a rule reload
re-tiles a raised float.

- It raises the shown member, then, in their order, the windows that were above it. Only the
  shown member then moves relative to the others.
- The windows it puts back exclude the group's hidden members, their root ancestors (raising a
  window raises its dialogs too) and windows whose root ancestor isn't raised.
- It never lowers a window, and waits while a tile drag freezes the render.
- A hidden member that Mutter keeps on top stays there: a dialog of the shown window, an
  Always on Top window, or a fullscreen window, as in i3.

Focusing a window restacks its groups as well (`updateGroupFocus`), even over a fullscreen
member.

### The four rects of a window

| Rect | What it is | Written by |
|---|---|---|
| `node.rect` | Its slot: its share of the parent, gap included. A monitor's is its work area less the margins and the gap. The children of a stacked or tabbed group share the one beside the title bars. | `_layOut`, and the few operations that place a window before the next layout |
| `node.renderRect` | The slot less the gap: where the layout wants the frame. Windows only. | `_layOut` |
| `requestedRect` (window record) | What `move()` last asked Mutter for. | `move()` |
| `get_frame_rect()` | Where the window is: what Mutter, or on Wayland the app, last committed. Never below the window's minimum size. | Mutter |

They differ while a request is on its way (Wayland), when a window's minimum size is larger
than its slot, and when a float or a keyboard resize is moved by itself. Code that compares with
the layout, such as a resize or a drop, reads `rect`. Code that asks where a window is, or is
going, uses `_targetRect` or `_tileRect`.

### `move()`

Every tiled window is placed here, with `Compat.unmaximize()` and then `move_resize_frame`. It leaves
alone:

- the window a grab holds, except in a keyboard resize that the render lays out
  ([Grabs](#grabs--grabjs));
- a window already at the rect, if that was also the last request. Every focus change renders, and
  asking again would cut short the shell's animations;
- a window that hasn't drawn its first frame (`awaitingFirstFrame`). Mutter 51 crashes when such a
  window is unmaximized or resized. Its first frame renders again.

What it asks Mutter for:

- **Position.** It asks for `Arrange.placement`: the rect aligned to the buffer scale on Wayland
  and moved, never shrunk, into the work area of its monitor, counting the window's minimum size.
- **Program moves.** It passes `userAction: false` except for a keyboard resize. When Mutter
  clamps a user action to the window's size hints it resizes from the old rect and drops the
  move, so a window whose minimum is larger than its slot would stay where it was.
- **Monitor.** Mutter records a window's monitor, where it returns the window after a monitor
  change, only for a user action or `move_to_monitor()`. `move()` therefore calls
  `move_to_monitor()` first when the target is on another monitor.
- **Late frames.** On Wayland the frame changes only when the app commits, and GNOME 45–48 drop a
  request that matches the current frame, so an app can commit an older request afterwards.
  `updateMetaPositionSize()` renders again when a tiled window's frame differs from its
  `requestedRect` (`_isOffItsTile`).

### Fullscreen and maximize

A fullscreen window keeps `mode === TILE`, so code that walks the tiles has to exclude it:

- `apply()` leaves out fullscreen windows, or it would re-slice them to a tile.
- `handleMaximizeOnSingle()` skips a lone fullscreen window, which reads as not maximized. It acts
  while `_maximizesOnSingle()` holds: the setting is on and no screen-edge margin is set.
- `updateDecorationLayout()` hides the title bars on a monitor with a maximized or fullscreen
  window, not counting minimized ones.

`apply()` also leaves out a maximize Forge keeps (`_keepsMaximizedTile`): the only tile on its
monitor, or a window fully maximized after Forge first placed it, while no other tile on its monitor
has focus. A maximize that
`window-maximize-on-single` made is not kept once `_maximizesOnSingle()` stops holding. `move()`
would unmaximize the window, so the render that follows focusing another tile is what ends the
maximize. The same predicate decides whether `updateMetaPositionSize()` rejects a maximize.

A headless e2e test can't tell these bugs apart, because Mutter clamps fullscreen and maximized
windows itself. Prove them with unit tests of `move()` and `apply()`.

## Title bars and borders

`TitleBars` (`Tree.titleBars`) has one strip per stacked or tabbed container, and the strip owns
the tabs of the container's children. A tab is built on its strip, never moves to another and dies
with it, so the tree changes without touching an actor. `DecorationManager` owns the focus and
split borders the same way, by window actor.

Two calls bring the actors in line with the tree. `TitleBars.reconcile(tree)` drops the strips and
tabs the tree no longer has, and `place()` builds and positions the rest. A throw in one group's
title bars is logged and drops that strip, which the next render builds anew; the windows are
placed either way.

`reconcile` runs in each layout and in `updateDecorationLayout`, even while renders are
suppressed. **A change to the tree must therefore end in `renderTree` or
`updateDecorationLayout`**, or a tab stays on screen for a window that left.

## Grabs — `grab.js`

Mutter runs one pointer grab at a time, and `resize()` one keyboard resize, so everything Forge
keeps about a grab is one record, `WindowManager.grab`. Nodes carry none of it. Other modules read
its fields; only `grab.js` writes them.

| State | Entered by | While in it |
|---|---|---|
| `IDLE` | `release()` | — |
| `MOVE_TILE` | a move of a tile | The tile is out of the layout (`tree.dragged`), the render is frozen, and motion previews the drop. |
| `MOVE_FLOAT` | a move of a float or an untracked window, or an operation that is neither move nor resize | Motion does nothing. |
| `RESIZE` | a pointer resize | Motion lays out the neighbours live. |
| `KEY_RESIZE` | `resize()` | Each press resizes from the layout as it is. A timer ends it 120 ms after the last press. |

Each event is a method of `Grab` that does its own work, and `release()` is the one way out: it
destroys the preview, cancels the timer, puts a dragged tile back in the layout and resets every
field. A grab that begins while another is held releases that one first.
`tests/unit/grab/grab.test.js` has the state each event leads to, as a table.

A dragged tile's node stays where the drag began (`Grab.home`, and the monitor its node is in),
whatever monitors and workspaces its window crosses. Every decision about where a window lives asks
`WindowManager._homeOf`, which answers with that place for the dragged tile, so other windows' moves
in mid-drag lead to the same tree as without the drag. The home is the active workspace for a tile
on a monitor that all workspaces share (`workspaces-only-on-primary`), and for one whose own
workspace is removed. The end looks up what is under the pointer then: a drop places the node, and
without one it goes to the monitor and workspace its window is on.

A dragged tile stops being one when it minimizes or floats, when tiling is turned off and when the
tree reloads (`grab.untiled`). The drag goes on as `MOVE_FLOAT` until Mutter ends it, and drops
nothing. After a reload any other grab continues with
the window's new node.

A pointer resize measures from the slots it started from, and starts afresh when a window opens,
closes or (un)minimizes under it (`restartResize`). `startSizes` keeps what each split was before the
grab. When Escape ends the resize, with the frame back where it began, the tiles still there get those
proportions back.

A keyboard resize of a tile that has a neighbour to trade with (`grab.laidOut`) sets shares, and
the render places the window along with its neighbours. A held key therefore stops at a
neighbour's minimum size. Before GNOME 50 minimum sizes can't be read, so a press that finds the
window larger than its slot doesn't shrink the slot further (`_refusedSlot`). While a key is held, that
counts only once the window has kept its size for 120 ms, since a Wayland app may have yet to draw the
last press. An app slower than that loses presses. A float or a lone window is moved directly.

## Always on top

A window's pin has one of these states, kept in its record (`pin.js`):

| State | Meaning |
| --- | --- |
| `NONE` | Forge holds no pin. If the window is above others, the user pinned it. |
| `FORGE` | Forge pinned it. |
| `DEMOTED` | Forge's pin, lowered while the window is fullscreen or under a fullscreen one. |

Every change is an event through `Utils.setPin`, which looks up the next state in `PIN_TABLE` and
makes Mutter match. The caller checks the setting, `is_above()` and fullscreen first. A new pin
behavior is a row in the table.

- **`processFloats` pins floats on every render**, so code that changes whether a float is above
  must run after it in the same idle.
- **Under a fullscreen window**, a float other than a dialog needs both `unmake_above()` and `lower()`; unpinning
  alone doesn't restack. A float that is itself fullscreen is unpinned but not lowered. Both get
  the pin back when fullscreen ends.
- **While renders are suppressed**, `renderTree` still runs the fullscreen reconcile, and so do
  `restoreAlwaysFloat` and `_pinWithTilingOff` after they pin.
- **With tiling off**, no render runs, so `_pinWithTilingOff` pins a window that floats for its
  own reason when it is tracked, when its class, title or type changes and when it changes
  workspace or monitor. It lifts the pin from one that no longer qualifies. A change to the skip
  lists or a rules reload decides every window again.
- **Which fullscreen windows count** is one rule, `_coveredByFullscreen`: on the same monitor and
  workspace, and not minimized.
- **Forge's own changes** need a suppress flag, or `notify::above` reads them as the user's pin. A pin
  the user gives a `DEMOTED` float is the user's (`takeUserPin`).
- **`disable()`** lifts every pin Forge holds and leaves the user's.

`processFloats` also raises a tile that a rule starts to float, because the tiles that take its
space would cover it. Under a fullscreen window the raise waits (`raiseDue`) until fullscreen ends.

## Tree reload

`tree.reload()` is the **only full wipe** of the tree. `reloadTree` then tracks the windows again,
flat, and puts the stacked and tabbed groups back where at least two of a group's windows land
under one parent (`snapshotLayoutGroups`, `restoreLayoutGroups`). **Splits outside a group, every
share, and groups whose windows scattered are lost.**

It runs in two places: `enable()`, where the tree is empty, and `trackWindow`, when a new window's
monitor or workspace has no node. Everything else keeps the tree and calls `renderTree`: work area
and monitor changes, and adding, removing, reordering or switching workspaces.

A resume or a monitor change therefore doesn't lose the layout. Find the trigger in the logs
before you "fix" a report of a lost one.
