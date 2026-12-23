"""
Pytest fixtures for Forge E2E tests.

Provides fixtures for shell proxy, input simulator, window helper,
and other testing utilities.
"""

import os
import re
import subprocess
import sys
import time
import uuid
import warnings
from pathlib import Path
from typing import Generator, Optional

import pytest
from framework import coverage
from framework.constants import (
    APP_PALETTE,
    DEFAULT_TEST_APP,
    FORGE_UUID,
    IS_WAYLAND,
    TEST_APP_PATH,
    Timeout,
    Timing,
)
from framework.gsettings import ForgeSettings
from framework.input_simulator import InputSimulator
from framework.known_bugs import known_bug
from framework.screenshot import ScreenshotCapture
from framework.shell_proxy import ShellProxy
from framework.wait import WaitTimeoutError, wait_for, wait_for_window_count
from framework.window_helper import WindowHelper, drain_all_windows

# GTK asks a desktop portal at startup, which the container does not have: on GNOME 51
# it waits for one and the first windows open half a minute late.
os.environ.setdefault("GDK_DEBUG", "no-portals")
# The first draw with a GL renderer takes a tenth of a second per window, a second for the
# first one. Forge does not care how an app draws.
os.environ.setdefault("GSK_RENDERER", "cairo")

# Test configuration
# Honour FORGE_E2E_RESULTS_DIR so the docker runner can pin diagnostics to the
# bind-mounted artifact dir; otherwise default to a stable path next to this
# file so local runs do not depend on pytest's working directory.
E2E_RESULTS_DIR = Path(
    os.environ.get("FORGE_E2E_RESULTS_DIR") or (Path(__file__).resolve().parent / "e2e-results")
)
SCREENSHOT_DIR = E2E_RESULTS_DIR / "screenshots"


def pytest_addoption(parser):
    """Register the --dispatch-mode CLI option for InputSimulator.

    Controls whether high-level input_sim methods (toggle_float, toggle_layout,
    focus_*, swap_*, move_*, split_*) route via D-Bus invoke_forge_action
    ("dbus") or via Clutter VirtualInputDevice synthetic keypress
    ("keybinding"). Default "dbus" sidesteps the super+c contamination
    documented in forge-3xz; the "keybinding" mode is intended for a dedicated
    CI lane that preserves end-to-end keybinding coverage.
    """
    parser.addoption(
        "--dispatch-mode",
        default="dbus",
        choices=["dbus", "keybinding"],
        help="How InputSimulator routes high-level forge actions.",
    )


def pytest_configure(config):
    """Configure pytest."""
    E2E_RESULTS_DIR.mkdir(exist_ok=True)
    SCREENSHOT_DIR.mkdir(exist_ok=True)


@pytest.fixture(autouse=True)
def _known_bug(request, shell_proxy):
    """Expect the failure of a test that shows a bug Forge has (framework/known_bugs.py)."""
    bead = known_bug(request.node, shell_proxy.get_shell_major_version())
    if bead:
        request.node.add_marker(pytest.mark.xfail(strict=True, reason=bead))


@pytest.fixture(autouse=True)
def _recording_overlay(request, shell_proxy):
    """Burn the current test name into the screencast overlay (forge-eyu).

    Active only on the recording lane (FORGE_E2E_RECORD=1); a no-op otherwise so
    normal lanes pay zero extra D-Bus eval cost. input_simulator appends the
    firing forge action beneath this label as actions fire.
    """
    if os.environ.get("FORGE_E2E_RECORD") != "1":
        yield
        return
    try:
        shell_proxy.set_recording_overlay(request.node.name)
    except Exception:
        pass  # never fail a test over the diagnostic overlay
    yield


@pytest.fixture(autouse=True)
def _save_coverage(request, shell_proxy):
    """Save what has run so far, on `make e2e-coverage` (framework/coverage.py)."""
    yield
    if os.environ.get("FORGE_E2E_COVERAGE") == "1":
        name = re.sub(r"\W+", "_", request.node.nodeid.rsplit("/", 1)[-1])[:150]
        coverage.save(shell_proxy, E2E_RESULTS_DIR / "coverage" / f"{name}.json")


