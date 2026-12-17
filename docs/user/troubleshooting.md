# Troubleshooting

## First steps

- **Restart GNOME Shell:** log out and back in (on X11, `Alt+F2`, `r`, Enter also
  works).
- **Check what's enabled:** `gnome-extensions list --enabled` should show
  `forge@jcrussell.github.io`. If it also shows `forge@jmmaranan.com`, two copies are
  tiling; [remove the old one](../../README.md#upgrading-from-forgejmmaranancom).
- **Reload config files:** `Super+Shift+r` ([what it reloads](config.md)).

## A window won't tile, or won't float

Check, in order: a [window rule](rules.md) for its class or title, tiling being on
(`Super+w`), and whether its monitor or workspace is
[excluded](monitors.md#excluding-monitors-and-workspaces) (`Super+Shift+w` toggles
the workspace).

## Stacked or tabbed shortcuts do nothing

The mode is turned off in Preferences → Tiling.

## Debug logs

Release builds don't log. Build from source with `make dev`
([CONTRIBUTING.md](../../CONTRIBUTING.md)), then:

```bash
gsettings set org.gnome.shell.extensions.forge logging-enabled true
gsettings set org.gnome.shell.extensions.forge log-level 5   # DEBUG; 6 TRACE, 7 ALL
journalctl -f -o cat /usr/bin/gnome-shell   # or: make log
```

Set `logging-enabled` back to `false` when done.

GNOME Shell logs JavaScript errors from any build, so the journal is worth checking
either way.

## Diagnostics snapshot

Press `Super+Shift+F12` while the problem is on screen. Forge saves what it sees:
its layout tree and, for each window, its app class, type, size, whether Forge floats
or tiles it and why, and the [window rules](rules.md) that matched. A notification
shows where the two files went (normally `~/.cache/forge/diagnostics/`):

- **`forge-diagnostics-<time>.json`**: attach this to your bug report. Window titles
  are replaced by placeholders named after the window's id: the title of window
  `2466438750` is `title-2466438750`. Title text from rules you wrote yourself is
  replaced too (`rule-title-1`). App classes are kept, so the file shows which apps
  and web apps you had open. Settings you changed are included, except the app
  launch command; an empty group means everything in it is at its default. The
  real titles can't be worked out from this file.
- **`private/forge-titles-<time>.json`**: don't attach anything in `private/`. This
  file lists the real text behind each placeholder: window titles under
  `windowTitles`, by window id, and your rules' title text under `ruleTitles`. If a
  maintainer asks about one, look it up here and share it only if you're
  comfortable.

In the snapshot's tree, a window node's `mode` is what Forge currently does with the
window, and its `decision` is what Forge would decide now from its rules, type and
size, with the `reason` and the rules that matched. If `mode` and `decision`
disagree, say so in your report: that is often the bug.

## Known limitations

- Dynamic workspaces are not supported; use a fixed number.
- Portrait monitors are [not fully supported](monitors.md#limitations).

## Reporting a bug

Use the [bug report form](https://github.com/jcrussell/forge/issues/new?template=bug_report.yml);
it asks for what's needed. Attach a [diagnostics snapshot](#diagnostics-snapshot) if
the problem is about where a window went.
