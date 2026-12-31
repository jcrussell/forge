# Upgrading

## From `forge@jmmaranan.com`

Upstream Forge, and this fork before `v2026.11.0`, use the UUID `forge@jmmaranan.com`. Remove that copy
first, or both tile at once:

```bash
gnome-extensions uninstall forge@jmmaranan.com
```

For a copy from your distribution, uninstall the package, or run
`gnome-extensions disable forge@jmmaranan.com`. Your settings and `~/.config/forge` carry over.

## From before v2026.12

v2026.12 moved Forge's files directly into `~/.config/forge/`, and each now holds only what you changed.
Forge moves your files the next time it starts:

| Old file | New file |
| --- | --- |
| `config/settings.json`, `config/keybindings.json` | `settings.json`, `keybindings.json` |
| `config/windows.json` | `rules.json` |
| `stylesheet/forge/stylesheet.css` | `overrides.css` |

`settings.json` and `keybindings.json` move. The other two are converted, and the old file is renamed
`.migrated` where it is and not read again. If a file is already at the new
path, that one wins and the old one is set aside unread; a `settings.json` or `keybindings.json`
that an older Forge exported after a downgrade is the exception, and replaces the newer Forge's file. An earlier `.migrated` file is kept, and the next one
is `.migrated.2`.

When Forge leaves a file you should look at, it lists it in a notification, or in Preferences if that opens
first. That is a file it didn't use, couldn't read or read only in part, or that your dotfiles repo still holds in the old layout.

### Window rules

The old `windows.json` was a full copy of one release's default rules with your edits. Forge finds the release
it matches best, so your own rules stay, a default you deleted stays off, and defaults added since then apply.

If Forge couldn't read the file, it renames it `windows.json.bak`. Copy any rules you want from it into
`rules.json`.

### Custom CSS

The old `stylesheet.css` was a full copy of the bundled one. Every value in it that differs moves to
`overrides.css`.

Cheatsheet rules, and selectors or properties that the bundled stylesheet doesn't have, are not carried over.
Copy them from the `.migrated` file into `overrides.css` if you want them. If the copy had a syntax error, Forge
skips what it can't read, which can include rules after the error.

### Settings and keybindings files

Files from before v2026.12 list every setting, and have `"version": 1` or no version. Importing one applies what
it lists and leaves everything else as it is. The next export writes it back as version 2, with only your
changes.

If you imported files before v2026.12, export once. The import stored every setting, even those at their
default, and exporting clears those so that later defaults reach you.

To keep a hand-written partial file working that way, leave its version at 1 and **Auto-sync changes** off.

### Dotfiles repos

What happens in your repo depends on what is linked:

- **A single file:** Forge copies it and renames the link. Your repo keeps the old file.
- **The `config` or `stylesheet/forge` folder:** the old file in your repo is renamed `.migrated`.
- **All of `~/.config/forge`:** the files move to the new layout inside your repo. Commit the result.

In the first two cases, move your repo's files to the new layout and delete the old ones.

### Going back to an older version

An older Forge doesn't read the new files. It starts from its own default rules and stylesheet; your old ones are
in the `.migrated` files. To import your settings and keybindings there, copy `settings.json` and
`keybindings.json` into `config/`. It leaves the settings that a version 2 file doesn't list as they are.
