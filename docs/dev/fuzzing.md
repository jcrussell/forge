# Fuzzing

The fuzzer (`tests/e2e/fuzz/`) runs *seeded random* sequences of actions against a real headless
shell, and after every step checks invariants that hold for *any* correct tree. It reaches
interleavings that nobody thought to write a test for.

It isn't part of `make e2e-test`. CI runs it every week with new seeds, once on two monitors
(`.github/workflows/fuzz-weekly.yml`). A failed run is a finding to file, and its repro is in the
run's uploaded results.

## Running it

```bash
make e2e-fuzz                             # one short session
make e2e-fuzz FORGE_FUZZ_SEED=12345       # another session
make e2e-fuzz FORGE_FUZZ_AUTOSPLIT=1      # deep nested trees; 0 keeps them flat

# A campaign: many long sessions, with every failure collected and summarized at the end
make e2e-fuzz FORGE_FUZZ_CONTINUE=1 FORGE_FUZZ_SHRINK=0 \
              FORGE_FUZZ_SESSIONS=10 FORGE_FUZZ_STEPS=1000
```

`tests/e2e/tests/test_fuzz.py` lists every setting and its default at the top. The variables that
`make e2e-test` takes, such as `GNOME_VERSION`, work here too.

Each session prints the shape of the largest tree it built (`maxDepth nodes cons fanout`), so you can
see whether it reached deep trees. Run both auto-split settings, because new windows otherwise append
flat.

Three settings aim the fuzzer at one kind of bug:

- **`FORGE_FUZZ_HAZARDS`** adds sequences that dispose of an actor right after the step that made or
  moved it, such as spawn then close.
- **`FORGE_FUZZ_EXT_CYCLE`** adds a step that disables Forge, fails if any of its decorations or
  borders is left on screen (`ext-disable-leak`), and enables it again.
- **`FORGE_FUZZ_DIFF`** runs one seed with auto-split on and replays it with auto-split off. Both must
  be clean and end with the same number of windows.

## From a failure to a fix

A failure is saved to `e2e-results/fuzz/repro-<seed>.json`, then shrunk to `repro-<seed>.min.json`
unless the shell died. CI doesn't shrink. To get a small repro from a CI failure,
rerun its seed with the other settings of the job that failed (`fuzz-weekly.yml`) and the same GNOME version:
the step count and the weights change what a seed generates. Or replay the uploaded repro as it is.

```bash
make e2e-fuzz FORGE_FUZZ_REPLAY=/app/e2e-results/fuzz/repro-5.min.json
```

The replay asserts that the recorded rule fails again. Use it to confirm an open bug and to check a fix
by hand.

Don't commit a repro. The shell isn't deterministic (launch races, Mutter's choice of focus on a
close), so a repro is best effort and would make a flaky test. Pin the fix with a unit test, a
regression test or a focused e2e test.

## How a step works

1. **Generate** (`actions.py`). A step is concrete, JSON-serializable data from a seeded
   `random.Random`: a tiling command, a toggle, a change of window state, a drag, a dialog, or opening
   and closing windows. The focused window is named by position (`leftmost`, …), so a replay targets the
   same one. Actions go through D-Bus, because synthetic keys set off Mutter's tile snapping.
2. **Settle** (`engine.py`). The engine waits until Forge has nothing pending, then forces a synchronous
   `tree.render()`. A command only *queues* a render, so reading at once would give the old rects.
3. **Check**. A liveness probe comes first, then the invariants below, then new lines in the shell's log:
   `JS ERROR`, finalized or disposed objects, criticals from Clutter, Gjs and St, and the errors Forge logs,
   whose messages start with `Forge: `. Except for Forge's own errors, a line whose stack trace has no Forge
   frame is ignored. A tree
   or geometry failure is read again after another settle, to drop transients. A log failure or a dead
   shell counts at once.
4. **Shrink** (`shrink.py`). ddmin replays each candidate several times and drops a chunk only if a
   majority still fail.

## Invariants

**The tree.** `bridge.fuzzCheckInvariants` applies the rules of `Tree.verifyIntegrity`, which its doc
comment lists. It also checks that each node has a known type and layout, that no window is finalized or
in the tree twice, and two rules about geometry:

- The tiled children of a split don't overlap.
- They cover the split (`split-not-filled`): end to end along its axis, and across the whole of the
  other.

Stacked and tabbed containers are skipped, because their children share a rect.

**The screen.** `bridge.fuzzFrameMismatch` compares with Mutter. Every tiled window on the active
workspace has its frame at its slot (`frame-off-slot`), and the slot is inside its monitor's work area
(`slot-off-work-area`). Moves land later, so a mismatch counts only after `FRAME_LAND_TIMEOUT`. Windows
with no exact target are skipped: minimized, fullscreen, maximized, fixed-size, held at a minimum
size larger than the slot, or, on Wayland before GNOME 49, behind a fullscreen window, where a window
stops resizing until it shows again. GNOME 45–49 don't report minimum sizes, so there any frame larger
than its slot is skipped.

**The decorations.** `bridge.fuzzOrphanActors` checks `global.window_group` (`orphan-decoration`): each
strip belongs to a container in the tree and holds only its children's tabs, and each border belongs to
a window the tree tracks.

**Focus and grabs.** The window Mutter has focused is the one shown by every stacked or tabbed group around it
(`focus-mismatch`), and no drop preview is left outside a grab (`grab-preview-leak`).

### Not invariants

Don't add these. The code contradicts them:

- **Every container's shares sum to 1.** They do only in a split where windows tile
  ([architecture.md](architecture.md#shares)), and the children of an even split have none.
- **No container without a tiled child.** `Tree.detach` removes a container with no children, but one
  whose windows all float or are minimized stays.
- **No container with a single window.** Only a container whose lone child is a container is flattened.
- **No container whose lone child is a container.** A stacked or tabbed group over a split is kept.