@pytest.fixture(autouse=True)
def _check_shell_alive(shell_proxy):
    """Abort test session immediately if gnome-shell has crashed.

    Uses a lightweight D-Bus eval to detect both process death and D-Bus
    connection loss, which is more reliable than pgrep in containers.
    """
    try:
        shell_proxy.eval("1")
    except Exception:
        pytest.exit("gnome-shell is unreachable — aborting test session", returncode=1)


# What a test tells clean_workspace: whether it failed, and what the next one can use
_FAILED = pytest.StashKey[bool]()
_WINDOWS_TO_KEEP = pytest.StashKey[int]()


def pytest_runtest_makereport(item, call):
    """Note a failure for clean_workspace, and capture a screenshot of it (but not of a
    skip or an expected failure)."""
    if call.excinfo is not None:
        item.stash[_FAILED] = True
    if (
        call.when == "call"
        and call.excinfo is not None
        and not call.excinfo.errisinstance((pytest.skip.Exception, pytest.xfail.Exception))
        and not item.get_closest_marker("xfail")
    ):
        try:
            screenshot = ScreenshotCapture(str(SCREENSHOT_DIR))
            screenshot.capture_on_failure(item.name, call.excinfo.value)
        except Exception:
            pass  # Don't fail test due to screenshot issues


@pytest.fixture(scope="session")
def display() -> Optional[str]:
    """Get the DISPLAY environment variable."""
    return os.environ.get("DISPLAY")


@pytest.fixture(scope="session")
def shell_proxy() -> Generator[ShellProxy, None, None]:
    """Provide a connected ShellProxy instance."""
    # Get the D-Bus session bus address from environment
    bus_address = os.environ.get("DBUS_SESSION_BUS_ADDRESS")
    if not bus_address:
        # Try to construct it from XDG_RUNTIME_DIR
        xdg_runtime = os.environ.get("XDG_RUNTIME_DIR", "/run/user/1000")
        bus_address = f"unix:path={xdg_runtime}/bus"
        os.environ["DBUS_SESSION_BUS_ADDRESS"] = bus_address

    proxy = ShellProxy()

    def try_connect():
        proxy.connect()
        proxy.get_windows()  # Verify connection works
        return True

    wait_for(
        try_connect,
        timeout=Timeout.SHELL,
        interval=1.0,
        message="Could not connect to GNOME Shell",
    )

    yield proxy
    proxy.disconnect()


@pytest.fixture(scope="session", autouse=True)
def check_forge_ready(shell_proxy):
    """Check if Forge extension is ready (non-blocking)."""
    js = """
    (function() {
        try {
            const ext = Main.extensionManager.lookup('forge@jcrussell.github.io');
            return ext && ext.stateObj ? 'ready' : 'not_ready';
        } catch(e) { return 'error'; }
    })();
    """
    try:
        result = shell_proxy.eval(js)
        if result != "ready":
            warnings.warn(f"Forge extension may not be ready at session start: {result}")
    except Exception as e:
        warnings.warn(f"Could not check Forge status: {e}")


@pytest.fixture(scope="session", autouse=True)
def _windows_json_safety_net(shell_proxy, check_forge_ready):
    """Session backstop: restore rules.json to its session-start state on teardown.

    Per-test cleanup (test_config_reload's finally; test_float_class_toggle's
    _strip_editor_float) is skipped if a test errors before its teardown registers,
    leaking a probe or class-wide-float override into ~/.config/forge for the rest
    of the session — and, on a local run, permanently. Snapshot rules.json once
    and restore it at session end so no test's override outlives the session,
    regardless of per-test outcome (forge-1wp). This is a safety net, NOT a
    substitute for per-test isolation. Best-effort: it never raises.
    """
    win_json = None
    try:
        config_dir = shell_proxy.get_config_dir()
        if config_dir:
            win_json = os.path.join(config_dir, "rules.json")
    except Exception as e:
        warnings.warn(f"rules.json safety-net could not resolve config dir: {e}")

    existed = bool(win_json and os.path.exists(win_json))
    original = None
    if existed:
        try:
            with open(win_json, encoding="utf-8") as f:
                original = f.read()
        except Exception as e:
            warnings.warn(f"rules.json safety-net could not snapshot: {e}")

    yield

    if not win_json:
        return
    try:
        if existed and original is not None:
            with open(win_json, "w", encoding="utf-8") as f:
                f.write(original)
        elif not existed and os.path.exists(win_json):
            os.remove(win_json)
        shell_proxy.invoke_forge_action({"name": "ConfigReload"})
    except Exception as e:
        warnings.warn(f"rules.json safety-net restore failed: {e}")


