# Testing

Unit tests run Forge's code against mocked GNOME APIs, in milliseconds. E2e tests run it in a real
GNOME Shell in a container, where a window costs a second. [The fuzzer](fuzzing.md) runs random
actions in the same container. [CONTRIBUTING.md](../../CONTRIBUTING.md#test) has the commands, and
[tests/e2e/README.md](../../tests/e2e/README.md) says how to run the container.

## Unit or e2e

**What Forge decides by itself is a unit test**: which slot, which share, which window is next, what
a command does.

**What depends on the shell is an e2e test**: Mutter's signals and their order, frames that land
later or not at all, real grabs, focus and stacking, GTK clients, stylesheets, sessions.

Whichever you write, check that it fails without your change.

## Unit tests

Drive the real code in `lib/`, built through the fixtures in `tests/mocks/helpers/`
(`createWindowManagerFixture`, `createMockWindow`, …). A test that reimplements the logic, or
asserts on a mock it configured itself, stays green when the code breaks.

For a layout, use `LayoutScreen` (`tests/mocks/helpers/layoutScreen.js`). It opens, moves and closes
windows through Forge's own handlers and commands, and compares every frame with a layout written
as text (`H[A V[B C]:2]`). `tests/unit/layouts/` has examples.

A regression test for one bug goes in `tests/regression/`.

### Mocks

A mock that is more forgiving than Mutter hides bugs. Extend one only as far as a test needs, and
make it behave like the real API.

- **Signals.** A mock of a GObject has only the signals `tests/mocks/helpers/shellSignals.js` lists
  for its kind, plus those its class is registered with. `connect`, `connectObject` and `emit` throw
  for any other name, as GJS does. Add a signal to the list when the code starts using it.
- **Shell objects.** `tests/setup.js` installs no ambient ones. A test that needs
  `global.window_group`, `global.stage` or the overview builds a fixture (`installGnomeGlobals`),
  which removes them at cleanup.
- **The mock contract.** The e2e test `test_mock_contract.py` looks up every member and signal the
  mocks define on the real object, on each GNOME version. After adding one, run it with
  `make e2e-test`, or `make e2e-test-all` for every version.
- **Version ranges.** A member that only some GNOME versions have, or a helper the shell doesn't have
  at all, is listed in `tests/mocks/helpers/shellContract.js`. The contract test fails on a member
  that is present outside its range or missing inside it.

### Logged errors

A test fails when the code it ran called GJS's `logError`, which prints a CRITICAL in a real shell.
A test that makes Forge log on purpose takes the errors with `takeLoggedErrors()`
(`tests/mocks/helpers/logError.js`) and checks them. `Logger.error` isn't checked: it reports a
condition Forge handles, such as an unreadable config file, and prints nothing in a release build.

### Version-gated behavior

The suite runs as GNOME 47 (`PACKAGE_VERSION` in `tests/setup.js`), so the `Compat` shims take their
47 branch. A test of an API that GNOME 47 lacks has to change the version:

- **For one assertion:** `vi.resetModules()`, `vi.doMock` the
  `resource:///org/gnome/shell/misc/config.js` module with the version, `import()` the module under
  test, then `vi.doUnmock` and `vi.resetModules()` in `finally`. See the GNOME 51 case in
  `tests/unit/tree/Tree-layout.test.js`.
- **For a whole file:** a file-level `vi.mock` of the same module. See
  `tests/regression/bug-s6g-minsize-redistribution.test.js`.

### Coverage

`vitest.config.js` sets the coverage floors. Raise them, never lower them. The GTK4 prefs window is
excluded. A few modules have a floor of their own, so a test lost there fails even when the global
number barely moves.

## E2e tests

There are two kinds, and every run includes both:

- **Atomic tests** (`test_<feature>.py`) check one behavior each, so a failure names it. A test that
  asks for plain windows gets those the last one left, moved back to a plain row
  (`clean_workspace`), or new ones after a failure.
- **Workflow tests** (`test_workflow_<area>.py`, marked `workflow`) drive one small set of windows
  through many operations. They spread the cost of launching windows over many assertions and reach
  states the atomic tests don't. They run first, so a broken build fails early.

A CI job has about 15 minutes. Add a step to an existing workflow before you add a test. If a job
goes over, move what a unit test can check, then combine, and only then cut.

### Waiting

**End every step that changes state by waiting for its own result** (`wait_for_*`). Nothing reruns a
flaky test, so polling is the only thing that makes the suite stable.

Forge applies most changes on a later turn of the main loop:

- `shell_proxy.wait_for_forge_settled()` waits until Forge has nothing pending. The window fixtures
  and `restore_settings` writes already end with it.
- `shell_proxy.wait_for_layout_landed()` also waits for the windows to reach their places. Use it
  before reading geometry.

### Writing a workflow

- Launch the windows once (`two_windows`, `three_windows`, `launch_window`), and end in a clean, tiled
  state. Change settings through `restore_settings`.
- Wrap a step in `with step(shell_proxy, "label"):` (`framework/workflow.py`). A failure then names the
  step, and a recording shows it. `input_sim` calls label themselves.
- Where focus matters, pass `focus_window=` to `invoke_forge_action`, and `also_activate=True` for
  actions that finish later, such as a keyboard resize.
- Position hints can't tell the children of a stacked or tabbed container apart, because they share a
  rect. Target those with focus actions, and assert on the layout.
- When two windows have the same class, read geometry from rects sorted by position, not by class.

### Pointer grabs

There are two ways to drive a drag or an edge resize, and they cover different things.

**Real grabs** (`framework/pointer_grab.py`) hold Super and press a button on one of Clutter's virtual
devices. Mutter does the rest: which window it grabs and focuses, the grab signals, the app's
resizes and their timing, Escape. Use them for how a drag or a resize behaves. They don't cover a
drag from the app's own title bar or edge, or touch.

```python
with pointer_grab(shell_proxy, window, "right") as pointer:  # or "move", another edge, a corner
    pointer.move_by(90)
shell_proxy.wait_for_layout_landed()
```

**Simulated grabs** (`bridge.fuzzDrag`, `fuzzDragPath`) call Forge's grab handlers directly with a
patched pointer and focus. The fuzzer uses them because it can replay them. They cover Forge's drop
and preview logic, not whether Mutter's signals ever lead there.

### Tests of open bugs

A test that shows an unfixed bug has a line in `framework/known_bugs.py` with its bead and the
sessions that have the bug. It then runs as a strict expected failure, so the fix has to remove the
line. Keep such a test to the bug alone: in a workflow it would hide the steps after it.

### What the suite leaves out

The suite has to fit a CI job, so nothing in a real shell checks these:

- One of tabbed and stacked, where a behavior applies to both. The tests alternate between them. Most
  of the code is shared, but their title bars are not.
- The pointer following the focus with animations off.
- Scale 100% in `test_monitors_scale.py`. Every other test runs at 100%.
- A tabbed group inside a stacked one. The reverse is tested.

Unit tests cover much of what Forge decides, but they run on mocks. A wrong idea of Mutter in a mock
shows only where an e2e test uses the same mechanism.

Before you cut or move a test, compare `make e2e-coverage` before and after. It prints what a run
reaches per file, and the functions no test enters. A line that runs isn't necessarily checked, so
also break the behavior and see something fail. Then update this list.
