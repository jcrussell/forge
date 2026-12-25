/**
 * What seeded tree-operation tests draw from and watch: the directions an
 * operation is given, and the Meta.Window methods that act on a window (as
 * opposed to reading it).
 */
import { MotionDirection } from "../gnome/Meta.js";

export const DIRECTIONS = [
  MotionDirection.LEFT,
  MotionDirection.RIGHT,
  MotionDirection.UP,
  MotionDirection.DOWN,
];

export const WINDOW_CALLS = [
  "raise",
  "lower",
  "focus",
  "activate",
  "make_above",
  "unmake_above",
  "move_resize_frame",
  "move_frame",
  "move_to_monitor",
  "change_workspace",
  "set_maximize_flags",
  "set_unmaximize_flags",
  "maximize",
  "unmaximize",
  "minimize",
  "unminimize",
];

/**
 * Wrap each acting method of `metaWindow` so a call pushes
 * `[key, method, ...non-object args]` onto `calls` before it runs.
 */
export function recordWindowCalls(metaWindow, key, calls) {
  for (const method of WINDOW_CALLS) {
    const real = metaWindow[method].bind(metaWindow);
    metaWindow[method] = (...args) => {
      calls.push([key, method, ...args.filter((arg) => typeof arg !== "object")]);
      return real(...args);
    };
  }
}
