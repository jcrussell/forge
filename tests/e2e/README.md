# Running the e2e tests

The suite runs pytest against a real GNOME Shell in a Fedora container.
[Testing](../../docs/dev/testing.md#e2e-tests) says what belongs here and how to write a test, and
[Fuzzing](../../docs/dev/fuzzing.md) covers the fuzzer.

```bash
make e2e-test                      # default version, headless Wayland
make e2e-test GNOME_VERSION=50     # one version
make e2e-test SESSION=x11          # on X11 (GNOME 45–48)
make e2e-test PYTEST_MARKER=workflow   # only the tests with a marker
make e2e-test MULTIMONITOR=1 PYTEST_MARKER=multimonitor   # the two-monitor tests, as CI runs them
make e2e-test-all                  # every supported version
make e2e-debug                     # a shell inside the container
```

Results land in `e2e-results/`, which the container mounts as `/app/e2e-results`.

[`gnome-versions.json`](gnome-versions.json) maps Fedora releases to GNOME versions and says which ones
CI runs on Wayland, on X11 and with two monitors.

## How it works

systemd is PID 1 in the container, and `start-user-session.sh` starts D-Bus and the shell. Tests read
state and call Forge's actions through D-Bus `Shell.Eval` (`framework/bridge.js`), and send input through
Clutter's virtual devices or xdotool.

`input_sim` calls Forge's actions over D-Bus. With `DISPATCH_MODE=keybinding` for `run-tests.sh` it
presses their shortcuts instead, which doesn't pass: Mutter snaps the focused window at the keypress, and
that carries over into the next test. `test_commands_shortcuts.py` checks that each shortcut reaches its
command.

## Recording

`make e2e-test-record` writes a screencast to `e2e-results/recording.webm`. It defaults to GNOME 50, the
only version where the default capture route finalizes a file. On GNOME 49 use the other route:

```bash
make e2e-test-record GNOME_VERSION=49 FORGE_E2E_RECORD_ROUTE=B
```

## Formatting

Python here is formatted and linted with ruff (`ruff.toml`). Install it with
`pip install -r tests/e2e/requirements.txt`. `make check` and the pre-commit hook run it.

## Credits

The container approach, the Dockerfile setup (Fedora base image, `gnomeshell` user, systemd configuration,
`systemd-logind` override) and `set-env.sh` are derived from
[gnome-shell-pod](https://github.com/Schneegans/gnome-shell-pod) by Simon Schneegans, licensed under the
MIT License.
