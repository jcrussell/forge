# Window rules

Rules float a window that would tile (dialogs, launchers, games) or force-tile one
that would float. Forge ships [default rules](../../config/windows.json) for common
apps. They always apply, and update with Forge, unless you turn one off.
`~/.config/forge/rules.json` holds only your side: your own rules, and
the default rules you turned off. Delete it to go back to the defaults.

## Adding a rule

- **Preferences → Windows → Add Floating Window:** a class, optionally a title.
- **`Super+c` / `Super+Shift+c`:** float or tile the focused window, or its app from
  now on; the toggle writes the rule. `Super+c`'s rule lasts until the window closes.
- **The file** `~/.config/forge/rules.json`, then [reload](config.md):

```json
{
  "overrides": [
    { "wmClass": "Conky", "mode": "float" },
    { "wmClass": "jetbrains-idea", "wmTitle": "splash", "mode": "float" },
    { "wmClass": "Calculator", "mode": "tile" }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `wmClass` | Exact, case-sensitive class; commas separate alternatives. |
| `wmTitle` | Title substring. In `float` rules it ignores case, `!` negates and commas separate patterns; in `tile` rules it is one case-sensitive substring. Without `wmClass` it matches any window. |
| `mode` | `float` or `tile`. Required. |
| `wmId` | Written by the per-window toggle for the current session. Don't set it. |

A rule needs `wmClass` or `wmTitle`. Forge ignores a malformed rule; if the whole
file is invalid it uses the default rules, and saves your file as
`rules.json.bak` before it next writes one.

## Turning a default rule off

Remove it in Preferences → Windows, or let `Super+Shift+c` remove it. Forge records it
under `disabledDefaults` in your file, in the same shape as a rule. Reset in
Preferences → Windows clears your rules and turns every default back on.

## From windows.json

Before v2026.12 your rules lived in `~/.config/forge/config/windows.json`, a full copy
of the default rules of the release that created it, with your edits. On the first
start of a newer Forge it moves to `rules.json`. Forge works out which release the
copy came from (the one it matches best), so your own rules stay, a default you had
deleted stays off, and the defaults added since that release apply. The old file is
renamed `windows.json.migrated`, or `windows.json.bak` if Forge couldn't read it (Forge
then shows a notification); copy any rules you want from it into `rules.json`. Going
back to an older Forge starts it from that version's defaults; your rules are in the
`.migrated` file.

## Precedence

1. A title or per-window `tile` rule always tiles.
2. A title or per-window `float` rule floats.
3. A class `tile` rule tiles the app's normal windows; its dialogs and other
   transient windows still float.
4. Otherwise dialogs, fixed-size windows and class `float` rules float.

A dialog opens centred over the window it belongs to. If a tile later covers it,
Forge moves it back over that window, unless you have moved it yourself.

The toggles add and remove only single-class and per-window rules; edit comma-list
and title rules in the file. To tile an app a comma-list rule floats (Steam,
Blender), `Super+Shift+c` adds a class `tile` rule, and pressing it again removes it.
When an app-wide rule can't flip the focused window (a title rule or a comma-list
`tile` rule outranks it, or the window is a dialog), `Super+Shift+c` writes a rule
for just that window, like `Super+c`. Neither toggle floats a window that a title
`tile` rule tiles; edit that rule.

## Finding a window's class

Run `xprop WM_CLASS` and click the window; the class is the second string. On
Wayland use Looking Glass (`Alt+F2`, `lg`, Windows tab). A
[diagnostics snapshot](troubleshooting.md#diagnostics-snapshot) lists every window's
class, along with the rules that matched it.

Forge floats a window while it reports no class (Chromium's Picture in picture
window never does). Some apps (Anki, the Opera Flatpak)
report one late or never; match those by a specific title:

```json
{ "wmTitle": "- Anki", "mode": "tile" }
```
