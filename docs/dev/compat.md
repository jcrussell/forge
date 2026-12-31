# Mutter API compatibility

Forge supports GNOME Shell 45 and later. Several `Meta.Window` APIs changed between releases, most of
them at Mutter 49, and GNOME 46, 48 and 51 changed St and Clutter. **`lib/extension/compat.js` holds every
call that differs**, as one small function per API. Callers use `Compat.<shim>(window)`.

A shim branches on a constant such as `IS_MUTTER_49_PLUS`. GNOME Shell and Mutter share a version, so the
shell's major version says what Mutter can do. Dispatching on the version rather than with `try/catch`
is deliberate: it costs no exception on the hot path, and records which API arrived when.

## Drift map

`meta_window_*` across the tags Forge supports:

- `maximize` / `unmaximize`: **48** `(window, flags)` → **49+** `(window)` no-arg
  (partial maximizes go through `set_maximize_flags` / `set_unmaximize_flags`).
- `get_maximized` (returns `MetaMaximizeFlags`): **removed at 49**; replaced by
  `is_maximized()` (gboolean) and `get_maximize_flags()`.
- `set_unmaximize_flags` (**49+**) **early-returns** unless the window was actually
  maximized — so on a tile-mode-but-not-maximized window it does **not** clear
  `tile_mode`.
- **49+**: `set_maximize_flags(flags)` / `set_unmaximize_flags(flags)` *perform* the
  (un)maximize; `maximize()` / `unmaximize()` are just the BOTH variants (`maximize()`
  also refuses `unmanaging` windows). They are not "stage, then apply" pairs.
- **51**: `set_unmaximize_flags` / `unmaximize` on a **non-maximized** window no longer
  early-returns — `meta_window_process_config()` falls through to
  `meta_window_move_resize()`. Doing that on every render crashed gnome-shell 51 in
  `meta_window_update_monitor(NULL)`, hence `Compat.unmaximize` checks the flags first.
- `meta_window_untile` is `META_EXPORT_TEST` (private, not callable from GJS) across
  48/49/50 — the API gap that forces Forge's 1px-shave geometry workaround for the
  Wayland tile-inference bug.
- `get_min_size` / `get_max_size`: **added at 50** (mutter 881a00d25f). Before that
  no `meta_window_*` API exposes a window's size hints, so minimum-size-aware tiling
  (`Tree._minSizeInOrientation`) is off on 45–49. A keyboard shrink stops there once the window
  stays larger than its slot (`WindowManager._refusedSlot`). The hints are a **client** size (Wayland adds the CSD
  `custom_frame_extents`), and Mutter's own constraints convert them with `client_rect_to_frame_rect`;
  `getMinFrameSize` does the same.

- `monitors-changing`, `get_monitors` and `get_logical_monitors` of the monitor manager, and a
  monitor's connector: **public from 49** (`Compat.monitorConnectors`). Until 49.5 a logical
  monitor can list a monitor that is gone in place of the one there now.

## Adding a new shim

1. Add an exported function to `compat.js` with version dispatch.
2. If it's a new cutoff, add an `IS_MUTTER_NN_PLUS` constant.
3. Replace every callsite with the shim.
4. **Acceptance:** `grep -rnE "metaWindow\.<changed-api>" lib/extension/ extension.js`
   should match **only** inside `compat.js`.
5. If the unit-test mock gains the new API, give it a version range
   ([testing.md](testing.md#mocks)).

For the rare downstream-distro backport where version ≠ capability, switch that one
shim's dispatch from the version constant to a feature check
(`typeof w.method === "function"`) — same module, same callsites.

## Supporting a new GNOME version

All of these move together:

1. Add the shell major to `shell-version` in `metadata.json`. Without it the extension refuses to load.
2. In `tests/e2e/gnome-versions.json`, map the Fedora release to the GNOME version (`fedora_to_gnome`), and
   add the release to `supported_fedora` if CI should run it. Keep the oldest, default and newest in
   `two_monitors_fedora`. `run-tests.sh` fails when the running shell
   doesn't match the map.
3. In the Makefile, add the version to the `ifdef GNOME_VERSION` block, to `SUPPORTED_FEDORA_VERSIONS` if CI
   runs it, and to the `e2e-versions` help text.
4. Update the comments that repeat the Fedora-to-GNOME map: `Makefile`, `docker/Dockerfile.e2e`,
   `docker/docker-compose.e2e.yml` and `.github/workflows/e2e-testing.yml`.
5. Update the matrix in `.github/workflows/fuzz-weekly.yml`, which fuzzes the oldest, the default and the
   newest, and one version on two monitors.
6. Update the range in `README.md` and `AGENTS.md`.
7. To change the *default* version, set `FEDORA_VERSION` and the help text in the Makefile, `ARG FEDORA_VERSION` in
   `docker/Dockerfile.e2e` and the `${FEDORA_VERSION:-NN}` defaults in `docker/docker-compose.e2e.yml`.
