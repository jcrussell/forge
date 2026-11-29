# Portable config

Forge can mirror its settings to `settings.json` and its keybindings to
`keybindings.json` in `~/.config/forge/`, next to the [window rules](rules.md) in
`rules.json` and your [CSS](theming.md#custom-css) in `overrides.css`. The JSON files
are plain JSON, so they diff cleanly in a dotfiles repo. GSettings stays the live
source; the files are an import/export layer.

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

## In a dotfiles repo

Every file Forge reads from your profile is directly in `~/.config/forge/`, and each
holds only what you changed, so the directory is small and its diffs show only your
edits. Track the whole directory, or link it or single files into place (GNU Stow
works). Forge writes through a symlink rather than replacing it, so a change made in
Preferences lands in your repo. Turn on **Auto-sync changes** to keep `settings.json`
and `keybindings.json` up to date as you change things.

## From the old layout

Before v2026.12 the files were in `~/.config/forge/config/` and
`~/.config/forge/stylesheet/forge/`. Each time Forge starts, it moves any file it
finds there: `settings.json` and `keybindings.json` move up to `~/.config/forge/`, and
`windows.json` and `stylesheet.css` become [`rules.json`](rules.md#from-windowsjson)
and [`overrides.css`](theming.md#custom-css). The old file is then renamed
`.migrated` where it is, so it isn't read again. Forge never overwrites: if a file is
already at the new path it wins, the old one is renamed `.migrated` unread, and an
earlier `.migrated` file is kept (the next one is `.migrated.2`). A file linked in from
a dotfiles repo is copied, and the link is renamed in its own folder, so it still
points into your repo. When Forge leaves a file you should look at (one it didn't
use, couldn't read, or that your repo still holds in the old layout), it lists it in
a notification, or in Preferences if that opens first. Move your repo's files to the
new layout and delete the old one.
