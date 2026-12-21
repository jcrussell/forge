/**
 * Whether a window floats wherever it is, by what it is or by a window rule
 * (docs/user/rules.md § Precedence). The window manager gathers what the rules
 * read of a window (WindowManager._windowFacts) and decides on every render
 * (processFloats); nothing here reads a window, a setting or the shell, so the
 * whole decision is tested as a table (tests/unit/extension/rules.test.js).
 *
 * A window rule is `{mode, wmClass?, wmTitle?, wmId?}`, with mode "float" or
 * "tile". A rule with a title or a window id is aimed at one window; a rule
 * with a class alone covers every window of the app, its dialogs too.
 *
 * @typedef {object} WindowFacts What the rules read of a window
 * @property {string | null} wmClass null on X11 and empty on Wayland until
 *   the app reports one
 * @property {string | null} title
 * @property {number} id Meta.Window.get_id()
 * @property {boolean} dialog its type is DIALOG or MODAL_DIALOG
 * @property {boolean} transient it has a parent window
 * @property {boolean} above the user pinned it "Always on Top" (not a pin
 *   Forge set: the float pin or the focus pin)
 * @property {boolean} sticky Mutter keeps it on every workspace by its kind
 *   (Compat.isAlwaysOnAllWorkspaces: DOCK, DESKTOP, override-redirect). A
 *   user's "Always on Visible Workspace" pin does not set it (forge-q5dk)
 * @property {boolean} fixedSize it cannot be resized (Compat.isFixedSize)
 *
 * @typedef {{mode: string, wmClass?: string, wmTitle?: string, wmId?: number}} WindowRule
 *
 * @typedef {object} FloatDecision
 * @property {boolean} exempt whether the window floats
 * @property {string} reason the step that settled it: "specific-tile-rule",
 *   "specific-float-rule", "class-tile-rule", "role", "fixed-size",
 *   "float-rule" or "default-tile"
 * @property {WindowRule[]} matchedRules the tile rules, then the float rules,
 *   that match the window, in the order of the rule list
 */

/**
 * Whether a rule's class names the window's: one of the rule's
 * comma-separated classes is exactly the window's (no substring match).
 * @param {string | undefined} ruleClass
 * @param {string | null} wmClass
 */
function classMatches(ruleClass, wmClass) {
  if (!ruleClass || !wmClass) return false;
  return ruleClass.split(",").some((c) => c.trim() === wmClass);
}

/**
 * Whether a float rule's title matches the window's: one of its
 * comma-separated patterns is in the title, whatever the case (forge-11k), or,
 * for a pattern that starts with "!", is not in it. The rule " " matches only
 * the title " ". A window without a title matches none, and so does a rule
 * without one.
 * @param {string | undefined} ruleTitle
 * @param {string | null} title
 */
function floatTitleMatches(ruleTitle, title) {
  if (ruleTitle === " ") return title === " ";
  if (!ruleTitle || !title) return false;
  const haystack = title.toLowerCase();
  return ruleTitle
    .split(",")
    .some((t) =>
      t.startsWith("!")
        ? !haystack.includes(t.slice(1).toLowerCase())
        : haystack.includes(t.toLowerCase())
    );
}

/**
 * Whether a float rule matches the window. A per-window rule (wmId) needs its
 * id and its class to match (Bug #172); a rule without a class matches on its
 * title alone (forge-n29i); a class rule needs its class, and its title when
 * it has one. A rule with no criteria matches nothing.
 * @param {WindowRule} rule
 * @param {WindowFacts} window
 */
function floatRuleMatches(rule, window) {
  if (rule.wmId) return rule.wmId === window.id && classMatches(rule.wmClass, window.wmClass);
  const titleMatches = floatTitleMatches(rule.wmTitle, window.title);
  if (!rule.wmClass) return titleMatches;
  return (!rule.wmTitle || titleMatches) && classMatches(rule.wmClass, window.wmClass);
}

/**
 * Whether a tile rule matches the window: every criterion it has does. Its
 * title is one case-sensitive substring. A rule with no criteria matches
 * nothing (forge-n29i).
 * @param {WindowRule} rule
 * @param {WindowFacts} window
 */
function tileRuleMatches(rule, window) {
  if (!rule.wmClass && !rule.wmTitle && !rule.wmId) return false;
  return (
    (!rule.wmTitle || Boolean(window.title?.includes(rule.wmTitle))) &&
    (!rule.wmClass || classMatches(rule.wmClass, window.wmClass)) &&
    (!rule.wmId || rule.wmId === window.id)
  );
}

/**
 * Whether a rule is aimed at one window (a title or a window id) and not at
 * every window of a class (forge-jbkg).
 * @param {WindowRule} rule
 */
function isSpecific(rule) {
  return Boolean(rule.wmTitle || rule.wmId);
}

/**
 * Whether a window floats by what it is, as opposed to merely having a fixed
 * size (forge-jbkg): a dialog, a window with a parent, one that reports no
 * class or no title (null on X11, empty on Wayland: Chromium's Picture in
 * picture), one the user pinned above the others (Bug #469), or one Mutter
 * keeps on every workspace (forge-yyum meant the user's pin to every workspace,
 * which the fact does not report: forge-q5dk).
 * @param {WindowFacts} window
 */
function floatsByRole(window) {
  return (
    window.dialog ||
    window.transient ||
    !window.wmClass ||
    !window.title ||
    window.above ||
    window.sticky
  );
}

/**
 * Whether a window floats wherever it is, the step that settled it and the
 * rules that matched it. In order (docs/user/rules.md § Precedence):
 *  1. a specific tile rule tiles it;
 *  2. a specific float rule floats it (forge-11k: Picture-in-Picture over a
 *     class tile rule);
 *  3. a class tile rule tiles it unless it floats by its role (forge-jbkg):
 *     a fixed-size normal window tiles (Bug #294), the app's dialogs float;
 *  4. otherwise it floats by its role, its fixed size or a class float rule,
 *     and tiles if none applies.
 * A workspace or monitor that does not tile floats every window on it too;
 * the window manager adds that (processFloats).
 * @param {WindowFacts} window
 * @param {WindowRule[]} rules the window rules
 * @returns {FloatDecision}
 */
export function floatDecision(window, rules) {
  const tileRules = rules.filter((r) => r.mode === "tile" && tileRuleMatches(r, window));
  const floatRules = rules.filter((r) => r.mode === "float" && floatRuleMatches(r, window));
  const matchedRules = [...tileRules, ...floatRules];
  const decide = (exempt, reason) => ({ exempt, reason, matchedRules });

  if (tileRules.some(isSpecific)) return decide(false, "specific-tile-rule");
  if (floatRules.some(isSpecific)) return decide(true, "specific-float-rule");
  const byRole = floatsByRole(window);
  if (tileRules.length > 0 && !byRole) return decide(false, "class-tile-rule");
  if (byRole) return decide(true, "role");
  // A maximized window is not fixed-size, so it stays tiled.
  if (window.fixedSize) return decide(true, "fixed-size");
  if (floatRules.length > 0) return decide(true, "float-rule");
  return decide(false, "default-tile");
}

/**
 * Whether a rule is the class tile rule the class toggle writes for `wmClass`:
 * that one class, no title and no window id.
 * @param {WindowRule} rule
 * @param {string | null} wmClass
 */
export function isClassTileRule(rule, wmClass) {
  return rule.mode === "tile" && rule.wmClass === wmClass && !rule.wmTitle && !rule.wmId;
}
