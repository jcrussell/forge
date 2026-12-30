# Bug-class hazard catalog

Forge runs inside the GNOME Shell process against Mutter's introspected APIs, so its
bugs cluster into a few **classes**. For each class this page says what goes wrong,
what guards against it and what still gets through. How the code itself works is in
[architecture.md](architecture.md) and [rendering.md](rendering.md).

A guardrail is **blocking** when it fails `make check` or CI, and **runtime** when it
protects or reports in a running shell without gating a merge. Prefer a blocking one when
a class can be caught statically.

The class numbers are cited in the code. Don't renumber them.

## The classes

### 1. Chained nullable-getter deref

On an **unmanaged** window `get_workspace()` returns null and `get_monitor()` returns
`-1`. A chain such as `metaWindow.get_workspace().index()` then throws, typically because
the window died between the signal and the handler.

- **Blocking:** `local/no-unguarded-window-deref` flags the immediate chain and asks for
  capture-then-guard: `const ws = win.get_workspace(); if (!ws) return;`.
- **Shims:** these getters are deliberately not wrapped. A safe wrapper is reserved for
  calls that **abort the shell**, which can't be guarded afterwards:
  `Utils.getWorkAreaSafe` (`get_work_area_current_monitor()` asserts on monitor `-1`) and
  `Utils.getMonitorGeometrySafe`.

### 2. Finalized GObject wrapper throws on *any* method

A disposed `Meta.Window` wrapper throws on **every** accessor. A reference taken before an
async hop may be dead by the time the handler runs.

- **Runtime:** `Utils.isWindowAlive()` probes with a `try/catch` around `get_id()`. Call it
  unless the immediate caller guarantees the window is live. `disconnectSignals()` wraps
  each `disconnect()` for the same reason.
- **Runtime:** the fuzzer's log scan fails on `finalized`, `deallocated` and
  `Gjs-CRITICAL` lines, unless their stack has no Forge frame.
- **Blocking:** `local/no-unguarded-window-deref` flags a `.minimized` read on a node's
  wrapper (`X.nodeValue.minimized`, `X._data.minimized`) that no `isWindowAlive()` on the
  same receiver guards.
- **Gap:** that rule can't see a captured local or a bare `metaWindow.minimized`, and no
  rule covers the other accessors (`get_frame_rect`, `get_title`, …).

### 2a. Unmanaged but not finalized window

Between Mutter's `unmanaged` and the actor's `destroy` (the close animation), the tree
still holds the window and `isWindowAlive()` passes. `raise()`, `focus()` and `activate()`
on it fail Mutter assertions, and its null workspace reads as one that tiles. `delete()`
and `maximize()` on it take the shell down on some GNOME versions.

- **Runtime:** `Utils.isWindowManaged()` also requires a compositor actor.
  `Utils.safeRaise`, `safeFocus`, `safeActivate` and `safeDelete` check it first, and
  `processFloats` leaves such a window's mode alone.
- **Blocking:** the mock `Meta.Window` throws, and fails the test, on each call that takes
  the shell down: these two, and the calls that need a monitor on a window without one.
- **Blocking:** `local/no-raw-window-activation` bans the raw calls in `lib/extension/`
  outside `utils.js`. Calls with two or more arguments, such as
  `Tree.focus(node, direction)`, aren't the window API and pass.

### 3. Signal connect/disconnect discipline

A handler on a **long-lived external** object (`global.display`, settings, a shared actor)
whose id is discarded outlives Forge's teardown and fires after `disable()`. GNOME Shell
reloads extensions in-process, so nothing else cleans it up.

Which idiom to use:

