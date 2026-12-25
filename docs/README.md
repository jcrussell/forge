# Forge documentation

## User guide

- [Layouts](user/layouts.md): splits, stacked, tabbed, monocle, snapping, floating, drag-to-tile.
- [Keybindings](user/keybindings.md): defaults, unbound actions, the GNOME shortcuts Forge takes over, customizing.
- [Window rules](user/rules.md): which windows float or tile.
- [Theming](user/theming.md): appearance settings, gaps, custom CSS.
- [Portable config](user/config.md): settings and keybindings as JSON files.
- [Multi-monitor](user/monitors.md): placement, excluding monitors, limitations.
- [Troubleshooting](user/troubleshooting.md): restarting, debug logs, diagnostics, reporting bugs.
- [Upgrading](user/upgrading.md): from older versions and from upstream Forge.

## Developer reference

Start with [CONTRIBUTING.md](../CONTRIBUTING.md). These pages name code by file and
symbol, not line number; use your editor's symbol search.

- [Architecture](dev/architecture.md): lifecycle, the tiling tree, who owns what, command dispatch.
- [Rendering](dev/rendering.md): from the tree to the screen, floating, grabs, always on top.
- [Configuration and theming](dev/config.md): config files, defaults, migrations, the stylesheet.
- [Compat](dev/compat.md): Mutter API drift, how to shim it, supporting a new GNOME version.
- [Hazards](dev/hazards.md): recurring bug classes and the guardrails against them.
- [Testing](dev/testing.md): unit or e2e, how to write a test that can fail, mocks, what isn't covered.
- [Fuzzing](dev/fuzzing.md): random sessions in a real shell, and the invariants they check.
- [Triage](dev/triage.md): bead priority, type and labels.
- [Translations](dev/translations.md): gettext workflow.
- [Releasing](../RELEASING.md).
