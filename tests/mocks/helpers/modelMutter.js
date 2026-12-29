import { MaximizeFlags } from "../gnome/Meta.js";
import { chance } from "./random.js";
import { finalizeActor } from "./finalizeActor.js";

/**
 * A model of what Mutter does to windows around Forge's calls, for seeded
 * sessions that drive the window manager (createWindowManagerFixture).
 *
 * The mock Meta.Window only records what it is told. A window the model
 * manages also answers as Mutter does:
 *
 * - It has a place in the stacking order, which the display sorts windows by
 *   (stack.c). It maps on top; raise(), make_above(), unmake_above() and going
 *   fullscreen raise its root ancestor and then the window; lower() puts it at
 *   the bottom. An always-on-top window that is not maximized is in a layer
 *   above the others; fullscreen is no layer. A window stays above its parent,
 *   in the parent's layer or a higher one. Not modelled: the layers of desktop
 *   and dock windows and of make_below(), and X11 window groups.
 * - The display lists it (get_tab_list) until it closes.
 * - map() announces it as Mutter does: window-created, then its first frame.
 * - setParent() refuses a parent that would make a loop, as
 *   meta_window_set_transient_for does.
 * - setFullscreen() tells the display of it (in-fullscreen-changed).
 * - With `frames`, a window Forge focuses or activates takes the focus and
 *   emits `focus`, and a move is answered with the frame Mutter gives the
 *   window: no smaller than its minimum size, with position-changed and
 *   size-changed when it moved or changed size. "sync" answers from inside
 *   the move (X11, and Wayland when the app need not be asked); "async"
 *   answers when settle() runs, in a seeded order, now and then with an older
 *   size after the new one (the app commits late). A maximize or unmaximize
 *   is answered the same way: the work area on the maximized axes, and the
 *   frame the window had before once no axis is left.
 * - close() unmanages the window as meta_window_unmanage does, with the
 *   actor's destroy before or after `unmanaged`.
 *
 * @param {Object} options
 * @param {Object} options.ctx - the fixture (its display is the model's)
 * @param {import('../../../lib/extension/window.js').WindowManager} options.wm
 * @param {null|"sync"|"async"} [options.frames] - how windows report their frames
 * @param {() => number} options.commitOrder - PRNG for the order the apps commit in
 * @param {() => void} [options.whileClosing] - what runs during a close animation
 */