@pytest.fixture(scope="session", autouse=True)
def enable_forge_debug_logging(shell_proxy, check_forge_ready):
    """Enable forge debug logging for the E2E session.

    Toggles the GSettings logging-enabled / log-level keys so forge's
    Logger.debug() output reaches gnome-shell.log. run-tests.sh greps
    that into forge-trace.log alongside the full log. Requires the
    extension to be built with production=false (make debug after make
    build) — otherwise Logger.debug is hard-disabled at compile time.
    """
    js = """
    (function() {
        try {
            const ext = Main.extensionManager.lookup('forge@jcrussell.github.io');
            const settings = ext && ext.stateObj && ext.stateObj.settings;
            if (!settings) return 'no_settings';
            settings.set_boolean('logging-enabled', true);
            settings.set_uint('log-level', 5);  // DEBUG
            return 'enabled';
        } catch(e) { return 'error: ' + e.message; }
    })();
    """
    try:
        result = shell_proxy.eval(js)
        if result != "enabled":
            warnings.warn(f"Could not enable forge debug logging: {result}")
    except Exception as e:
        warnings.warn(f"Could not enable forge debug logging: {e}")


@pytest.fixture(scope="session")
def dispatch_mode(request) -> str:
    """The --dispatch-mode option as a session-scoped fixture value."""
    return request.config.getoption("--dispatch-mode")


@pytest.fixture(scope="session")
def input_sim(display, shell_proxy, dispatch_mode) -> InputSimulator:
    """Provide an InputSimulator instance.

    Uses Clutter virtual input (via shell_proxy) in Wayland headless mode
    where xdotool cannot trigger compositor keybindings. Uses xdotool in
    X11 mode where it's proven stable.
    """
    if IS_WAYLAND:
        return InputSimulator(display=display, shell_proxy=shell_proxy, dispatch_mode=dispatch_mode)
    return InputSimulator(display=display, idle_proxy=shell_proxy, dispatch_mode=dispatch_mode)


@pytest.fixture(scope="session")
def window_helper(shell_proxy) -> WindowHelper:
    """Provide a WindowHelper instance."""
    return WindowHelper(shell_proxy)


@pytest.fixture(scope="session")
def screenshot(display) -> ScreenshotCapture:
    """Provide a ScreenshotCapture instance."""
    return ScreenshotCapture(str(SCREENSHOT_DIR), display=display)


@pytest.fixture(scope="session")
def forge_settings(shell_proxy) -> Generator[ForgeSettings, None, None]:
    """Provide connected ForgeSettings instance."""
    # Try with the extension's schema directory first (Docker container path)
    schema_dir = os.path.join(
        os.path.expanduser("~"),
        ".local/share/gnome-shell/extensions",
        FORGE_UUID,
        "schemas",
    )

    settings = None
    if os.path.isdir(schema_dir):
        settings = ForgeSettings(schema_dir=schema_dir, shell_proxy=shell_proxy)
        try:
            settings.connect()
        except Exception:
            settings = None

    if settings is None:
        settings = ForgeSettings(shell_proxy=shell_proxy)
        try:
            settings.connect()
        except Exception as e:
            pytest.skip(f"Could not connect to Forge settings: {e}")

    yield settings
    settings.disconnect()


