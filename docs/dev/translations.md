# Translations (i18n)

Forge is localized with **gettext**, the only translation mechanism GNOME Shell
supports for extensions. GNOME loads compiled catalogs at runtime by the extension's
gettext domain (`gettext-domain: forge` in `metadata.json`), looking up
`locale/<lang>/LC_MESSAGES/forge.mo` inside the installed extension.

## How strings are marked

Wrap every user-facing string in `_()` (the gettext alias). The import differs by
context:

```js
// Extension / shell code (extension.js, lib/extension/*)
import { gettext as _ } from "resource:///org/gnome/shell/extensions/extension.js";

// Preferences code (prefs.js, lib/prefs/*)
import { gettext as _ } from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";

const label = _("Tiling");
```

`translator-credits` (`lib/prefs/settings.js`) is the conventional GNOME credits
key — translators fill in their names there; leave the `_("translator-credits")`
call as-is.

## Changing strings

After you add or change a `_("...")` string, or a summary or description in the settings schema, refresh the template and commit it with your code:

```bash
make update-pot
git add po/forge.pot
```

`po/forge.pot` is the template, and `po/<lang>.po` holds each language's translations. A string that a language
hasn't translated yet shows in English.

`make update-po` merges the template into every `po/<lang>.po`, for translators to edit directly. Run it to fold in
new strings until [Weblate](#weblate-not-active) is active.

A normal build compiles the `.po` files and never rewrites them. `make update-pot` gives the same output when no
string has changed: it leaves out line numbers and the creation date, so the template changes only when a string
or its file does.

## Weblate (not active)

Hosted Weblate needs the project registered against the canonical repo, so it waits
on upstreaming; until then the `make` targets above are the workflow and `.weblate`
is an inactive placeholder. Setup, once registered (manual, maintainer only):

1. Register on Hosted Weblate (libre hosting) and fill the `<project>/<component>`
   slug into `.weblate`. The API key comes from `WLC_KEY`; never commit it.
2. Create a component: gettext PO, file mask `po/*.po`, template `po/forge.pot`, no
   monolingual base file.
3. Enable the add-ons *Update PO files to match POT*, *Squash Git commits* and
   *Cleanup translation files*.
4. Set version control to **GitHub pull request**, so translations arrive as PRs
   against `main`.

From then on Weblate owns `po/<lang>.po`: don't hand-edit them. Weblate stamps
`POT-Creation-Date` in its own commits ([weblate#5071](https://github.com/WeblateOrg/weblate/issues/5071)),
which doesn't affect local builds.