export function createModelMutter({
  ctx,
  wm,
  frames = null,
  commitOrder,
  whileClosing = () => {},
}) {
  const tree = wm.tree;
  const rectOf = (r) => [r.x, r.y, r.width, r.height];
  /** @type {(() => void)[]} the frames Mutter still owes ("async") */
  const owed = [];
  // The windows by Mutter's stack_position, bottom first. The layers are apart:
  // stackingOrder() puts them together.
  const stack = [];
  // The windows that closed: a frame still owed to one is never delivered
  const closed = new Set();

  /** The window's parent, while it is in the stack. */
  const parentOf = (w) => (stack.includes(w.get_transient_for()) ? w.get_transient_for() : null);

  /** meta_window_get_default_layer, and ensure_above's promotion to the parent's layer. */
  function inTopLayer(w) {
    if (w.is_above() && !w.is_maximized()) return true;
    const parent = parentOf(w);
    return parent !== null && inTopLayer(parent);
  }

  /** Every window, bottom first: by layer, then by stack position (compare_window_position). */
  const stackingOrder = () => [
    ...stack.filter((w) => !inTopLayer(w)),
    ...stack.filter((w) => inTopLayer(w)),
  ];

  /**
   * A window below its parent goes to just above it (stack_do_constrain), the
   * topmost child first, so that children keep their order.
   */
  function constrain() {
    const lift = (parent) => {
      for (const child of stack.filter((w) => parentOf(w) === parent).reverse()) {
        if (stack.indexOf(child) < stack.indexOf(parent)) {
          stack.splice(stack.indexOf(child), 1);
          stack.splice(stack.indexOf(parent) + 1, 0, child);
        }
        lift(child);
      }
    };
    stack.filter((w) => !parentOf(w)).forEach(lift);
  }

  /** meta_window_raise: the root ancestor, then the window, over its siblings. */
  function raise(metaWindow) {
    for (const w of new Set([metaWindow.find_root_ancestor(), metaWindow])) {
      if (!stack.includes(w)) continue;
      stack.splice(stack.indexOf(w), 1);
      stack.push(w);
      constrain();
    }
  }

  function lower(metaWindow) {
    stack.splice(stack.indexOf(metaWindow), 1);
    stack.unshift(metaWindow);
    constrain();
  }

  ctx.display.sort_windows_by_stacking.mockImplementation((wins) => {
    const order = stackingOrder();
    return [...wins].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  });
  ctx.display.get_tab_list.mockImplementation((_type, workspace) =>
    stackingOrder().filter((w) => !workspace || w.get_workspace() === workspace)
  );

  /**
   * Deliver the frames owed, and those their handlers ask for.
   * @returns {boolean} false when they are still coming after 20 rounds
   */
  function settle() {
    for (let round = 0; owed.length > 0; round++) {
      if (round === 20) return false;
      const batch = owed.splice(0);
      while (batch.length > 0) batch.splice(Math.floor(commitOrder() * batch.length), 1)[0]();
    }
    return true;
  }

  /** Mutter maps the window: from now on it answers as described above. */
  function manage(metaWindow) {
    if (frames) {
      // Mutter focuses a window Forge activates and tells it so
      const takeFocus = () => {
        if (!tree.findNode(metaWindow) || ctx.display.get_focus_window() === metaWindow) return;
        ctx.display.get_focus_window.mockReturnValue(metaWindow);
        metaWindow.emit("focus", metaWindow);
      };
      metaWindow.activate = takeFocus;
      metaWindow.focus = takeFocus;

      // The frame a request ends on: no smaller than the minimum size, and the
      // work area on an axis the window is maximized on
      const land = (x, y, width, height) => {
        const [, minWidth, minHeight] = metaWindow.get_min_size();
        const old = metaWindow.get_frame_rect();
        width = Math.max(width, minWidth);
        height = Math.max(height, minHeight);
        // On no monitor there is no work area to fill
        const monitor = metaWindow.get_monitor();
        const flags = monitor < 0 ? 0 : metaWindow.get_maximize_flags();
        const area = flags ? metaWindow.get_work_area_for_monitor(monitor) : null;
        if (flags & MaximizeFlags.HORIZONTAL) [x, width] = [area.x, area.width];
        if (flags & MaximizeFlags.VERTICAL) [y, height] = [area.y, area.height];
        const moved = old.x !== x || old.y !== y;
        const sized = old.width !== width || old.height !== height;
        Object.assign(old, { x, y, width, height });
        // A closed window tells nobody
        if (!tree.findNode(metaWindow)) return;
        if (moved) metaWindow.emit("position-changed", metaWindow);
        if (sized) metaWindow.emit("size-changed", metaWindow);
      };
      const request = (...rect) => {
        if (frames === "sync") return land(...rect);
        owed.push(() => {
          if (closed.has(metaWindow)) return;
          const old = rectOf(metaWindow.get_frame_rect());
          land(...rect);
          // The app commits an older size after this one, now and then
          if (chance(commitOrder, 0.15)) owed.push(() => closed.has(metaWindow) || land(...old));
        });
      };
      metaWindow.move_resize_frame = (_user, ...rect) => request(...rect);

      // A maximize gives the window the work area on the axes it names and
      // keeps the frame it had, which the unmaximize that clears the last
      // axis gives back. Each is answered like a move.
      let restored = null;
      for (const method of ["set_maximize_flags", "set_unmaximize_flags"]) {
        const real = metaWindow[method].bind(metaWindow);
        metaWindow[method] = (flags) => {
          const was = metaWindow.get_maximize_flags();
          const frame = rectOf(metaWindow.get_frame_rect());
          real(flags);
          const now = metaWindow.get_maximize_flags();
          if (now === was) return;
          if (was === 0) restored = frame;
          request(...(now === 0 ? restored : frame));
        };
      }
    }
    // Mutter maps a window on top. A pin changes the layer, and tells of it,
    // before it raises the window (meta_window_make_above).
    stack.push(metaWindow);
    constrain();
    metaWindow.get_layer = () => (inTopLayer(metaWindow) ? 4 : 2);
    for (const [method, restack] of [
      ["raise", raise],
      ["make_above", raise],
      ["unmake_above", raise],
      ["lower", lower],
    ]) {
      const real = metaWindow[method].bind(metaWindow);
      metaWindow[method] = (...args) => {
        real(...args);
        restack(metaWindow);
      };
    }
  }

  /** Mutter shows the window for the first time (the window manager's signals are bound). */
  function map(metaWindow) {
    ctx.display.emit("window-created", ctx.display, metaWindow);
    const actor = metaWindow.get_compositor_private();
    actor.emit("first-frame", actor);
  }

  /** The app sets the window's parent; Forge hears nothing of it. */
  function setParent(metaWindow, parent) {
    for (let p = parent; p; p = p.get_transient_for()) if (p === metaWindow) return;
    metaWindow._transient_for = parent;
    constrain();
  }

  function setFullscreen(metaWindow, value) {
    if (value) {
      metaWindow.make_fullscreen();
      raise(metaWindow);
    } else metaWindow.unmake_fullscreen();
    ctx.display.emit("in-fullscreen-changed", ctx.display);
  }

  /**
   * The window closes, as meta_window_unmanage does it (the same from Mutter
   * 47 to 51):
   *
   * 0. It emits `unmanaging`, while it still has the focus and its actor.
   * 1. The compositor lets go of the actor: the window has no compositor
   *    private from here on, and the actor is destroyed now, unless an effect
   *    holds it (the shell's close animation), and then after step 4. Which
   *    of the two is seeded. The main loop runs during the animation
   *    (`whileClosing`).
   * 2. A window that had the focus hands it to the topmost other window of
   *    the active workspace.
   * 3. The window leaves its workspace and emits `workspace-changed` with no
   *    workspace.
   * 4. It leaves the stack and emits `unmanaged`.
   *
   * The destroyed actor is finalized: any use of it throws, as GJS does for a
   * deallocated object. The window is not: its wrapper lives while JS holds
   * it.
   */
  function close(metaWindow) {
    metaWindow.emit("unmanaging", metaWindow);
    const actor = metaWindow.get_compositor_private();
    closed.add(metaWindow);
    metaWindow.get_compositor_private = () => null;
    const destroyActor = () => {
      actor.emit("destroy", actor);
      finalizeActor(actor, "Meta.WindowActor");
    };
    const effectHoldsActor = chance(commitOrder, 0.5);
    if (!effectHoldsActor) destroyActor();

    if (ctx.display.get_focus_window() === metaWindow) {
      const active = global.workspace_manager.get_active_workspace();
      const next = stackingOrder().findLast(
        (other) => other !== metaWindow && !other.minimized && other.get_workspace() === active
      );
      ctx.display.get_focus_window.mockReturnValue(next ?? null);
      next?.emit("focus", next);
    }

    for (const workspace of ctx.workspaces) {
      const index = workspace._windows.indexOf(metaWindow);
      if (index >= 0) workspace._windows.splice(index, 1);
    }
    metaWindow.unstick();
    metaWindow.change_workspace(null);
    metaWindow.emit("workspace-changed", metaWindow);

    stack.splice(stack.indexOf(metaWindow), 1);
    metaWindow.emit("unmanaged", metaWindow);
    if (effectHoldsActor) {
      whileClosing();
      destroyActor();
    }
  }

  return { manage, map, setParent, setFullscreen, settle, close };
}
