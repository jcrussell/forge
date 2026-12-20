# Unit tests

Vitest, with GNOME APIs mocked in `tests/mocks/` and installed globally by
`tests/setup.js`. `npm test` runs the suite and `npm run test:coverage` adds coverage;
`make unit-test-docker` runs it in the canonical container. Tests live in
`tests/unit/<module>/`, `tests/integration/` and `tests/regression/`, as `*.test.js`.

## Writing a test that can fail

Drive the real code in `lib/`, built through the fixtures in
`tests/mocks/helpers/` (`createWindowManagerFixture`, `createMockWindow`, …). A test
that reimplements the logic, or asserts on a mock it configured itself, stays green
when the code breaks. Check that yours fails without your change.

For a layout, use `LayoutScreen` (`tests/mocks/helpers/layoutScreen.js`): it opens, moves and
closes windows through Forge's own handlers and commands, and compares every frame with a
layout written as text (`H[A V[B C]:2]`). See `tests/unit/layouts/`.

Extend a mock only as far as a test needs it, and make it behave like the real API:
a mock that is more forgiving than Mutter hides bugs.

A mock of a GObject has only the signals `tests/mocks/helpers/shellSignals.js`
lists for its kind, plus those its class is registered with
(`GObject.registerClass`'s `Signals`): `connect`, `connectObject` and `emit` throw
for any other name, as GJS does. Add a signal to the list when the code starts
using it.

The e2e test `tests/e2e/tests/test_mock_contract.py` looks up every member and
signal the mocks define on the real object, on each GNOME version. It reads them
from `tests/e2e/framework/mock-contract.json`, which `make e2e-contract` writes
from the mocks (`make e2e-build` runs it; the file is not committed). After
adding a member to a mock or a signal to the list, run the contract test
(`make e2e-test`, or `make e2e-test-all` for every version).

A member that only some GNOME versions have, or a helper the shell does not have
at all, is listed in `tests/mocks/helpers/shellContract.js`.

A test fails when the code it ran called `logError` (GJS's, which prints the error
with its stack as a CRITICAL in the shell's log, where the e2e fuzz fails on it):
`tests/setup.js` installs a recorder and checks it after each test. A test that
makes Forge log on purpose takes the errors with `takeLoggedErrors()`
(`tests/mocks/helpers/logError.js`) and checks them. `Logger.error` is not
checked: it reports a condition Forge handles, such as an unreadable config file,
and prints nothing in a release build.

## Version-gated behavior

The suite runs as GNOME 47 (`PACKAGE_VERSION` in `tests/setup.js`), so `Compat`
shims take their 47 branch, and a test of an API GNOME 47 lacks exercises code that
never runs there.

- **One version-specific assertion:** `vi.resetModules()`, `vi.doMock` the
  `resource:///org/gnome/shell/misc/config.js` module with the version, dynamically
  `import()` the module under test, and `vi.doUnmock` + `vi.resetModules()` in
  `finally` (see the GNOME 51 case in `tests/unit/tree/Tree-layout.test.js`).
- **A whole file that needs a newer API** (e.g. window minimum sizes, Mutter 50+):
  a file-level `vi.mock("resource:///org/gnome/shell/misc/config.js", () => ({
  PACKAGE_VERSION: "50.0" }))` (see `tests/regression/bug-s6g-minsize-redistribution.test.js`).

## Coverage

`vitest.config.js` sets the coverage floors (raise them, never lower them). It
measures `lib/` and `extension.js` and excludes only the GTK4 prefs window
(`prefs.js` and `lib/prefs/`, apart from the pure helper `keyboard-accel.js`).
Besides the global floor, `extension.js`, the cheatsheet, the quick-settings
indicator and the extension's theme manager each have their own floor, so a lost
test there fails even when the global number barely moves.
