import { RuleTester } from "eslint";
import rule from "../../../eslint-rules/no-untracked-timeout.js";

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: "module" },
});

const raw = (name) => [{ messageId: "raw", data: { name } }];

ruleTester.run("no-untracked-timeout", rule, {
  valid: [
    // Scheduling through a Timers instance.
    "this.timers.timeout('render', 100, () => {});",
    "this._timers.idle('reload', GLib.PRIORITY_LOW, () => {});",
    "this.timers.clear('render');",
    "this.timers.clearAll();",
    // Other GLib members and other remove() calls.
    "GLib.get_monotonic_time();",
    "const p = GLib.PRIORITY_DEFAULT;",
    "list.remove(item);",
    "this.source.remove(id);",
    "const { remove } = list;",
    "const { PRIORITY_LOW } = GLib;",
    // A method or a local of a timer's name is not the global.
    "class A { setTimeout() {} }",
    "obj.setTimeout(cb);",
    "function f(setTimeout) { setTimeout(cb); }",
    // timers.js owns the raw calls.
    {
      code: "GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, run); GLib.Source.remove(id);",
      filename: "/repo/lib/shared/timers.js",
    },
  ],
  invalid: [
    {
      code: "this._id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => false);",
      errors: raw("timeout_add"),
    },
    {
      code: "GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, cb);",
      errors: raw("timeout_add_seconds"),
    },
    { code: "const id = GLib.idle_add(GLib.PRIORITY_LOW, cb);", errors: raw("idle_add") },
    { code: "GLib.source_remove(id);", errors: raw("source_remove") },
    { code: "GLib.Source.remove(id);", errors: raw("Source.remove") },
    // A reference is reported too, so the function cannot be passed around.
    { code: "const add = GLib.idle_add;", errors: raw("idle_add") },
    { code: "setTimeout(() => {}, 100);", errors: raw("setTimeout") },
    // Taken out under another name
    { code: 'GLib["timeout_add"](GLib.PRIORITY_DEFAULT, 100, cb);', errors: raw("timeout_add") },
    { code: "const { idle_add: later } = GLib;", errors: raw("idle_add") },
    {
      code: "const { timeout_add_seconds } = imports.gi.GLib;",
      errors: raw("timeout_add_seconds"),
    },
    { code: "const { remove } = GLib.Source;", errors: raw("Source.remove") },
    { code: "const { Source } = GLib; Source.remove(id);", errors: raw("Source.remove") },
    { code: "GLib.idle_source_new().attach(null);", errors: raw("idle_source_new") },
    { code: "globalThis.setTimeout(cb, 100);", errors: raw("setTimeout") },
    { code: "const later = setTimeout;", errors: raw("setTimeout") },
    { code: "run(setInterval);", errors: raw("setInterval") },
    { code: "const id = setInterval(cb, 100); clearInterval(id);", errors: 2 },
    {
      // Another file named timers.js is not the exempt one.
      code: "GLib.idle_add(GLib.PRIORITY_LOW, cb);",
      filename: "/repo/lib/extension/timers.js",
      errors: raw("idle_add"),
    },
  ],
});