# The fixtures that start a test from so many plain tiles in a row
PLAIN_TILES = {"test_window": 1, "two_windows": 2, "three_windows": 3}


@pytest.hookimpl(tryfirst=True)
def pytest_runtest_teardown(item, nextitem):
    """Tell clean_workspace how many of the windows open now the next test can start with."""
    fixtures = getattr(nextitem, "fixturenames", ())
    item.stash[_WINDOWS_TO_KEEP] = max((PLAIN_TILES.get(name, 0) for name in fixtures), default=0)


# Windows left open for the next test: plain ones, in the order they were opened.
_kept_windows: list = []


@pytest.fixture
def clean_workspace(request, shell_proxy, input_sim) -> Generator[None, None, None]:
    """Ensure a clean workspace for testing: no windows, workspace 0 active.

    Opening a window and waiting for Forge to place it is most of the time of a test. So a
    test that starts from plain tiles (PLAIN_TILES) takes over those of the test before it:
    they are put back to normal, and Forge is turned off and on, which builds its tree anew
    from the windows it finds. A test that fails leaves none."""
    if not _kept_windows:
        _close_all_windows(shell_proxy)
    # The session has two fixed workspaces; a test that leaves the second one
    # active would hand the next test a workspace with nothing to its right.
    if shell_proxy.get_active_workspace_index() != 0:
        shell_proxy.activate_workspace(0)
        wait_for(
            shell_proxy.get_active_workspace_index,
            predicate=lambda i: i == 0,
            message="could not return to workspace 0",
        )
    # Before the test's windows open: a Wayland app that was running when the seat got
    # its first pointer can miss the first clicks.
    shell_proxy.ensure_virtual_devices()
    if _kept_windows and not shell_proxy.start_over([w["title"] for w in _kept_windows]):
        _kept_windows.clear()
        _close_all_windows(shell_proxy)
    shell_proxy.wait_for_forge_settled()
    _plain_windows.clear()
    yield
    keep = 0 if request.node.stash.get(_FAILED, False) else request.node.stash[_WINDOWS_TO_KEEP]
    kept = _plain_windows[:keep]
    try:
        _close_all_windows(shell_proxy, but=tuple(w["title"] for w in kept))
        _kept_windows[:] = kept
    finally:
        _park_pointer(input_sim)


# The plain windows the running test has, in order: kept ones it took over, and its own.
_plain_windows: list = []


def _park_pointer(input_sim) -> None:
    # Warp the pointer to a neutral spot between tests. A drag or a click
    # (framework/pointer_grab.py) leaves the pointer where it ended;
    # the NEXT test's first focused-window op (swap/move/close-refocus) then
    # intermittently lands focus on the wrong window or on none (forge-4b6: the
    # op's geometry succeeds, only focus is wrong; a pointer MOVE clears it, a
    # button release alone does not). Destination is VERSION-CONDITIONAL and
    # EMPIRICAL — each lane's hazard sits at the other lane's safe spot. Both the
    # destinations and the mechanism notes below come from the forge-4b6 sweep:
    #   * X11 (F39-F42): park at the CORNER (40,40), NOT the interior. The flake
    #     rate RISES the deeper the pointer sits in the tiled windows (F39
    #     test_window_swap x8: corner 0/8, center/seam 960,540 ~4/8, mid-pane
    #     700,350 8/8) — it is NOT a divider/seam effect (that theory was
    #     falsified; the interior is the WORST case). The session is click-to-
    #     focus, so this is not Mutter's focus_default_window path; the likely
    #     mechanism is the X11 RevertTo=PointerRoot fallback when Forge's post-op
    #     window.focus() races a still-moving window, making focus follow the
    #     pointer — a corner lands that fallback on a stable window. (Using
    #     get_current_time_roundtrip() on those focus() calls only halves the
    #     flake; see the forge-4b6 follow-up + .scratch EXP-B patch.)
    #   * Wayland (F43/F44, GNOME 49/50): park at CENTER, NOT a corner. A
    #     corner-parked pointer destabilizes the headless session — gnome-shell
    #     dies and goes D-Bus-unreachable ~3/4 of full-suite runs (suite truncates
    #     ~54 tests in), while CENTER is stable (matrix 18/18). This is NOT the
    #     activities hot-corner (disabled) and NOT an Xwayland broken pipe (no
    #     Xwayland is involved) — the prior comment's mechanism was wrong; the
    #     death is silent in gnome-shell.log (one repro logged a Wayland
    #     "Connection reset by peer"). Exact cause unpinned — forge-4b6 follow-up.
    # Best-effort: never fail.
    target = (960, 540) if IS_WAYLAND else (40, 40)
    try:
        input_sim.move_mouse(*target)
    except Exception as e:
        warnings.warn(f"pointer reset in teardown failed: {e}")


