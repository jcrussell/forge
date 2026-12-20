/*
 * Repo-local ESLint rule: no-untracked-timeout
 *
 * Bans scheduling or removing a main-loop source directly. A source whose id is
 * not removed when its owner is torn down keeps firing against a dead object,
 * and an id that is not reset when its callback throws blocks every later
 * request. Timers (lib/shared/timers.js) does both, so every other file
 * schedules through a Timers instance and calls clearAll() in its teardown.
 *
 * Reported:
 *   - GLib.timeout_add / timeout_add_seconds / idle_add (and the *_once forms)
 *   - GLib.timeout_source_new / timeout_source_new_seconds / idle_source_new
 *   - GLib.source_remove / GLib.Source.remove
 *   - setTimeout / setInterval / clearTimeout / clearInterval
 *
 * A GLib source function or timer global is reported wherever it is
 * referenced, so it cannot be taken out under another name: a computed member
 * (GLib["idle_add"]), a destructured name (const { idle_add: add } = GLib) or a
 * timer global passed as a value. Source.remove is reported where it is called
 * through GLib.Source or a destructured `Source`; an alias of GLib.Source under
 * another name (const { Source: S } = GLib, const S = GLib.Source) is not caught.
 *
 * timers.js itself is exempt.
 */

"use strict";

const GLIB_SOURCE_FUNCTIONS = new Set([
  "timeout_add",
  "timeout_add_seconds",
  "timeout_add_once",
  "timeout_add_seconds_once",
  "idle_add",
  "idle_add_once",
  "timeout_source_new",
  "timeout_source_new_seconds",
  "idle_source_new",
  "source_remove",
]);

const TIMER_GLOBALS = new Set(["setTimeout", "setInterval", "clearTimeout", "clearInterval"]);

module.exports = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban raw GLib sources and JS timers outside lib/shared/timers.js; schedule through a Timers instance.",
    },
    schema: [],
    messages: {
      raw: "Do not call `{{name}}` directly; schedule through a Timers instance (lib/shared/timers.js) so the source is removed on teardown and its key is released when the callback throws.",
    },
  },

  create(context) {
    const filename = context.filename.replace(/\\/g, "/");
    if (filename.endsWith("lib/shared/timers.js")) return {};

    const report = (node, name) => context.report({ node, messageId: "raw", data: { name } });

    /** The name a member or pattern key spells, computed string literals included. */
    const keyName = (key, computed) => {
      if (!computed && key.type === "Identifier") return key.name;
      if (key.type === "Literal" && typeof key.value === "string") return key.value;
      return null;
    };

    /** Whether `node` names the GLib.Source class: `X.Source` or a bare `Source`. */
    const isSource = (node) =>
      (node.type === "Identifier" && node.name === "Source") ||
      (node.type === "MemberExpression" && keyName(node.property, node.computed) === "Source");

    return {
      MemberExpression(node) {
        const name = keyName(node.property, node.computed);
        if (GLIB_SOURCE_FUNCTIONS.has(name)) report(node.property, name);
        else if (name === "remove" && isSource(node.object)) report(node.property, "Source.remove");
        else if (TIMER_GLOBALS.has(name) && node.object.type === "Identifier") {
          if (node.object.name === "globalThis") report(node.property, name);
        }
      },
      // const { idle_add } = GLib; const { remove } = GLib.Source
      Property(node) {
        if (node.parent.type !== "ObjectPattern") return;
        const name = keyName(node.key, node.computed);
        const from = node.parent.parent;
        const init = from.type === "VariableDeclarator" ? from.init : from.right;
        if (GLIB_SOURCE_FUNCTIONS.has(name)) report(node.key, name);
        else if (name === "remove" && init && isSource(init)) report(node.key, "Source.remove");
      },
      // setTimeout(cb), and setTimeout passed or stored as a value
      Identifier(node) {
        if (!TIMER_GLOBALS.has(node.name)) return;
        const parent = node.parent;
        if (parent.type === "MemberExpression" && parent.property === node && !parent.computed)
          return;
        if (parent.type === "Property" && parent.key === node && !parent.shorthand) return;
        if (parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") return;
        const ref = context.sourceCode.getScope(node).references.find((r) => r.identifier === node);
        // A declaration, or a use of a local of the same name, is not the global
        if (!ref || ref.resolved?.defs.length) return;
        report(node, node.name);
      },
    };
  },
};
