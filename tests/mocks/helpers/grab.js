/**
 * The window manager's grab (lib/extension/grab.js): set it up as a grab in
 * progress holds it, for a test that drives one step of a grab without its begin.
 */
import { GRAB_STATES } from "../../../lib/extension/grab.js";

/** Set fields of the window manager's grab. */
export function setGrab(wm, fields) {
  return Object.assign(wm.grab, fields);
}

/** Hold `node` in a tile drag, as grab-op-begin leaves it; `target` is the window under the pointer. */
export function holdDrag(wm, node, target) {
  wm.tree.dragged = node;
  setGrab(wm, { state: GRAB_STATES.MOVE_TILE, window: node.nodeValue, node });
  if (target !== undefined) wm.grab.target = target;
  return wm.grab;
}

/** Hold `node` in a pointer resize from `initRect`, as grab-op-begin leaves it. */
export function holdResize(wm, node, op, initRect = null) {
  return setGrab(wm, { state: GRAB_STATES.RESIZE, window: node.nodeValue, node, op, initRect });
}

/** What the grab keeps for `node`: the grab when it holds the node, else nothing. */
export function nodeGrab(wm, node) {
  if (wm.grab.holds(node)) return wm.grab;
  return { state: null, initRect: null, pairInitRects: null, preview: null, laidOut: false };
}

/** Hold the render frozen as a tile drag does: the freeze is the MOVE_TILE state. */
export function holdFreeze(wm) {
  return setGrab(wm, { state: GRAB_STATES.MOVE_TILE });
}