# Every test-window process _launch_window started and has not reaped yet.
_launched_procs: list = []


def _reap_exited_procs() -> None:
    """Drop the processes that have exited (poll() reaps them)."""
    _launched_procs[:] = [p for p in _launched_procs if p.poll() is None]


def _close_all_windows(shell_proxy: ShellProxy, but: tuple = ()) -> None:
    """Close all windows on EVERY workspace one-by-one via D-Bus, but those titled `but`.

    Thin wrapper over the shared drain (framework.window_helper.drain_all_windows,
    also used by the fuzz engine's _reset_workspace) — see its docstring for the
    one-by-one pacing. Sweeping all
    workspaces (not just the active one) is load-bearing: the fuzz session's
    switch_ws chaos strands windows on other workspaces, and leftovers used to
    survive this teardown for the rest of the suite (forge-4b6).

    A window that ignores delete() (a hung client) is closed by killing the test
    processes this session launched; only those, never a pid the compositor
    reports, so nothing outside the suite is touched. The kill leaves the
    session clean for the next test, but this still raises, so the owning test
    errors at teardown: Forge may be what made the window ignore close. The
    windows listed before the kill go to teardown-kills.log.
    """
    remaining = drain_all_windows(shell_proxy, but)
    if remaining != 0:
        try:
            windows = shell_proxy.get_windows()
        except Exception as e:
            windows = f"<get_windows failed: {e}>"
        _log_teardown_kill(remaining, windows)
        _reap_exited_procs()
        for proc in _launched_procs:
            try:
                proc.kill()
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                warnings.warn(f"test window process {proc.pid} did not exit after kill")
            except Exception as e:
                warnings.warn(f"killing test window process {proc.pid} failed: {e}")
        _launched_procs.clear()
        try:
            wait_for(
                shell_proxy.get_total_window_count,
                predicate=lambda n: n == 0,
                timeout=Timeout.DEFAULT,
                interval=Timing.POLL_INTERVAL,
            )
        except WaitTimeoutError:
            raise RuntimeError(f"windows left after closing all ({remaining}): {windows!r}")
        raise RuntimeError(f"killed test windows that ignored close ({remaining}): {windows!r}")
    _reap_exited_procs()


def _log_teardown_kill(remaining: int, windows) -> None:
    """Append the windows left before a teardown kill to teardown-kills.log."""
    diag_path = E2E_RESULTS_DIR / "teardown-kills.log"
    diag_path.parent.mkdir(parents=True, exist_ok=True)
    with diag_path.open("a") as f:
        f.write(f"--- {remaining} window(s) ignored close @ {time.time():.3f} ---\n")
        f.write(f"windows={windows!r}\n\n")


@pytest.fixture
def test_window(shell_proxy, clean_workspace) -> Generator[dict, None, None]:
    """Launch a single test window."""
    yield _plain_tiles(shell_proxy, 1)[0]


def _wait_focused(shell_proxy: ShellProxy, window: dict) -> None:
    wait_for(
        lambda: (shell_proxy.get_focused_window() or {}).get("title") == window["title"],
        message=f"{window['title']} did not get the focus",
    )