| Source | Idiom |
| --- | --- |
| Process-wide shell objects (`global.display`, `global.workspace_manager`, `Main.*`, the extension's settings) | `connectObject(…, owner)`. The owner is the subsystem, which calls `disconnectObject(this)` on teardown, or an actor whose `destroy` should end the handlers. |
| `Meta.Window` and its actor, `Meta.Workspace` | Explicit ids (`windowSignals`, `actorSignals`, `WorkspaceManager._workspaceSignals`). |
| Anything in `lib/shared/` | Explicit ids: Preferences loads it too, and has no `connectObject`. |
| An actor's handlers on itself or its children | Plain `connect()` with a scoped `eslint-disable` and the reason: they are freed with the actor. |

Windows and workspaces don't use `connectObject` because the shell keeps a strong map entry
per emitter until `disconnectObject`. One that goes away first would stay pinned there, and
`disconnectObject` on a finalized wrapper throws as `disconnect()` does. A window in its
close animation ([2a](#2a-unmanaged-but-not-finalized-window)) no longer returns its actor,
so `_releaseWindow` takes the actor from the tree node.

- **Blocking:** `local/no-untracked-connect` fails on a discarded `.connect()` id, and on a
  `connectObject(…)` with no owner as its last argument, which the shell would track under
  `globalThis` forever. Self-connects (`this.connect(…)`) are exempt, and so are the prefs
  sources, whose process is torn down whole.
- **Blocking:** `no-restricted-syntax` bans `connectObject` and `disconnectObject` in
  `lib/prefs/`, `prefs.js` and `lib/shared/`. Their typing (`types/signal-tracker.d.mts`)
  can't tell the two processes apart.

### 4. Actor use-after-destroy

Touching a Clutter or St actor, or a window's `get_compositor_private()`, after it has been
destroyed or reparented. Tab teardown racing a render is the usual case ("St.BoxLayout
already disposed").

- **In code:** null-check `get_compositor_private()`. A tab, a strip or a border has one
  owner, which forgets it before destroying it ([class 16](#16-title-bar-actors-kept-on-tree-nodes)).
- **Blocking:** the St mocks finalize an actor and its children on `destroy()`, so any later
  call throws, and refuse a child that already has a parent.
- **Runtime:** the fuzzer's hazard sequences (spawn, drag and close back to back) and its
  scan for "already disposed".

### 5. Mutter version drift

A `Meta.Window` API whose signature or availability changed between releases, called
directly, breaks on the other version.

- **Blocking:** `local/no-raw-maximize-api` bans the raw maximize and unmaximize APIs outside
  `lib/extension/compat.js`. `no-restricted-syntax` does the same for the APIs GNOME 51
  removed (St `vertical`, `Clutter.get_default_backend()`).
- **Gap:** each drifted API needs its own rule. [compat.md](compat.md) has the drift map and
  the recipe for a shim.

### 6. GLib source-id leaks

A timeout or idle that isn't removed on its owner's teardown keeps firing against a dead
object. A related failure: an owner that guards "already scheduled" on a stored id never
schedules again if a throwing callback skips the reset.

- **In code:** `Timers` (`lib/shared/timers.js`) holds an owner's sources by key. It releases
  a key when the callback returns or throws, and the owner's teardown calls `clearAll()`.
  Per-window work has a key with the window's id, dropped when the window is released.
- **Blocking:** `local/no-untracked-timeout` bans the raw GLib source calls and
  `setTimeout`/`setInterval` everywhere under `lib/`, except in `timers.js`.

### 7. Loose per-window state

A field set directly on a `Meta.Window` is cleared on some paths and left on others, so a
window Forge lets go of (disable, a type change, unmanage) carries a stale value into the
next track.

Everything Forge keeps about a window is one record, `_forge`: written through
`Utils.windowState()`, read through `Utils.peekWindowState()` and forgotten in one call,
`Utils.resetWindowState()`. Reads use `peekWindowState` because `windowState` adds a record
to a window that has none, and setting a property on a finalized wrapper logs a critical.

The reset keeps three things on purpose: the pin state, which `disable()` lifts after it
releases the windows; the focus time, which orders focus across a re-enable; and
`maximizedOnSingle`, because `disable()` leaves Forge's maximize in place.

- **Blocking:** `no-restricted-syntax` bans any `_forge*` or `forge*` member outside
  `utils.js`, and a read through `windowState(w).field`.
- **Gap:** `windowSignals` and `firstRender` are still loose.

### 8. Always-on-top pin flags out of step

With the pin spread over several flags, each path that pins, demotes or lifts a window has
to keep all of them in step, and one that misses a flag leaves a window pinned or unpinned
for good.

- **Blocking:** the pin is one value, `windowState(w).pin`, moved only by a `PIN_TABLE` event
  through `Utils.setPin` ([rendering.md](rendering.md#always-on-top)).
  `tests/unit/pin/pin.test.js` asserts every (state, event) cell.

### 9. Float decision spread across the window manager

When several methods read the window to decide whether it floats, a new reason to float
lands wherever the window happens to be read, and the precedence between the steps breaks.
The whole decision is `floatDecision` in `rules.js`
([rendering.md](rendering.md#deciding-what-floats)).

- **Blocking:** `no-restricted-syntax` bans comparing a rule's `mode` with `"float"` or
  `"tile"` in the shell's code outside `rules.js`. `rules.js` may not import or use shell
  globals. The precedence is a table in `tests/unit/extension/rules.test.js`.
- **Gap:** the lint catches rule matching, not a window test added next to the decision,
  for example in `processFloats`. Review catches that.

### 10. A unit-test mock kinder than the shell

A mock with a method, property or signal the real object lacks lets code pass every unit
test, then throw or silently never run in the shell.
[testing.md](testing.md#mocks) has the rules for mocks.

- **Blocking:** `connect`, `connectObject` and `emit` on a mock throw for a signal its kind
  doesn't have, and `tests/setup.js` installs no ambient shell objects.
- **E2e:** `test_mock_contract.py` looks up every mocked member and signal on the real
  objects of each GNOME version.
- **Gap:** the contract checks names, not arguments, return values or the order Mutter emits
  signals in. Test files that write their own `connect` take any name.

### 11. Workspace index used as identity

Mutter renumbers workspaces when one is removed or reordered, with no per-window
`workspace-changed`, and `workspaces-reordered` carries no arguments. Anything keyed by an
index then names the wrong workspace. By the time `workspace-removed` is emitted the
workspace is out of Mutter's list, and its `index()` returns -1 with a critical.

Key by the `Meta.Workspace` instead ([architecture.md](architecture.md#workspaces-and-monitors)).

- **Blocking:** `no-restricted-syntax` fails on a `ws${…}` or `mo${…}ws${…}` template, on
  `findNode`/`getNodeByValue` with a string key, and on a map keyed by `.index()` or
  `get_active_workspace_index()`.
- **Blocking:** the mock `Workspace.index()` throws for a removed workspace, and seeded
  sessions add, remove and reorder workspaces through the real handlers
  (`WindowManager-workspace-identity-fuzz.test.js`).
- **Runtime:** `verifyIntegrity` reports `workspace-sync` and `monitor-children`.
- **Gap:** `workspace-skip-tile` marks name positions, so a workspace GNOME inserts
  mid-list shifts which one a mark covers (forge-6hzt).

### 12. Tree surgery outside the tree

A path that moves a node by itself has to repeat the clean-up after it: remove emptied
containers, settle shares, turn a group of one tab into a split, flatten a chain. Each path
that does part of it leaves a different kind of broken tree. An anchor read before the node
leaves can also end up in a container that the clean-up removes.

Nodes move through `Tree.detach` and `Tree.attach`
([architecture.md](architecture.md#moving-a-node)).

- **Blocking:** outside `tree.js`, `no-restricted-syntax` fails on `removeChild`,
  `appendChild` and `insertBefore`, on a write to `parentNode` or `childNodes`, and on
  `childNodes` held in a variable, where a mutating call would pass unseen.
- **Blocking:** `appendChild` and `insertBefore` log an error for a node still in a
  container, which fails the test that does it. The seeded property test
  (`Tree-operations-property.test.js`) runs the commands, drops, floats and minimizes, and
  checks `verifyIntegrity` after each step.
- **Runtime:** `verifyIntegrity` reports `empty-con`, `con-chain` and `monitor-children`.
- **Gap:** the lint misses an alias passed as an argument, destructured or picked by a
  ternary.

### 13. Grab state spread over the window manager and the nodes

A grab ends in many ways: the button is released, focus is lost, the window closes, tiling
is turned off, the tree reloads. State kept in several places is cleared on the paths
someone thought of, which strands a frozen render, a stale operation or a leftover preview.

A grab is one record with one way out ([rendering.md](rendering.md#grabs--grabjs)).

- **Blocking:** `no-restricted-syntax` fails on a write to a field of `grab`, to `dragged`,
  or to an `initRect`/`pairInitRects` outside `grab.js`.
- **Blocking:** `tests/unit/grab/grab.test.js` names the state each event leads to from each
  state. `WindowManager-grab-fuzz.test.js` replays events through the real handlers and
  checks that nothing is held once Mutter lets go.
- **Gap:** a write through `Object.assign`, or through an alias not named `grab`, passes the
  lint. Escape is told from a drop by the frame alone, which a Wayland window that Mutter
  must reconfigure has not reached yet (forge-ceqh).

### 14. Shares settled piecemeal

A node's `percent` is its share of its split. If each operation adjusts shares in its own
way, a container ends up with a stale share, or with a tile that has none beside one that
holds everything.

There is one rule and one normalizer, `Tree.settle`
([architecture.md](architecture.md#shares)).

- **Blocking:** `no-restricted-syntax` fails on a write to `percent`, `mode`, `float` or
  `tile` in the shell's code outside `tree.js`, and on a call to `resetShares`, which wipes
  the user's sizes, outside the layout commands and the tree's own rebuild of a group.
- **Blocking and runtime:** `verifyIntegrity`'s `share-sum` rule, checked by the seeded
  property test after every step and by the fuzzer in a real shell.
- **Gap:** a share written through `Object.assign` or a computed key passes the lint. Shares
  within 1e-3 of 1 count as whole.

### 15. Layout arithmetic inside the tree and the window manager

Arithmetic mixed in with settings reads and actor calls can only be tested by rendering a
tree and pinning pixels. Rounding errors in the cases nobody pinned go unseen: a pointer on
a tile's far edge drops nothing, or equal tiles differ by several pixels.

`arrange.js` holds the arithmetic, numbers and rects in and out. The tree and the window
manager gather its inputs and apply its results.

- **Blocking:** `no-restricted-syntax` fails on an import in `arrange.js`, and on
  `Math.floor`, `round`, `ceil` or `trunc` in `tree.js` and `window.js`.
- **Blocking:** seeded property tests check each function over random input
  (`tests/unit/extension/arrange.test.js`). A check that fails for an open bug is listed in
  `TOLERATED` under its bead, and must keep failing there until the fix deletes the entry.
- **Gap:** arithmetic without a rounding still passes the lint. Review catches that.

### 16. Title bar actors kept on tree nodes

An actor stored on a node has two owners. Destroying a strip kills tabs that nodes still
refer to, and a node that moves keeps a tab on another container's strip. The next render
then throws, or a strip stays on screen.

`TitleBars` owns every strip and tab, and `DecorationManager` every border
([rendering.md](rendering.md#title-bars-and-borders)).

- **Blocking:** `no-restricted-syntax` fails on a `tab` or `decoration` member outside
  `title-bars.js`, on an actor from `tabOf` or `stripOf` stored on an object, on any actor
  `tree.js` builds other than its scaffold `St.Bin`s, and on a `border` or `splitBorder`
  member outside `decoration.js`.
- **Blocking:** `WindowManager-titlebars-fuzz.test.js` runs seeded sessions and checks that
  no actor in reach is destroyed and that each strip, tab and border has its owner.
- **Runtime:** the fuzzer's `orphan-decoration` rule checks the same in a real shell.

## Cross-cutting guardrails

- **`tsc --checkJs` with `strictNullChecks`** (blocking): null-safety where the GNOME return
  type is annotated, from the `@girs/*` types (`types/ambient.d.ts`).
- **`Tree.verifyIntegrity()`** (runtime): the structural rules of the tree, listed in its doc
  comment. Debug builds run it on every render and log what it finds; the property tests
  and the fuzzer fail on it.
- **[The fuzzer](fuzzing.md)** (runtime): random action sequences in a real shell, with
  invariants checked after every step.
- **Logged errors** (blocking): an error Forge catches and does not expect is logged with
  `logError(e, "Forge: <where>")`, which fails the unit test or fuzz session that led to it
  ([testing.md](testing.md#logged-errors)).
- **`SETTING_EFFECTS`** (blocking): a unit test fails until a new settings key says what
  changing it does ([config.md](config.md#sources)).
- **CSS round trip** (blocking): seeded stylesheets assert that `stringify(parse(x))` is a
  fixed point (`tests/unit/css/roundtrip.test.js`).

## Adding a guardrail

When a *new* class emerges (two or more fixes sharing a shape), prefer the cheapest blocking
layer that can catch it: a `tsc` annotation, then a repo-local ESLint rule (`eslint-rules/`
plus a test in `tests/unit/eslint-rules/`), then a runtime invariant in `verifyIntegrity` or
the fuzzer. Land a new rule as `warn` while you fix the existing violations, then promote it
to `error`.

A `no-restricted-syntax` guard is a list of selectors and one entry in `shellGuards`
(`eslint.config.js`). Every config block that sets the rule must build it with
`restrictedSyntax({ exempt, extra })`, which applies all the guards except those of the class
the files own. A block that sets the rule by hand replaces the earlier block's list and drops
any guard it forgot. `tests/unit/eslint-rules/shell-guards.test.js` is the matrix of which
guard fires in which file; add a row for a new one.
