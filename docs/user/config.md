# Portable config

Forge can mirror its settings to `settings.json` and its keybindings to
`keybindings.json` in `~/.config/forge/config/`, next to the
[window rules](rules.md) in `window-rules.json`. The files are plain JSON, so they diff
cleanly in a dotfiles repo. GSettings stays the live source; the files are an
import/export layer.

The files hold only what you changed from Forge's defaults, so a later release's
defaults still reach you. Forge marks them `"version": 2`, and importing one makes
Forge match the file: a setting or binding the file doesn't list goes back to its
default. A binding whose value isn't a list is skipped, and a file that isn't in the
format Forge writes isn't imported at all.

A file with `"version": 1`, or none, is from before v2026.12, when files listed every
setting, or was written by hand for it. Importing one applies what it lists and
leaves everything else as it is, as it always did. Forge writes it back as version 2,
with only your changes, the next time it exports; to keep a hand-written partial file
that way, leave its version at 1 and Auto-sync off. Exporting also forgets values
stored at their default, which an import before v2026.12 left behind. A Forge before
v2026.12 importing a version 2 file leaves settings the file doesn't list as they are.

- **Export:** Preferences → Portability → Export current settings. This also turns
  on **Auto-sync changes**, which rewrites the files whenever a setting changes.
- **Reload:** Preferences → Portability → Import from files, or `Super+Shift+r`,
  which re-reads all three files and applies the window rules to the windows that
  are open. It doesn't reload the stylesheet or rebuild the tree.
- **On startup** Forge imports a file only if something else changed it since Forge
  last wrote or read it, so a file Forge wrote never reverts newer settings.

**Open config directory** on the same page opens the folder. To move a setup to
another machine, export, copy the `*.json` files to the same
directory there, and import (or log in).