def _plain_tiles(shell_proxy: ShellProxy, n: int) -> tuple:
    """n plain tiles side by side: those the test before left, and new ones for the rest."""
    windows, _kept_windows[:] = list(_kept_windows), []
    _plain_windows.extend(windows)
    if len(windows) < n:
        windows += _launch_windows(shell_proxy, n - len(windows))
    # Where they are now, not where they opened
    rects = {w["title"]: w["rect"] for w in shell_proxy.get_windows()}
    for window in windows:
        window["rect"] = rects[window["title"]]
    return tuple(windows)


def _launch_windows(shell_proxy: ShellProxy, n: int) -> tuple:
    """Launch n test windows up-front, settling each (forge-zsk).

    Shared by the two/three/four_windows fixtures so the launch+settle loop lives
    in one place; workflow tests that want N windows up-front reuse it too. Each
    launch only proves its own window appeared, so finish by checking the exact
    count: none of the earlier windows may have gone since.
    """
    before = len(shell_proxy.get_windows())
    windows = []
    for _ in range(n):
        windows.append(_launch_window(DEFAULT_TEST_APP, shell_proxy))
        # The next window goes beside the one with the focus; the frames only need to
        # have landed once, at the end.
        _wait_focused(shell_proxy, windows[-1])
    shell_proxy.wait_for_layout_landed()
    wait_for_window_count(shell_proxy, before + n, timeout=Timeout.DEFAULT)
    _plain_windows.extend(windows)
    return tuple(windows)


@pytest.fixture
def two_windows(shell_proxy, clean_workspace) -> Generator[tuple, None, None]:
    """Launch two test windows."""
    yield _plain_tiles(shell_proxy, 2)


@pytest.fixture
def three_windows(shell_proxy, clean_workspace) -> Generator[tuple, None, None]:
    """Launch three test windows."""
    yield _plain_tiles(shell_proxy, 3)


@pytest.fixture
def four_windows(shell_proxy, clean_workspace) -> Generator[tuple, None, None]:
    """Launch four test windows."""
    yield _launch_windows(shell_proxy, 4)


@pytest.fixture
def launch_window(shell_proxy, clean_workspace):
    """Return a callable that launches a test window mid-test.

    Unlike the two/three/four_windows fixtures (which launch up-front), this lets
    a test open windows AFTER changing state — needed for settings like
    auto-split that only act on newly-tracked windows. launch_window.many(n) opens
    n in a row, faster than n calls. clean_workspace handles
    teardown, so launched windows are closed with the rest.
    """

    def _launch(app: str = DEFAULT_TEST_APP, app_args: Optional[list] = None) -> dict:
        window = _launch_window(app, shell_proxy, app_args)
        shell_proxy.wait_for_layout_landed()
        return window

    _launch.many = lambda n: list(_launch_windows(shell_proxy, n))
    return _launch


@pytest.fixture
def restore_settings(forge_settings, shell_proxy) -> Generator:
    """Yield forge_settings and restore all changes after test."""
    yield forge_settings
    forge_settings.restore_all()


