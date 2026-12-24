# E2E tests

The e2e suite runs pytest against a real GNOME Shell in a self-contained Fedora
container: systemd as PID 1, then `start-user-session.sh` starts D-Bus and the shell
(headless Wayland, or X11 on Xvfb for Fedora 39–42; from 43 the shell has no X11).
Tests read state and invoke Forge actions through D-Bus `Shell.Eval`
(`framework/bridge.js`), and send input through Clutter virtual devices or xdotool.
`framework/` and `apps/` hold the helpers; each module's docstring says what it is
for.

The lanes and their GNOME versions are in [`gnome-versions.json`](gnome-versions.json);
CI runs the whole suite on every `supported_fedora` entry on Wayland, on the `x11_fedora`
ones on X11 too, and the two-monitor tests on the `two_monitors_fedora` ones.

```bash
make e2e-test                    # default lane (GNOME 48 / Fedora 42)
make e2e-test GNOME_VERSION=50   # one version
make e2e-test SESSION=x11        # X11 instead of Wayland (GNOME 45–48)
make e2e-test-all                # every supported version
make e2e-debug                   # shell inside the container
```

The Makefile has the rest (lanes, fuzzing, recording); results land in
`e2e-results/`, mounted in the container as `/app/e2e-results`.
`make e2e-test-record` writes a screencast to `e2e-results/recording.webm`. It
defaults to GNOME 50, the only lane where the default capture route finalizes a
file; on GNOME 49 use the ScreenCast fallback route:
`make e2e-test-record GNOME_VERSION=49 FORGE_E2E_RECORD_ROUTE=B`.

## What belongs here

Only what depends on the shell: Mutter's signals and their order, frames that land later or
not at all, real grabs, focus and stacking, GTK clients, stylesheets, sessions. What Forge
decides by itself (which slot, which share, which window is next, what a command does) is a
unit test: `tests/unit/layouts/` drives whole layouts through the real commands in
milliseconds, where a window here costs a second.

