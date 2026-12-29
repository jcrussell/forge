/*
 * This file is part of the Forge extension for GNOME
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

import { gettext as _ } from "resource:///org/gnome/shell/extensions/extension.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

/**
 * The lines shown since the shell started. GNOME turns Forge off and on again whenever an
 * extension enabled before it goes, such as at a screen lock: that is no news.
 * @type {Set<string>}
 */
const shown = new Set();

/**
 * Tell the user what Forge can't use in the config files: one notification for all of them,
 * none when there is nothing new.
 * @param {object} ext
 * @param {import('../shared/settings.js').ConfigManager} ext.configMgr
 * @param {import('../shared/config-sync.js').ConfigSync} ext.configSync
 * @param {{again?: boolean}} [options] - again: also what was shown before, as the user asked
 */
export function notifyConfigProblems({ configMgr, configSync }, { again = false } = {}) {
  if (again) shown.clear();
  const rules = configMgr.windowRulesProblem;
  const lines = [...configSync.problems, ...(rules ? [rules] : [])]
    .map(({ file, ignored }) =>
      ignored.length > 0
        ? `${file}: ${_("ignored:")} ${ignored.join(", ")}`
        : `${file}: ${_("could not be read, so none of it applies")}`
    )
    .filter((line) => !shown.has(line));
  if (lines.length === 0) return;
  for (const line of lines) shown.add(line);
  Main.notify(_("Forge can't use all of your config files"), lines.join("\n"));
}
