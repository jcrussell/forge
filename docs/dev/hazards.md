# Bug-class hazard catalog

Forge runs inside the GNOME Shell process against Mutter's introspected APIs, so its
bugs cluster into a few **classes**. This is the map of class → guardrail → known gap.

Each guardrail is either **blocking** (fails CI / pre-commit) or **advisory /
runtime** (surfaces the defect but does not gate a merge). Prefer adding to a
blocking layer when a class can be caught statically.

## The classes

### 1. Chained nullable-getter deref
`metaWindow.get_workspace().index()` / `get_monitor()` fed straight into a
consumer. On an **unmanaged** window `get_workspace()` returns null and
`get_monitor()` returns `-1`, so the immediate deref throws / misbehaves ("window
died between the signal and the handler").

- **Guardrail (blocking):** `local/no-unguarded-window-deref` (`eslint-rules/`)
  flags the immediate-chain shape and forces the idiomatic **capture-then-guard**
  form: `const ws = win.get_workspace(); if (!ws) return;`.
- **Note on shims:** we deliberately do *not* wrap these getters. A safe-shim
  wrapper is reserved for calls that **abort the shell** and thus can't be guarded
  after the fact — see `Utils.getWorkAreaSafe` (`get_work_area_current_monitor()`
  `g_assert`s on monitor `-1`) and `Utils.getMonitorGeometrySafe`.

### 2. Finalized GObject wrapper throws on *any* method
A disposed-but-not-yet-finalized `Meta.Window` wrapper throws on **every**
accessor, not only on a null return. A live-looking reference obtained
before an async hop may be dead by the time the handler runs.

- **Guardrail (runtime):** `Utils.isWindowAlive()` probes with a `try/catch`
  around `get_id()`; call it before touching a window whose liveness isn't
  guaranteed by the immediate caller. `disconnectSignals()` wraps each
  `disconnect()` in `try/catch` for the same reason.
- **Guardrail (runtime):** the e2e fuzzer's log scan treats `finalized` /
  `deallocated` / `Gjs-CRITICAL` frames as failures.
- **Guardrail (blocking):** `local/no-unguarded-window-deref` flags a
  `.minimized` read on a node's wrapper (`X.nodeValue.minimized`,
  `X._data.minimized`) unless `Utils.isWindowAlive()` on that receiver guards
  it in the same `&&`/`||` chain, an enclosing `if`, or an earlier early return.
  It cannot see a captured local (`const w = node.nodeValue; … w.minimized`) or
  a bare `metaWindow.minimized`.
- **Gap:** no static rule for other accessors — many raw getters
  (`get_frame_rect`, `get_title`, …) rely on the caller's context being "known
  live". Hard to prove statically.

### 2a. Unmanaged but not finalized window
Between Mutter's `unmanaged` and the actor's `destroy` (the close animation), the
tree still holds the window and its wrapper is alive, so `isWindowAlive()`
passes. `raise()`/`focus()`/`activate()` on it fail Mutter assertions
(`meta_window_set_stack_position_no_sync: 'window->stack_position >= 0'`,
forge-ext/forge#524) on close, alt-tab and swap.

- **Guardrail (runtime):** `Utils.isWindowManaged()` also requires a compositor
  actor; `Utils.safeRaise` / `safeFocus` / `safeActivate` check it first, and
  `processFloats` leaves such a window's mode alone (its workspace is null,
  which reads as one that tiles; forge-580l).
