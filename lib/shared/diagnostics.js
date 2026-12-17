// Pure, GTK-free shaping of the diagnostics snapshot: what Forge sees, safe to
// attach to a bug report. WindowManager.collectDiagnostics gathers the facts;
// this redacts them.
//
// Window titles and the title text of the user's own rules can name documents,
// chats and people, so each is replaced by a placeholder and the real text goes
// in a separate private map that the user shares from only if they choose. A
// window's placeholder carries its id (window 41's title is "title-41") so it can
// be looked up. Empty and null titles are kept: Forge floats a window on either.
// App classes and the bundled rules are kept as they are.

import { hasOverride } from "./window-overrides.js";

// Free text the user typed (a command line); never written to the snapshot.
const PRIVATE_SETTINGS = ["launch-app-command"];

/**
 * @param {object} facts - from WindowManager.collectDiagnostics: `tree` (nested
 *   nodes, a window node carrying `window`), `untrackedWindows`, `bundledRules`,
 *   `settings` (ConfigSync props) and the plain fields copied as they are
 * @returns {{snapshot: object, privateMap: {windowTitles: object, ruleTitles: object}}}
 */
export function buildDiagnostics(facts) {
  const { tree, untrackedWindows, bundledRules, settings, ...plain } = facts;
  const windowTitles = {};
  const ruleTitles = {};
  const ruleTitleKeys = new Map();

  const redactTitle = (id, title) => {
    if (!title) return title;
    windowTitles[id] = title;
    return `title-${id}`;
  };

  const redactRuleTitle = (text) => {
    if (!ruleTitleKeys.has(text)) {
      const key = `rule-title-${ruleTitleKeys.size + 1}`;
      ruleTitleKeys.set(text, key);
      ruleTitles[key] = text;
    }
    return ruleTitleKeys.get(text);
  };

  // Only the fields Forge matches on: a hand-written rule can carry others.
  const describeRule = ({ wmClass, wmTitle, wmId, mode }) => {
    const rule = { wmClass, wmTitle, wmId, mode };
    if (hasOverride(bundledRules, rule)) return { rule, source: "bundled" };
    return { rule: { ...rule, wmTitle: wmTitle && redactRuleTitle(wmTitle) }, source: "user" };
  };

  const describeWindow = (win) => {
    const out = { ...win, title: redactTitle(win.id, win.title) };
    if (win.decision) {
      out.decision = {
        ...win.decision,
        matchedRules: win.decision.matchedRules.map(describeRule),
      };
    }
    return out;
  };

  const describeNode = ({ window, children, ...node }) => ({
    ...node,
    ...(window ? { window: describeWindow(window) } : {}),
    children: children.map(describeNode),
  });

  return {
    snapshot: {
      ...plain,
      settings: withoutPrivateSettings(settings),
      tree: describeNode(tree),
      untrackedWindows: untrackedWindows.map(describeWindow),
    },
    privateMap: { windowTitles, ruleTitles },
  };
}

function withoutPrivateSettings(settings) {
  const out = {};
  for (const [group, values] of Object.entries(settings)) {
    if (values && typeof values === "object" && !Array.isArray(values)) {
      out[group] = Object.fromEntries(
        Object.entries(values).filter(([key]) => !PRIVATE_SETTINGS.includes(key))
      );
    } else {
      out[group] = values;
    }
  }
  return out;
}