def _launch_window(app: str, shell_proxy: ShellProxy, app_args: Optional[list] = None) -> dict:
    """Launch one test window and wait until it is listed with a real size.

    `app` is a palette name (framework.constants.APP_PALETTE) and becomes the
    window's class. Every launch is its own apps/forge_test_window.py process with
    a unique title, so the window returned is always the one this call opened;
    its dict also carries the process id ("pid").
    If the process exits before its window shows up, fail at once; its stderr is
    in subprocess-stderr.log.
    """
    if app_args is None:
        app_args = APP_PALETTE[app]["args"]
    title = f"{app}-{uuid.uuid4().hex[:8]}"

    env = os.environ.copy()
    # For Wayland mode, WAYLAND_DISPLAY should be set by set-env.sh;
    # only fall back to DISPLAY for X11 mode
    if "WAYLAND_DISPLAY" not in env and "DISPLAY" not in env:
        env["DISPLAY"] = ":99"

    cmd = [sys.executable, str(TEST_APP_PATH), "--class", app, "--title", title, *app_args]
    # Capture subprocess stderr to disk so launch failures can be diagnosed.
    # Append mode: a single rolling log per test session is sufficient.
    stderr_log = E2E_RESULTS_DIR / "subprocess-stderr.log"
    stderr_log.parent.mkdir(parents=True, exist_ok=True)
    with stderr_log.open("a") as stderr_fp:
        stderr_fp.write(f"--- {title} {app_args} @ {time.time():.3f} ---\n")
        stderr_fp.flush()
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=stderr_fp, env=env)
    _launched_procs.append(proc)

    def find_window():
        if proc.poll() is not None:
            return {"exited": proc.returncode}
        windows = shell_proxy.get_windows()
        return next((w for w in windows if w.get("title") == title), None)

    def ready(w):
        if w is None:
            return False
        rect = w.get("rect", {})
        return "exited" in w or (rect.get("width", 0) > 0 and rect.get("height", 0) > 0)

    try:
        window = wait_for(
            find_window,
            predicate=ready,
            timeout=Timing.WINDOW_LAUNCH,
            interval=Timing.POLL_INTERVAL,
            message=f"Window '{title}' did not appear",
        )
    except WaitTimeoutError:
        proc.kill()
        _log_launch_failure(title, shell_proxy, "did not appear")
        raise
    if "exited" in window:
        _log_launch_failure(title, shell_proxy, f"exited with {window['exited']}")
        raise RuntimeError(
            f"{title} exited with {window['exited']} before its window appeared "
            "(see subprocess-stderr.log)"
        )
    window["pid"] = proc.pid
    return window


def _log_launch_failure(title: str, shell_proxy: ShellProxy, reason: str) -> None:
    """Append a failed launch, with the windows listed at that moment, to launch-failures.log."""
    try:
        final_windows = shell_proxy.get_windows()
    except Exception as e:
        final_windows = f"<eval failed: {e}>"
    diag_path = E2E_RESULTS_DIR / "launch-failures.log"
    diag_path.parent.mkdir(parents=True, exist_ok=True)
    with diag_path.open("a") as f:
        f.write(f"--- {title} {reason} @ {time.time():.3f} ---\n")
        f.write(f"final_windows={final_windows!r}\n\n")


def pytest_collection_modifyitems(config, items):
    """Add markers based on test names, then order the workflow lane first.

    Workflow tests are tagged by file — matching the '/test_workflow_' path
    segment in item.nodeid (which carries the path, unlike item.name) so only the
    test_workflow_*.py files are swept in, not an atomic test that merely contains
    the word elsewhere. The lane is then selectable with '-m workflow' / excluded
    with '-m "not workflow"'. After marking, a stable sort hoists workflow-marked
    items to the front so the cheap smoke lane runs before the slower atomic
    launches; Timsort preserves intra-lane order, and session/autouse fixtures are
    order-invariant.
    """
    for item in items:
        name = item.name.lower()
        if "/test_workflow_" in item.nodeid:
            item.add_marker(pytest.mark.workflow)
        if "focus" in name:
            item.add_marker(pytest.mark.focus)
        if "layout" in name or "stacked" in name or "tabbed" in name:
            item.add_marker(pytest.mark.layout)
        if "float" in name:
            item.add_marker(pytest.mark.float)
        if "resize" in name:
            item.add_marker(pytest.mark.resize)
        if "drag" in name:
            item.add_marker(pytest.mark.drag)
        if "dialog" in name:
            item.add_marker(pytest.mark.dialog)
        if "workspace" in name:
            item.add_marker(pytest.mark.workspace)
        if "settings" in name or "gap" in name:
            item.add_marker(pytest.mark.settings)
        if "snap" in name:
            item.add_marker(pytest.mark.snap)
        if "rebalance" in name or "close" in name:
            item.add_marker(pytest.mark.rebalance)

    # Run the workflow lane first as a cheap smoke pass (stable sort keeps the
    # collected order within each lane).
    items.sort(key=lambda i: 0 if i.get_closest_marker("workflow") else 1)