- Add a step to an existing workflow before adding a test, and use its windows.
- A CI job has about 15 minutes. If a lane goes over, move what a unit test can check, then
  combine, and only then cut. Whoever cuts a check updates
  [What the suite leaves out](#what-the-suite-leaves-out).

## Lanes: atomic and workflow

The suite has two coexisting lanes:

- **Atomic tests** (`test_<feature>.py`) — one behavior per test. The pinpoint
  regression net; a failure names the exact behavior. A test that asks for plain windows
  gets those the last one left, moved back to a plain row (`clean_workspace`), and new ones
  after a failure.
- **Workflow tests** (`test_workflow_<area>.py`, marked `@pytest.mark.workflow`) — one
  small window set driven through many sequenced operations (tile → relayout → resize →
  close → reopen → …). They amortize the per-window launch and settle cost across many
  assertions and exercise realistic state transitions the atomic tests never cover.

Both lanes run on every `make e2e-test`, with **workflows ordered first** (a stable sort
in `pytest_collection_modifyitems`) so an obviously-broken build fails on the cheap lane
before paying for atomic launches. Select a lane explicitly:

```bash
make e2e-test-fast                 # only the workflow lane (fast inner loop)
# inside the container / pytest:
pytest -m workflow                 # workflow lane only
pytest -m "not workflow"           # atomic lane only
```

Workflows are not a superset of the atomic tests — bug-specific regressions, dialogs,
multi-monitor, config-reload, maximize-compat, drag-drop and settings edge cases stay
atomic-only, so the atomic lane must keep running by default.

### Authoring a workflow

- Launch the window set once (reuse `two_windows`/`three_windows`/`launch_window`), then
  sequence operations; wrap each in `with step(shell_proxy, "label"):` from
  `framework/workflow.py`. `step()` labels the screencast (when recording) and annotates
  any failure with the step name without disturbing pytest's assert introspection. Use it
  for assertion-only / raw `invoke_forge_action` steps — bare `input_sim.*` calls already
  self-label on the recording lane.
- **End every state-changing step in a `wait_for_*`** on its own post-condition — there is
  no flake-rerun plugin, so this polling is the only stability mechanism, and longer
  sequences multiply the gates. Forge applies most changes on a later main-loop turn (a
  200ms window-create wait, the 220ms focus finish, idle renders):
  `shell_proxy.wait_for_forge_settled()` waits until it has nothing pending, and the
  window fixtures and `restore_settings` writes already end with it. It covers Forge's
  side only: for geometry, `shell_proxy.wait_for_layout_landed()` also waits for its
  moves to land.
- For focus-dependent steps use `invoke_forge_action(..., focus_window=...)` (and
  `also_activate=True` for async-finalized actions like keyboard resize). Positional hints
  cannot disambiguate STACKED/TABBED children (shared rect) — target those via focus
  actions and assert on layout/path. With two same-class windows, read geometry via
  position-sorted rects, not class-based `WindowHelper` asserts.
- Keep each workflow self-contained (end in a clean tiled state); use `restore_settings`
  for any GSetting change.

## What the suite leaves out

The suite fits a CI job because it does not check everything it could in a real shell. What
that costs was measured on 2026-12-23, on the `lib/` of 2853b11b (GNOME 48, 51 and 48 on X11;
the ranges are over the three):

| | Cases | Minutes | Statements run | Branches run | Random breaks caught |
| --- | --- | --- | --- | --- | --- |
| The suite before this one | 185 | 8.3–9.4 | 73–74 % | 61–62 % | not measured |
| Everything written for the real shell | 614 | 36–40 | 84–85 % | 76–77 % | 28 of 40 |
| **This suite** | 307 | 13–15 | 80–81 % | 70–71 % | 23 of 40 |
| This suite and the unit tests | | | 97 % | | 35 of 40 |

The minutes are those of the tests alone, with coverage on and three lanes at a time on one
machine. The breaks are random changes to statements that a test runs, and a suite catches
one if it then fails. The unit tests catch the five that this suite misses and the 614 cases
catch, so no break is lost. The five left are missed by the 614 cases as well.

Of the 614 cases, about 250 went to unit tests, which run on mocks: a wrong idea of Mutter
in a mock now shows only where a test here uses the same mechanism. These were cut, and
nothing checks them:

- One of tabbed and stacked, where a test ran for both: the tests alternate between the two.
  Most of the code is shared, their title bars are not.
- The pointer that follows the focus, with animations off.
- Scale 100 % in `test_monitors_scale.py` (every other test runs at 100 %).
- A tabbed group in a stacked one, where a stacked one in a tabbed one is left.

`make e2e-coverage` prints what a run reaches, per file, and the functions no test enters.
Compare before and after when you move or cut tests. A line that runs is not yet checked:
break the behavior and see something fail before you delete its test.

## Pointer grabs: real and simulated

A test can drive a drag or an edge resize in two ways. They cover different things:

- **Real grabs** (`framework/pointer_grab.py`, marker `pointer`) hold Super and press a
  button with Clutter's virtual devices, on X11 and Wayland alike, and Mutter does the
  rest: which window it grabs and focuses, `grab-op-begin`, moving the window, the app's
  resizes and their timing, Escape, `grab-op-end`. Use them for how a drag or a resize
  behaves. Each takes about a second.

  ```python
  with pointer_grab(shell_proxy, window, "right") as pointer:  # or "left", "move"
      pointer.move_by(90)
  shell_proxy.wait_for_layout_landed()
  ```

  Not covered: a drag that starts on the app's own titlebar or edge, touch, the top and
  bottom edges, and the fuzzer.
- **Simulated grabs** (`bridge.fuzzDrag`, `fuzzDragPath`) call Forge's grab handlers
  directly with a patched pointer and focus. One step is one `Eval`, so a fuzz session can
  replay it. They cover Forge's drop and preview logic in long random sequences, not
  whether Mutter's signals ever lead there. `test_drag_smoke.py` checks that they still
  drop.

## Tests of open bugs

A test that shows a bug nobody has fixed yet has a line in
[`framework/known_bugs.py`](framework/known_bugs.py): its bead, and the sessions that have
the bug. It then runs as a strict expected failure, so the fix has to remove the line. Keep
such a test to the bug alone: as a step of a workflow it would hide the steps after it.

## Fuzzing

The atomic and workflow lanes only exercise sequences a human wrote. The **fuzzer**
(`tests/e2e/fuzz/`) instead generates *seeded random* action sequences against the real
headless shell and, after every step, checks invariants that must hold for *any* correct
tree. It explores the unanticipated interleavings hand-written tests miss.

```bash
make e2e-fuzz                                   # default: 1 session, 30 steps, seed 1
make e2e-fuzz FORGE_FUZZ_SESSIONS=2 FORGE_FUZZ_STEPS=40
make e2e-fuzz FORGE_FUZZ_SEED=12345             # reproduce a specific session
# Campaign: many large sessions, don't abort on the first crash — collect every
# repro and fail once at the end with a summary (good for unattended sweeps).
make e2e-fuzz FORGE_FUZZ_CONTINUE=1 FORGE_FUZZ_SHRINK=0 \
              FORGE_FUZZ_SESSIONS=10 FORGE_FUZZ_STEPS=1000
# New windows append flat by default; auto-split builds deep nested trees. Run both:
make e2e-fuzz FORGE_FUZZ_AUTOSPLIT=1     # ON  — deep nested trees
make e2e-fuzz FORGE_FUZZ_AUTOSPLIT=0     # OFF — flat fan (the historical default)
```

Each session prints its peak achieved shape — `maxDepth nodes cons fanout` — so you can see
whether a run actually built deep trees (the ON band should show clearly higher `maxDepth`).
`FORGE_FUZZ_WINDOWS` (default 4) sets the initial window count.

```bash
make e2e-fuzz FORGE_FUZZ_HAZARDS=3       # bias toward disposal/ordering hazard sequences
make e2e-fuzz FORGE_FUZZ_DIFF=1          # also run the auto-split ON/OFF differential
make e2e-fuzz FORGE_FUZZ_EXT_CYCLE=2     # mix in disable + re-enable of Forge
```

`FORGE_FUZZ_HAZARDS` (default 0, off) is the generator weight for hazard sequences: a
dispose or workspace switch placed right after the step that created or moved the actor
(spawn then close, drag then close, a tiling action then a switch). `FORGE_FUZZ_DIFF=1`
enables `test_fuzz_autosplit_differential`, which runs one seed with auto-split on, replays
the same steps with it off, and asserts both are clean and end with the same window count.
`FORGE_FUZZ_EXT_CYCLE` (default 0, off) is the weight of the `ext_cycle` step: it disables
Forge through `Main.extensionManager`, fails the session (`ext-disable-leak`) if any Forge
decoration or border is still in `global.window_group`, re-enables Forge and runs the normal
oracle on the rebuilt tree.

It is **opt-in**: marked `fuzz` and excluded from `make e2e-test` (run-tests.sh adds
`-m "not fuzz"` by default). CI runs it every week with new seeds on the oldest, the
default and the newest supported Fedora, and once on two monitors
(`.github/workflows/fuzz-weekly.yml`); a failed run is a finding to file, and its repro is
in the run's uploaded results. CI does not shrink it: rerun its seed locally to get a
minimal repro.

**How it works**

1. **Generate** — `fuzz/actions.py` emits fully-concrete, JSON-serializable steps from a
   seeded `random.Random`. Tiling commands (focus/move/swap/split/layout/resize/snap/gap/
   float) at high weight, **workspace/global toggles** (tile-whole-workspace, monocle, global
   tiling-mode on/off),
   **window-state** ops (minimize/unminimize, fullscreen/unfullscreen, maximize/unmaximize,
   stick/unstick: raw Meta.Window state that leaves/rejoins the tile tree or pins a window to
   every workspace), **misc command toggles** (show-tab-decoration, float-by-
   class, config-reload), **drag-drop tile** (drag a window onto a zone of another — the only path
   keybindings can't reach), **dialogs** (open or close the modal dialog of an open window),
   and **lifecycle chaos** (spawn/close/workspace-switch) at low weight.
   Spawns draw from `APP_PALETTE` (`framework/constants.py`): two plain tiled classes, a
   window with a modal dialog, a window with a minimum size wider than a half-screen tile,
   and a fixed-size window.
   Actions carry a positional focus hint (`leftmost`/…) so a step targets the same window
   on replay. Dispatch is D-Bus (`invoke_forge_action`), which avoids Mutter's
   tile-snap latch on synthetic keys.
2. **Settle** — after each step the engine first waits for Forge's async work to
   drain (`shell_proxy.wait_for_forge_settled` / `bridge.pendingWork`: its pending
   idle renders and one-shot timers — Move/SnapLayoutMove finalize ~220ms
   later), then forces a **synchronous** `tree.render()`
   (`bridge.fuzzRenderNow`). `command()` only *queues* an idle render, so a naive read
   reads the rects from before the render; draining + the forced render is the positive settle.
3. **Oracle** (`bridge.fuzzCheckInvariants` + log scan) — liveness probe, then the
   **sound** rule set, then a scan of the live `/tmp/gnome-shell.log` for new
   `JS ERROR` / finalized-object lines and for the errors Forge logs with `logError`
   (the shell prints them as `GNOME Shell-CRITICAL **: <time>: Forge: …`, so Forge's
   messages start with `Forge: `). A re-readable structure/geometry hit is re-checked
   once after an extra settle to drop transients; a log/dead-shell hit is **authoritative**
   on first sight (the log offset has already advanced, so it cannot be re-read).
4. **Repro + shrink** — a failure is saved to `e2e-results/fuzz/repro-<seed>.json`, then
   ddmin-minimised (`fuzz/shrink.py`) to `…min.json`. Because the shell is **not
   bit-deterministic** (launch races, Mutter re-focus on close), each shrink candidate is
   replayed **K times** (`reproduces`); a chunk is dropped only if a **majority** of K still
   reproduce, and the final minimal sequence is re-validated. Repros are therefore
   **best-effort**, not guaranteed bit-reproducible.

**Sound invariants checked** — parent-ref consistency, true cycle detection (visited-set,
not a depth heuristic), nodeType + layout domain, no empty CON, no CON wrapping a single
CON, WINDOW nodes are leaves, no two WINDOW nodes share a `Meta.Window`, and tiled-sibling
non-overlap under HSPLIT/VSPLIT. The overlap set comes from the shell's own
`getTiledChildren` (an all-floated CON keeps a stale rect and is correctly excluded);
STACKED/TABBED are skipped (their children share a rect by design). A split's tiled
children also cover it (`split-not-filled`): they sit end to end along the split axis from
the container's origin, span the other axis and reach its far edge. `processSplit` lays
slots out this way, so the rule guards that code against a regression rather than finding
bugs in today's layouts. The oracle also runs the tree's own `Tree.verifyIntegrity` and
reports the rules the walk does not check itself: the share rule in each split where
windows tile (`share-sum`), a node reached twice (`duplicate-node`), one `WORKSPACE` node per
workspace in index order (`workspace-sync`) and one `MONITOR` node per monitor on each
(`monitor-children`).

The tree's rects are then checked against the compositor (`bridge.fuzzFrameMismatch`):
every window Forge tiles on the active workspace has its Mutter frame at the slot the
render laid out (`frame-off-slot`), and that slot is inside the work area of the monitor
the window is on (`slot-off-work-area`). A move lands on a later compositor turn, so a
mismatch counts only once it has lasted `FRAME_LAND_TIMEOUT`; while Forge has work pending
the probe reports only that it is busy, and the engine reads again. Windows with no exact target
are skipped: minimized, fullscreen, maximized, fixed-size, one held at a minimum size
larger than its slot, and, on Wayland before GNOME 49, one behind a fullscreen window,
which stops resizing until it shows again. Together the three rules mean the tiles fill
the work area without overlapping, on screen and not just in the tree.

Beyond the tree,
`orphan-decoration` (`bridge.fuzzOrphanActors`) checks the actors Forge parents straight
into `global.window_group`: every title bar strip must be the strip (`titleBars.stripOf`) of
a stacked or tabbed container still in the tree and hold only its children's tabs, and every
focus/split border must be a border (`decorationManager.bordersOf`) of a window the tree
still tracks.

**Deliberately NOT invariants** — do not re-add these; the code contradicts them:

- *child percents sum to 1.0* everywhere — the share rule holds only in a split where
  windows tile (`share-sum` checks it there): a stacked/tabbed group's children, and every
  window where nothing tiles, keep their shares for later, and the children of a split may
  all have none (an even split).
- *no CON with 0 tiled children* — `Tree.detach` removes a CON left with no children, so an
  all-floated/minimized CON legitimately survives.
- *no single-WINDOW-child CON* — the flatten (`Tree._collapse`) only flattens a CON whose lone
  child is a CON.
- *no CON whose lone child is a CON* without exception — the flatten keeps a stacked/tabbed
  group whose lone child is a split (forge-in5v), so `con-single-con-child` skips that shape.

**Replaying a fuzz bug** — point the replay test at the saved repro:

```bash
make e2e-fuzz FORGE_FUZZ_REPLAY=/app/e2e-results/fuzz/repro-5.min.json
```

`test_fuzz_replay` replays the saved step list and asserts the recorded rule reproduces.
Use it to confirm an open bug and to check a fix by hand. Repros stay local (they are
best-effort, so a committed one would be a flaky test). Pin the fix with a deterministic
test instead: a unit test, a `tests/regression/bug-*.test.js`, or a focused e2e test.

## Adding a New GNOME Version

All of these move together:

1. Add the Fedora-to-GNOME mapping in `gnome-versions.json` (`fedora_to_gnome`).
   `run-tests.sh` fails any lane whose running shell major differs from this entry.
2. Add the Fedora version to `supported_fedora` if it should run in CI
3. Add the GNOME-to-Fedora mapping in the Makefile's `ifdef GNOME_VERSION` block
4. Update `SUPPORTED_FEDORA_VERSIONS` in the Makefile if added to CI
5. Add the new shell major to `metadata.json`'s `shell-version` array — without it the
   extension refuses to load on that shell
6. Update the Fedora-to-GNOME comment blocks, which are duplicated in four files:
   `Makefile`, `docker/Dockerfile.e2e`, `docker/docker-compose.e2e.yml` and
   `.github/workflows/e2e-testing.yml`
7. Update the `e2e-versions` help text in the Makefile
8. If the *default* lane moves, change it in all three places at once: `FEDORA_VERSION`
   in the Makefile, `ARG FEDORA_VERSION` in `docker/Dockerfile.e2e`, and the
   `${FEDORA_VERSION:-NN}` defaults in `docker/docker-compose.e2e.yml`

## Formatting

Python here is formatted and linted with ruff (`ruff.toml`); install it with
`pip install -r tests/e2e/requirements.txt`. `make check` and the pre-commit hook
run it.

## Known gaps

- **`--dispatch-mode keybinding` is not green.** `input_sim` calls Forge's actions
  through D-Bus (`dbus`, the default) or presses their shortcuts (`keybinding`, set with
  `DISPATCH_MODE` for `run-tests.sh`). Mutter tile-snaps the focused window at the keypress,
  and that carries over into the next test, so CI does not run the second way. That each
  shortcut reaches its command is what `test_commands_shortcuts.py` checks.

The containerized GNOME Shell testing approach, Dockerfile setup (Fedora base image, `gnomeshell` user, systemd configuration, `systemd-logind` override), and `set-env.sh` script are derived from [gnome-shell-pod](https://github.com/Schneegans/gnome-shell-pod) by Simon Schneegans, licensed under the MIT License.
