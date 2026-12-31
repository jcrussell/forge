# Portable config

Forge can mirror your settings to `settings.json` and your keybindings to `keybindings.json` in
`~/.config/forge/`, next to your [window rules](rules.md) (`rules.json`) and
[CSS](theming.md#custom-css) (`overrides.css`). GSettings stays the live source; the JSON files are for import
and export.

- **Export:** Preferences → Portability → Export current settings. This also turns on **Auto-sync changes**,
  which rewrites the files whenever a setting changes. It leaves alone a file
  that Forge couldn't import, until you correct it and reload, or export over it.
- **Reload:** `Super+Shift+r` re-reads all three JSON files and applies the window rules to the open windows.
  Preferences → Portability → Import from files re-reads only `settings.json` and `keybindings.json`. Neither
  reloads the stylesheet or rebuilds the tree.
- **On startup** Forge imports a file only if something else changed it since Forge last wrote or read it, so a
  file Forge wrote never reverts newer settings.

To move a setup to another machine, export, copy the `*.json` files to the same directory there, and press
`Super+Shift+r` or log in. **Open config directory** on the same page opens the folder.

## What the files hold

Each file holds only what you changed from Forge's defaults, so a later release's defaults still reach you.

Importing a file makes Forge match it: a setting or binding it doesn't list goes back to its default. Forge skips
a name it doesn't know and leaves it in the file. It also skips a value the setting can't hold, which stays until
the setting has a value to write there. A file that isn't in the format Forge writes isn't imported at all.

At login and on reload, a notification says what Forge can't use in the three files.

This describes files marked `"version": 2`. [Older files](upgrading.md#settings-and-keybindings-files) change
only what they list.

## In a dotfiles repo

Track the whole directory, or link it or single files into place (GNU Stow works). Forge writes through a
symlink rather than replacing it, so a change made in Preferences lands in your repo. Turn on **Auto-sync
changes** to keep `settings.json` and `keybindings.json` up to date.