- **Guardrail (blocking):** `local/no-raw-window-activation` bans the raw calls
  in `lib/extension/` outside `utils.js` (calls with two or more arguments, such
  as `Tree.focus(node, direction)`, aren't the window API and pass).

### 3. Signal connect/disconnect discipline
A handler connected to a **long-lived external** object (`global.display`,
settings, a shared actor) whose id is discarded outlives Forge's teardown and
fires after `disable()` — the classic extension leak.

- **Guardrail (blocking):** `local/no-untracked-connect` fails on a discarded
  `.connect()` id. Exempt shapes: `connectObject(..., owner)` (auto-tracked),
  `this.connect(...)` (self-connect — freed with the instance), and
  actor-lifetime-bound connects carrying a scoped `eslint-disable` with the reason
  (a destroyed actor auto-disconnects its own handlers). **Prefs** sources are
  exempt by file scope — the prefs GTK4 process is torn down wholesale on close.
- **Guardrail (blocking):** the same rule fails on a `connectObject(...)` with no
  owner as its last argument. The shell then tracks the handlers under
  `globalThis`, which is never destroyed. `connectObject` frees handlers only
  through `disconnectObject(owner)` or a `destroy` signal on an actor emitter or
  owner, never on finalization, and `disconnectObject` on a finalized window
  throws like `disconnect()`.
- **Guardrail (blocking):** neither method exists in the prefs process, and their
  `GObject.Object` typing (`types/signal-tracker.d.mts`) can't tell the processes
  apart, so `no-restricted-syntax` (in `eslint.config.js`) bans both in
  `lib/prefs/`, `prefs.js` and `lib/shared/` (which prefs also loads).
- **Which idiom where:**
  - `connectObject` for the shell's process-wide sources (`global.display`,
    `global.workspace_manager`, `Main.overview`,
    `Main.layoutManager`, `Main.sessionMode`, the extension's settings). The owner
    is the subsystem, which drops them with `disconnectObject(this)` on teardown,
    or an actor whose `destroy` should end them (the cheatsheet backdrop's
    `monitors-changed`).
  - Explicit ids for `Meta.Window` and `Meta.Workspace` (`windowSignals`, which
    also marks a window as bound, and `WorkspaceManager._workspaceSignals`). The
    shell keeps a strong map entry per emitter until `disconnectObject`, so a
    window or workspace that goes away first would stay pinned in it, and
    `disconnectObject` on a finalized wrapper throws just like `disconnect()`.
    `disconnectSignals`' per-id try/catch (Bug #328) stays for that case. The
    window actor's handlers (`actorSignals`, the first-frame handler) are kept and
    released with the window's in `_releaseWindow`. A window in its close animation
    (2a) no longer returns its actor, so `_releaseWindow` takes it from the tree node.
  - Explicit ids in `lib/shared/` (`config-sync.js`), which prefs also loads.
  - Plain `connect()` for an actor's handlers on itself or its children (the
    `title-bars.js` tab buttons), with a scoped `eslint-disable` and the reason: they
    are freed with the actor.

