/**
 * Resizes driven as Mutter drives them: a tree built from a spec, laid out by
 * the real render, a real grab begin, and the size-changed events of each step.
 */
import { vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../../lib/extension/window.js";
import { Bin } from "../gnome/St.js";
import { Rectangle } from "../gnome/Meta.js";
import { createMockWindow } from "./mockWindow.js";
import { createWindowManagerFixture } from "./testFixtures.js";
import { getWorkspaceAndMonitor } from "./treeHelpers.js";

export const AREA = { x: 0, y: 0, width: 1200, height: 900 };

/** A container spec: `split("HSPLIT", "a", split("VSPLIT", "b", "c"))` */
export function split(layout, ...children) {
  return { layout, children };
}

/**
 * A window spec; a bare string is a tile of that name. `min` is the size the app
 * will not go below; Forge knows it (Mutter 50+) only with `hinted`. `short` is
 * how much narrower and lower than asked the app draws (a terminal's cells).
 */
export function win(name, options = {}) {
  return { name, ...options };
}

/**
 * @param {object} spec a split() of the monitor
 * @param {{gap?: number}} [options]
 */
export function createResizeSim(spec, { gap = 0 } = {}) {
  const ctx = createWindowManagerFixture({ settings: { "window-gap-size": gap } });
  const wm = ctx.windowManager;
  const { tree } = wm;
  const nodes = {};
  ctx.workspaces[0].get_work_area_for_monitor = () => new Rectangle(AREA);
  const { monitor } = getWorkspaceAndMonitor(ctx);

  const addWindow = (parent, child) => {
    const { name, min, hinted, short = 0, float, minimized, share, wmClass } = child;
    const size = { width: min?.width ?? 0, height: min?.height ?? 0 };
    const metaWindow = createMockWindow({
      id: name,
      title: name,
      ...(wmClass && { wm_class: wmClass }),
      workspace: ctx.workspaces[0],
      size_hints: hinted ? { min_width: size.width, min_height: size.height } : null,
    });
    metaWindow.move_resize_frame = (_user, x, y, width, height) => {
      metaWindow._rect = new Rectangle({
        x,
        y,
        width: Math.max(width - short, size.width),
        height: Math.max(height - short, size.height),
      });
    };
    // Mutter hands out a copy, which removeGapOnRect changes in place
    metaWindow.get_frame_rect = () => new Rectangle({ ...metaWindow._rect });
    const node = tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, metaWindow);
    node.mode = float ? WINDOW_MODES.FLOAT : WINDOW_MODES.TILE;
    metaWindow.minimized = !!minimized;
    node.percent = share ?? 0;
    nodes[name] = node;
  };
  const fill = (parent, children) => {
    for (const raw of children) {
      const child = typeof raw === "string" ? win(raw) : raw;
      if (!child.layout) {
        addWindow(parent, child);
        continue;
      }
      const con = tree.createNode(parent.nodeValue, NODE_TYPES.CON, new Bin());
      con.layout = LAYOUT_TYPES[child.layout];
      con.percent = child.share ?? 0;
      nodes[child.name ?? `con${Object.keys(nodes).length}`] = con;
      fill(con, child.children);
    }
  };
  monitor.layout = LAYOUT_TYPES[spec.layout];
  fill(monitor, spec.children);

  ctx.display.sort_windows_by_stacking = (windows) => windows;
  wm.updateBorderLayout = () => {};
  wm.updateDecorationLayout = () => {};
  const render = () => tree.render("resize-sim");
  vi.spyOn(wm, "renderTree").mockImplementation(render);
  render();

  const meta = (name) => nodes[name].nodeValue;
  const focus = (name) =>
    ctx.display.get_focus_window.mockReturnValue(name === null ? null : meta(name));

  return {
    ctx,
    wm,
    tree,
    nodes,
    meta,
    focus,
    render,
    /** Mutter's grab-op-begin of a window, focused by the click unless `focused` says otherwise */
    grab(name, op, focused = name) {
      focus(focused);
      wm._handleGrabOpBegin(ctx.display, meta(name), op);
      this.held = { name, op, frame: { ...meta(name).get_frame_rect() } };
    },
    /**
     * The held window is dragged until it is `dw` by `dh` larger than at the
     * begin, seen by Forge as `events` size-changed events on the way there.
     */
    drag({ dw = 0, dh = 0 }, events = 1) {
      const { name, frame } = this.held;
      const from = { ...meta(name).get_frame_rect() };
      for (let i = 1; i <= events; i++) {
        const at = (a, b) => Math.round(a + ((b - a) * i) / events);
        meta(name).move_resize_frame(
          true,
          frame.x,
          frame.y,
          at(from.width, frame.width + dw) + (this.shortOf(name) ?? 0),
          at(from.height, frame.height + dh) + (this.shortOf(name) ?? 0)
        );
        wm.updateMetaPositionSize(meta(name), "size-changed");
      }
    },
    shortOf(name) {
      const find = (children) => {
        for (const c of children) {
          if (c.name === name) return c.short ?? 0;
          const inner = c.children && find(c.children);
          if (inner) return inner;
        }
        return 0;
      };
      return find(spec.children);
    },
    /** Mutter's grab-op-end */
    release() {
      wm._handleGrabOpEnd(ctx.display, meta(this.held.name), this.held.op);
      this.held = null;
    },
    /** `presses` presses of a resize key, held down */
    keys(name, op, amount, presses = 1) {
      focus(name);
      for (let i = 0; i < presses; i++) wm.resize(op, amount);
    },
    /** The slots' sizes along `sizeKey`, by name, rounded */
    slots(sizeKey, ...names) {
      return names.map((name) => Math.round(nodes[name].rect[sizeKey]));
    },
    cleanup: () => ctx.cleanup(),
  };
}
