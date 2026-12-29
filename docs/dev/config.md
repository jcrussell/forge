# Configuration and theming

Where Forge's settings live and how a release changes them without losing the user's own.
[Portable config](../user/config.md) and [Theming](../user/theming.md) describe the behavior
users see.

## Sources

GSettings (`org.gnome.shell.extensions.forge` and `.keybindings`) is the source of truth at
runtime. The user's files are all directly in `~/.config/forge/`, so a dotfiles repo can track
one directory. Forge writes through a symlink rather than replacing it.

| File | Holds | Owner |
| --- | --- | --- |
| `rules.json` | The user's window rules and the defaults they turned off, layered over the bundled `config/windows.json` | `ConfigManager` (`lib/shared/settings.js`) |
| `settings.json`, `keybindings.json` | A portable copy of what the user changed in GSettings | `ConfigSync` (`lib/shared/config-sync.js`) |
| `overrides.css` | The user's changes to the bundled `stylesheet.css` | `ThemeManagerBase` (`lib/shared/theme.js`) |

`ConfigManager.windowProps` is the merged list of rules, and its setter stores the difference.
`SETTINGS_KEYS` and `KEYBINDING_KEYS` in `config-sync.js` say which keys the JSON files carry.

A changed setting reaches the window manager through `SETTING_EFFECTS` (`window.js`). It lists
every key of the main schema with what a change does: a render, another handler, or nothing and
why. A unit test fails until a new key is in the table, so a setting the layout reads can't keep
its old value on screen until something unrelated renders.

## Defaults and user changes

Every source keeps Forge's defaults apart from the user's changes, as dconf does, so a release
that changes a default reaches everyone who didn't change it.

- **Defaults ship with the extension** and are read in place. They are never copied into the
  profile.
- **The user's file holds only their changes**, and doesn't exist until there is one.
- **Writes store differences.** Setting something back to its default removes the user's entry,
  and so does Reset. Turning a default off is a change too, so it is stored. GSettings is the
  exception: a Preferences row stores the default value, which stays until a Reset, an export or an
  import clears it (`clearStoredDefaults`).
- **Never overwrite what couldn't be read.** Forge falls back to the defaults. It backs up a
  malformed `rules.json` before writing it, and doesn't write an unreadable `overrides.css`.
  Auto-sync leaves a `settings.json` or `keybindings.json` that Forge refused to import alone, also
  after a restart (`config-sync-mtimes` marks it), until it imports or the user exports by hand. It
  skips a file edited by hand only once: the second change after the edit writes over it. What an
  export finds in the file and can't use (`_unusableEntries`) it writes back.
- **Say what was ignored.** `notifyConfigProblems` (`lib/extension/config-notice.js`) shows one
  notification at each login and on reload for all the JSON files, until they are right. It
  doesn't repeat itself when GNOME turns Forge off and on during the session.

## Changing a file's layout

A layout change is a migration step in `STEPS` (`lib/shared/migrate.js`). `migrateConfig()` runs
at the start of `enable()` and when Preferences opens, before anything reads a config file, so
the rest of the code knows only the current paths.

- **When a step runs.** The `config-version` key records the steps done on this machine. A step
  that is safe to repeat is marked `everyStart`, so old files that arrive later (a dotfiles
  checkout, a downgrade) still migrate. A step that fails returns false and runs again on the
  next start.
- **What it writes.** Only what differs from the current defaults. A file whose format still
  works can move unchanged, as `settings.json` and `keybindings.json` do.
- **What it does with a converted file.** It renames the old one aside in its own directory
  (`<name>.migrated`, or `.bak` if it couldn't be read), never over an earlier one, so deleting the new file means "back to
  defaults". A file already at the new path wins, and the old one is set aside unread. The
  exception is a `settings.json` or `keybindings.json` at the old path that Forge synced last, which
  an older Forge exported after a downgrade: that one wins.
- **What it reports.** Old files the user should look at, in a notification from the shell or a
  toast in Preferences.
- **Telling a removed default from a new one.** A default missing from an old copy was either
  removed by the user or added since. Compare the copy with each release's defaults and take the
  best match (`config/windows-legacy.json` keeps them), so a removal stays removed and a newer
  default applies.

Keep a removed key or path readable for one release. An older Forge can still be running in the
session after an in-place update, and it also re-creates its old files from its defaults until
the session ends.

Test a layout change in a real shell: that a user's change applies over the defaults, and that a
migrated profile keeps its changes and gets the new defaults.

## Stylesheet

`ThemeManagerBase` parses the bundled `stylesheet.css` and the user's `overrides.css` with the
parser in `lib/css/`. `getCssProperty` returns the override, or else the bundled value.
`setCssProperty` writes only a difference from the bundled value, and `removeCssOverride` drops
one.

**Load order.** At equal specificity St prefers the stylesheet loaded **first**.
`ExtensionThemeManager.reloadStylesheet()` therefore unloads the bundled file that GNOME loaded
before `enable()`, then loads `overrides.css` and the bundled file, in that order. Because the
overrides win any tie, a bundled modifier rule that must beat its base class names the base class
too: `.window-tabbed-border.window-tabbed-bg`.

**Two processes write the file.** Preferences writes it and bumps `css-updated`, and the shell then
reloads St. The shell writes only `focus-border-radius` and `tabbed-tab-margin`
(`syncSettingsToCss()`, at `enable()` and when either key changes), so a value set by `gsettings`
or a `settings.json` import reaches the stylesheet without Preferences. Both re-read the file before
each edit, so neither drops what the other, or the user, wrote meanwhile.