### 4. Actor use-after-destroy
Touching a Clutter/St actor (or a window's `get_compositor_private()`) after it
has been destroyed or reparented, e.g. tab teardown racing a render ("St.BoxLayout
already disposed").

- **Guardrail (in-code):** null-check `get_compositor_private()`.
  A tab, a strip or a border has one owner, which forgets it before destroying
  it, so nothing holds a destroyed one
  ([class 16](#16-title-bar-actors-kept-on-tree-nodes)).
- **Guardrail (tests):** the St mocks finalize an actor on `destroy()`, its
  children included, so any later method call throws, and refuse a child that
  has a parent.
- **Guardrail (runtime):** e2e fuzzer hazard sequences (spawn/drag/close
  adjacency) + the "already disposed" log markers.

### 5. Mutter version drift
A `Meta.Window` API whose signature/availability changed across releases (most at
Mutter 49) called directly, so it crashes on the other version.

- **Guardrail (blocking):** `local/no-raw-maximize-api` bans the raw
  maximize/unmaximize APIs everywhere except `lib/extension/compat.js`, forcing
  all callers through the version-dispatch shims. Full drift map + recipe:
  [compat.md](compat.md). `no-restricted-syntax` (in `eslint.config.js`) likewise
  bans the APIs GNOME 51 removed — St `vertical` and `Clutter.get_default_backend()`
  — outside `compat.js` (`Compat.stBoxOrientation` / `Compat.getClutterBackend`).
- **Gap:** a few drifting calls don't yet route through `compat.js` (e.g. some
  `get_active_workspace*` sites). Candidates for a future rule/shim.

### 6. GLib source-id leaks
A `GLib.timeout_add` / `idle_add` whose id is not removed on the owning object's
teardown keeps firing against a dead object.

A related failure: an owner that guards "already scheduled" on a stored id never
schedules again if a throwing callback skips the reset (#531, forge-7c7o).

- **Guardrail (in-code):** `Timers` (`lib/shared/timers.js`) holds every timeout
  and idle of its owner by key: `WindowManager.timers` (shared with the tree,
  focus and workspace managers; per-window work has a string key with the
  window's id, dropped when the window is unmanaged or released),
  `ConfigSync._timers` and the prefs `EntryRow._timers`. A key is released when
  its callback returns or throws (GJS logs the throw), and the owner's teardown
  calls `clearAll()` (`_removeSignals`, `destroy`, `vfunc_unroot`). The prefs
  process uses it too: it needs only GLib.
- **Guardrail (blocking):** `local/no-untracked-timeout` bans `GLib.timeout_add` /
  `idle_add` / `Source.remove` / `source_remove` and `setTimeout` / `setInterval`
  everywhere under `lib/`, prefs included, except `timers.js`.

### 7. Loose per-window state
A field Forge keeps on a `Meta.Window` as its own expando (`_forgeSetAbove`,
`_forgeRequestedRect`, ...) is cleared on the paths its author thought of and
left on the others, so a window Forge lets go of (disable, a type change, unmanage)
carries a stale value into the next track.

- **Guardrail (blocking):** everything Forge keeps about a window is one record,
  `_forge`, written only through `Utils.windowState()`, read through
  `Utils.peekWindowState()` and forgotten in one call, `Utils.resetWindowState()`,
  from `_releaseWindow` and the `unmanaged` handler. `windowState` adds the record
  to a window that has none, and a read can reach a finalized wrapper (a sibling
  ranked as a window closes), on which setting an expando logs a critical:
  `peekWindowState` adds nothing. `no-restricted-syntax` selectors in
  `eslint.config.js` ban any `_forge*` or `forge*` member outside `utils.js` and a read of a
  field through `windowState(w).field` (test:
  `tests/unit/eslint-rules/window-state-owner.test.js`), so a new field lands in
  the record.
- **Kept on purpose:** the reset keeps the pin state, which `disable()` lifts
  after it releases the windows, the focus time, which orders focus across a
  re-enable, and `maximizedOnSingle`, since `disable()` leaves Forge's maximize
  in place.
- **Gap:** `windowSignals` and `firstRender` are still loose.

### 8. Always-on-top pin flags out of step
Forge's always-on-top pin was three flags set and cleared on separate paths
(`_forgeSetAbove`, `_forgeTransientAbove`, a node's `_aboveDemotedForFullscreen`),
and each fix taught one more path about one more flag: a demoted float that kept
its focus pin (forge-dq9b), a setting-off or disable that lifted too much or too
little (forge-q729, forge-74yh), a fullscreen float that held the pin
(forge-bidd).

- **Guardrail (blocking):** the pin is one value, `windowState(w).pin`, moved only
  by a `PIN_TABLE` event through `Utils.setPin`, which also makes Mutter match it
  ([rendering.md](rendering.md#floating-subsystem)). `tests/unit/pin/pin.test.js`
  asserts every (state, event) cell, and the class 7 lint keeps the old flags
  from coming back as expandos.

### 9. Float decision spread across the window manager
Whether a window floats read the `Meta.Window` in several `WindowManager` methods
(rule matching, the role test, the fixed-size test), so a new reason to float or
a fix to the precedence went wherever the window was read, and an ordering bug
between the steps was fixed ad hoc (forge-jbkg, forge-11k, forge-n29i, forge-5k24).

- **Mechanism:** `rules.js` `floatDecision(facts, rules)` is the whole decision,
  in the order of [rules.md § Precedence](../user/rules.md#precedence), and
  returns the step that settled it and the rules that matched (what the
  diagnostics snapshot reports). `WindowManager._windowFacts` is the one place
  that reads what it reads of a window. `processFloats` still applies it on
  every render, adding the workspace and monitor skip lists.
- **Guardrail (blocking):** `no-restricted-syntax` (in `eslint.config.js`) bans
  comparing a rule's `mode` with `"float"` or `"tile"` in the shell's own code
  (`lib/extension/`, `extension.js`) outside `rules.js`, and bans imports and shell globals in `rules.js`
  (`tests/unit/eslint-rules/float-rules-in-rules-js.test.js`). The precedence and
  what each rule matches are a table in `tests/unit/extension/rules.test.js`.
- **To add a reason to float:** a fact in `_windowFacts` and a step in
  `floatDecision`, with a row in the table.
- **Gap:** the lint catches rule matching, not a window test added next to the
  decision (e.g. in `processFloats`); review catches that.

### 10. A unit-test mock kinder than the shell
A mock that has a method, property or signal the real object lacks, or that takes
any signal name, lets code pass every unit test and throw (or silently never run)
in the shell: forge-0rb6 connected `monitors-changed` on `global.display`, which is
`Main.layoutManager`'s, and the unit tests passed.

- **Guardrail (blocking):** each mock with signals has a kind, and
  `tests/mocks/helpers/shellSignals.js` lists the signals of each kind: `connect`,
  `connectObject` and `emit` throw for any other name, as GObject does (a
  `notify::<property>` is listed per property). A class registered with
  `Signals` has those too.
- **Guardrail (e2e):** `tests/e2e/tests/test_mock_contract.py` looks up every
  member and signal the mocks define on the real objects of the GNOME version it
  runs on (`make e2e-contract` writes the list; version ranges and mock-only
  helpers are in `tests/mocks/helpers/shellContract.js`).
- **Guardrail (blocking):** `tests/setup.js` installs no ambient shell objects; a
  test that needs `global.window_group`, `global.stage` or the overview builds a
  fixture (`installGnomeGlobals`), which removes them at cleanup.
- **Gap:** the contract checks names, not arguments, return values or the order
  Mutter emits signals in; and test files that hand-roll their own `connect`
  (some `Gio.Settings` stand-ins) take any name.

### 11. Workspace index used as identity
Mutter renumbers workspaces when one is removed or reordered, with no per-window
`workspace-changed`, and `workspaces-reordered` carries no arguments. Anything
keyed by a workspace index then names the wrong workspace (forge-zky9,
forge-gw2c, forge-2jxz, forge-2s5b, forge-5k87). When `workspace-removed` is
emitted the removed workspace is already out of Mutter's list, and its `index()`
returns -1 with a critical.

- **Mechanism:** a `WORKSPACE` node holds its `Meta.Workspace` and a `MONITOR`
  node carries `monitorIndex` ([architecture.md](architecture.md#the-tiling-tree));
  find them with `tree.workspaceNode` / `tree.monitorNode`, and key maps by the
  `Meta.Workspace`. A removed workspace's node is found by identity against the
  live list (`WorkspaceManager.removedWorkspaceNodes`), and only `disconnect()` is
  called on it. Indices remain only in GSettings (`workspace-skip-tile`, moved
  with its workspaces on a removal or reorder) and in display names.
- **Guardrail (blocking):** `no-restricted-syntax` in `eslint.config.js` fails on
  a `ws${…}` / `mo${…}ws${…}` template, on `findNode` / `getNodeByValue` with a
  string key, and on a map `get`/`set`/`has`/`delete` keyed by `.index()` or
  `get_active_workspace_index()` (`tests/unit/eslint-rules/no-workspace-index-key.test.js`).
- **Guardrail (tests):** the mock `Workspace.index()` throws for a workspace its
  manager no longer lists, and seeded sessions
  (`tests/unit/window/WindowManager-workspace-identity-fuzz.test.js`) add, remove
  and reorder workspaces through the real handlers and check every window stays
  under its workspace's node and the `workspace-skip-tile` mark stays on its
  workspace.
- **Guardrail (runtime):** `verifyIntegrity` reports `workspace-sync` and
  `monitor-children`.
- **Gap:** `workspace-skip-tile` marks still name positions, so a workspace GNOME
  inserts mid-list shifts which workspace a mark covers (forge-6hzt).

### 12. Tree surgery outside the tree
A node left its container on five paths (a close, the keyboard move, a drop,
monocle, a clean-up in the render), each repeating part of the clean-up after it:
removing the containers it emptied, fixing shares, leaving a tabbed group of one
tab, flattening a container left holding only a container. Each path did a
different subset (forge-wtwb, forge-u7iq), at a different time (forge-dq36: a drop's
clean-up re-oriented the split the drop had just picked), and `appendChild` /
`insertBefore` moved a node out of wherever it was, so an insert next to a sibling
read before the move could land the node in a container already gone. A drop moved
a monitor node into another monitor (forge-dync), and `split()` left the window's
original node outside the tree.

- **Mechanism:** `Tree.detach(node)` is the one way a window or container leaves
  its container, and settles what it leaves in one place
  ([architecture.md](architecture.md#the-tiling-tree)); `removeNode` is detach plus
  forgetting the node's tabs, and a move, a drop or monocle is detach then
  `Tree.attach(node, container, anchor, position)`, with the anchor read after the
  detach. A monitor or workspace never moves: `detach` refuses one with a logged
  error. `split()` moves the node itself into the new container. A detach must
  land: a drop checks its target is a tile before it takes the dragged window out
  (`moveWindowToPointer`), as `split()` refuses a floating window and the target
  can float during the drag. A container chain is flattened where it is made, never
  by the render: by `detach` after a node leaves, and by `Tree.flattenChains` after
  a layout change that can make one (the stacked and tabbed toggles and a center
  drop that turn the split in a group of one into a group, a group mode turned off
  or on) and in `Tree.rehome` (forge-90vk).
- **Guardrail (blocking):** `no-restricted-syntax` in `eslint.config.js` fails on
  `removeChild`, `appendChild` or `insertBefore`, on a write to a node's
  `parentNode` / `childNodes` (or a `childNodes` slot, length or mutating method),
  and on `childNodes` held in a variable, where a mutating call would pass unseen,
  anywhere but `tree.js` (`tests/unit/eslint-rules/tree-links-in-tree-js.test.js`).
  A workspace node goes in and is reordered through `Tree.insertWorkspaceNode` and
  `Tree.sortWorkspaces`.
- **Guardrail (tests):** `Node.appendChild` / `insertBefore` log a `Forge: reparent`
  error for a node still in a container, which fails the unit test that does it
  (and the e2e log scan), then move it as before. The seeded property test
  (`tests/unit/tree/Tree-operations-property.test.js`) runs add, close, moves, swap,
  the split and layout commands, float, minimize, drops (onto tiles and floats) and
  monocle through the window manager with render stubbed, and fails on any
  `verifyIntegrity` violation or a window lost from the tree after any step; a
  known failure is tolerated only by its bead's entry, which must still be hit.
- **Guardrail (runtime):** `verifyIntegrity` reports `empty-con`, `con-chain` and
  `monitor-children`.
- **Gap:** `Tree.rehome` (re-homing onto another workspace's node) moves whole
  subtrees without a detach; it settles the shares where they land and flattens
  a chain it leaves, but nothing else of detach's rule. The
  lint sees an alias made by `=` only: one passed as an argument, destructured or
  picked by a ternary passes it.

### 13. Grab state spread over the window manager and the nodes
What Forge kept about a grab lived in window-manager fields (`grabOp`,
`_draggedNodeWindow`, `nodeWinAtPointer`, `_grabStartFrame`,
`_manualResizeEndWindow`, the render freeze), on the grabbed node (`grabMode`,
`initRect`, `pairInitRects`, `grabLaidOut`, `previewHint`, the `GRAB_TILE` mode)
and on its containers (`initRect`). Each way out of a grab cleared the ones its
author thought of: a stale op after a focus-lost end (forge-leqs, forge-62ja), a
window stranded mid-resize by another window's begin (forge-h6z9, forge-zr6f), a
container snapshot left after a reparent (forge-ue92), a freeze stranded or
lifted early (forge-ds8f, forge-09kp, forge-8g78), a drag a mode write took away
(forge-te9o, forge-j9fo), and a reload during a drag (forge-pqmm).

- **Mechanism:** one record, `WindowManager.grab` (`grab.js` `Grab`): a state
  (`IDLE`, `MOVE_TILE`, `MOVE_FLOAT`, `RESIZE`, `KEY_RESIZE`) and the fields of the
  grab in progress. Each event is a method that does its own work, and `release()`
  is the one way out, resetting every field. A dragged tile keeps `TILE` and is
  `tree.dragged`, and the render freeze is the `MOVE_TILE` state
  ([rendering.md](rendering.md#grabs--grabjs)).
- **Guardrail (blocking):** `no-restricted-syntax` in `eslint.config.js` fails on a
  write to a field of `grab` (`x.grab.f = …`, `grab.f = …`), to `dragged`, or to an
  `initRect` / `pairInitRects` outside `grab.js`, and on the fields the record
  replaced (`grabOp`, `grabMode`, `previewHint`, `GRAB_TILE`, `freezeRender`, …)
  anywhere (`tests/unit/eslint-rules/grab-record-owner.test.js`).
- **Guardrail (tests):** `tests/unit/grab/grab.test.js` names the state each
  event leads to from each state; seeded sessions
  (`tests/unit/window/WindowManager-grab-fuzz.test.js`) replay every event through
  the real handlers and check that, once Mutter lets go, no grab is held, the
  render is not frozen, no preview is left on screen and `move()` places every
  window.
- **Gap:** a write through `Object.assign` or an alias not named `grab` passes
  the lint. Escape is told from a drop by the frame alone, which a Wayland window
  Mutter must reconfigure to put back has not reached yet (forge-ceqh).

### 14. Shares settled piecemeal
A node's `percent` is its share of its split. Nine helpers each settled part of a
change to them (`fixShares`, `redistributeSiblingPercent`, `dropShare`, `takeShare`,
`insertChildPercent`, `takeContainerShare`, `resetSiblingPercent`, the resize's
`_normalizeSiblingPercents`, a `sharePending` flag), and which ran depended on the
path: a container moved whole from a workspace that does not tile kept a stale
share (forge-4bgx), a minimize the shell did not animate kept the window's share
(forge-svmh), the check counted a dragged tile's container as holding none
(forge-00rh), and a fuzz run left a tiled container without a share beside one
holding all of it (forge-c6zo).

- **Mechanism:** one rule and one normalizer
  ([architecture.md](architecture.md#the-tiling-tree)). `Tree.settle(container)`
  keeps the rule from the container up to its monitor; `detach`, `attach`,
  `rehome`, `resetShares` and `setShares` (a resize) settle what they touch,
  `Tree.setMode` sets a window's mode, and the render's `processFloats` settles
  every window's container once the modes are decided.
- **Guardrail (blocking):** `no-restricted-syntax` in `eslint.config.js` fails on a
  write to `percent`, `mode`, `float` or `tile`, and on `sharePending`, anywhere in
  the shell but `tree.js` (`tests/unit/eslint-rules/shares-in-tree-js.test.js`).
- **Guardrail (tests):** `verifyIntegrity`'s `share-sum` rule, which the seeded
  property test (`tests/unit/tree/Tree-operations-property.test.js`) checks after
  every step and mid-drag, and the e2e fuzzer's oracle after every step in a real
  shell.
- **Gap:** a share written through `Object.assign` or a computed key passes the
  lint. Shares that sum to within 1e-3 of 1 are left as a resize wrote them, so
  the rule allows that much; `computeSizes` scales them anyway.

### 15. Layout arithmetic inside the tree and the window manager
How many pixels each window gets was worked out where the tree walked its nodes
and the window manager handled a resize or a drag, between settings reads and
actor calls, so it was tested only by rendering a tree and pinning the pixels of
the cases someone thought of. Rounding there went wrong in cases nobody pinned:
a pointer on the far edge of a tile dropped nothing (forge-gnow), a keyboard
expand drove a share negative (forge-n25a), a resize moved an edge for no
change (forge-nz2z), equal tiles differed by several pixels (forge-oq4z).

- **Mechanism:** `arrange.js` is the arithmetic, numbers and rects in and out
  ([architecture.md](architecture.md#subsystems)): a split's `sizes`, a child's
  `splitSlot`, the gap `inset`, `applyMargins`, a group's `groupLayout` and
  `tabStrip`, a resize's `clampPairSize`, `sharesKeepingSiblings` and
  `pathMinSize`, a keyboard expand's `expandShares` and `ratioShares`, the drop `dropRegions` and `dropZone`, `alignToScale` and
  `centre`. The tree and the window manager gather what it reads (shares,
  minimum sizes, gaps, the rects at the start of a grab) and apply what it
  returns.
- **Guardrail (blocking):** `no-restricted-syntax` in `eslint.config.js` fails on
  an import in `arrange.js`, and on `Math.floor`, `round`, `ceil` or `trunc` in
  `tree.js` and `window.js` (`tests/unit/eslint-rules/shell-guards.test.js`).
- **Guardrail (tests):** seeded property tests in
  `tests/unit/extension/arrange.test.js` check each function over random input:
  sizes are whole pixels that sum to the container, honour minimums that fit and
  split equal shares within a pixel; slots tile their container; a gap inset
  stays inside its slot; a group's content and title bars stay inside it apart;
  a resize keeps the pair's total and minimums and never goes past the request
  or moves for no change; the drop zones partition the frame `[x, x + width)`.
  A check that still fails for an open bug is tolerated, on the cases that show
  it, under the bug's bead id (`TOLERATED`), and must keep failing there until
  the fix deletes the entry.
- **Gap:** arithmetic without a rounding (a sum of sizes, an offset) still
  passes the lint in the tree and the window manager; review catches that.

### 16. Title bar actors kept on tree nodes
Each node held its tab, each container its strip, and the strip also owned the
tabs on it: destroying a strip killed tabs that nodes still referred to, and a
node that moved kept a tab on another container's strip. Every path that took a
node out of its place repaired that in its own way, and each missed path was a
bug: a render throwing on a dead tab (forge-v2yz, forge-6asv, forge-gdsz,
forge-5r0j), a tab with two parents (forge-bomy), a strip left on screen
(forge-ogmd, forge-21xq, forge-tlhk, forge-ext/forge#548), a leaked tab
(forge-wrot), a window with no tab in the group it joined.

- **Mechanism:** `TitleBars` (`title-bars.js`, `Tree.titleBars`) has one strip
  per stacked or tabbed container, and the strip owns the tabs of the
  container's children. A tab is built on its strip, never moves to another and
  dies with it, so the tree changes without touching an actor.
  `TitleBars.reconcile(tree)` then drops the strips and tabs the tree no longer
  has, and `place()` builds the ones the layout placed.
- **Borders:** a window's focus and split borders have one owner the same way,
  `DecorationManager` (`bordersOf`, by window actor), which `updateBorderLayout`
  reconciles with the tree's windows (`dropBorders`).
- **Reconcile runs** in each layout (`Tree.processNode`) and in
  `updateDecorationLayout`, before its frozen return: a change to the tree must
  end in `renderTree` or `updateDecorationLayout`, or a tab stays on screen for
  a window that left. A render that a freeze stops at its idle calls it too.
- **Guardrail (blocking):** `no-restricted-syntax` in `eslint.config.js` fails
  outside `title-bars.js` on a `tab` or `decoration` member, on an actor from
  `tabOf` or `stripOf` stored on an object, and in `tree.js` on any actor but
  its scaffold `St.Bin`s; outside `decoration.js` on a `border` or `splitBorder`
  member (`tests/unit/eslint-rules/title-bars-owner.test.js`).
- **Guardrail (tests):** `WindowManager-titlebars-fuzz.test.js` runs seeded
  sessions and checks after every step that no actor in reach is destroyed, and
  after every render that each strip belongs to one container of the tree and
  shows only its children's tabs, and each border to a tracked window. The e2e
  fuzzer's `orphan-decoration` rule checks the same in a real shell.

## Cross-cutting guardrails

- **`tsc --checkJs` + `strictNullChecks`** (blocking) — null-safety on typed GNOME
  returns; catches class 1 at the type layer where the return is annotated. Needs
  the `@girs/*` ambient types (`types/ambient.d.ts`).
- **`tree.verifyIntegrity()`** (dev builds) — parent-ref / cycle / duplicate /
  empty-container / container-chain (`con-chain`: a container whose only child is a
  container, bar a stacked or tabbed group over a split) invariants after tree
  mutations, plus one `WORKSPACE` node per
  Mutter workspace in index order (`workspace-sync`), one `MONITOR` node per
  monitor on each (`monitor-children`), and the share rule in each split where
  windows tile (`share-sum`, [class 14](#14-shares-settled-piecemeal)); run inline on
  every dev render (log-and-continue), and by the e2e fuzzer's oracle after every step.
- **Seeded e2e fuzzer** (`tests/e2e/fuzz/`) — stateless step executor with an
  oracle bundle (liveness eval, `fuzzCheckInvariants`, log scan) after every step;
  ddmin shrinker for repros. Invariant list: `tests/e2e/README.md`.
- **Logged errors** — an error Forge catches and does not expect is logged with
  `logError(e, "Forge: <where>")`, which the shell prints as a CRITICAL. A unit
  test that leads to one fails (`tests/setup.js`; a test that logs on purpose takes
  them with `takeLoggedErrors()`), and the fuzzer's log scan reports any CRITICAL
  whose message starts `Forge: `. `Logger.error` is for conditions Forge handles
  (an unreadable config file) and is checked by neither.
- **Coverage ratchet** — see [tests/README.md](../../tests/README.md#coverage).
- **CSS property round-trip tests** (`tests/unit/css/roundtrip.test.js`) — seeded
  in-grammar stylesheets assert `stringify(parse(x))` is a fixed point.
- **Setting effects table** (`tests/unit/window/WindowManager-setting-effects.test.js`)
  — every key of the main GSettings schema has an entry in `SETTING_EFFECTS`
  (`window.js`), so a new setting can't be forgotten by the settings-changed handler
  ([architecture.md](architecture.md)).
- **Regression corpus** (`tests/regression/bug-*.test.js`) — one pinned test per
  historical defect.

## Adding a guardrail

When a *new* class emerges (two or more fixes sharing a shape), prefer the
cheapest blocking layer that can catch it: a `tsc` annotation, then a repo-local
ESLint rule (`eslint-rules/` + a test in `tests/unit/eslint-rules/`), then a
runtime invariant in `verifyIntegrity`/the fuzzer. Land new rules as `warn` while
burning down the existing violations, then promote them to `error`.

A `no-restricted-syntax` guard is a list of selectors and one entry in
`shellGuards` (`eslint.config.js`). Every config block that sets the rule builds
it with `restrictedSyntax({ exempt, extra })`: all the guards but the ones its
files are exempt from (the owner of a class: `tree.js`, `utils.js`, `grab.js`,
`rules.js`, and `compat.js` for the GNOME 51 API), plus selectors of its own. A
block that set the rule by hand would replace the earlier block's and drop any
guard it forgot, so don't. `tests/unit/eslint-rules/shell-guards.test.js` is the
matrix of which guard fires in which file; a new guard is a row there.
