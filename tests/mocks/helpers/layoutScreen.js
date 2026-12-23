/**
 * A monitor whose windows a test opens, moves and closes as a user does, with Forge's
 * real commands and handlers, and compares with a layout written as text.
 *
 * `H[A V[B C]:2 T[D E]]` is a horizontal split of three: window A, a vertical split of B
 * and C twice as wide as A, and a tabbed group of D and E. `S[...]` is a stacked group. A
 * split's children are equal unless a weight follows them. The e2e suite writes layouts
 * the same way (tests/e2e/tests/layout_notation.py).
 *
 * Mutter is reduced to what the layout needs: a window takes the frame it is asked to
 * take, focus() and activate() move the focus and raise, and time passes only in
 * settle(), which runs what Forge has scheduled. What real apps and Mutter do with a
 * request is for the e2e tests.
 */
import { vi } from "vitest";
import GLib from "gi://GLib";
import Meta, { Rectangle } from "../gnome/Meta.js";
import { createMockWindow } from "./mockWindow.js";
import { createWindowManagerFixture } from "./testFixtures.js";

/** A 1920x1080 monitor under the 32 px top bar. */
export const WORK_AREA = { x: 0, y: 32, width: 1920, height: 1048 };

const DROP_POINTS = {
  left: [0.1, 0.5],
  right: [0.9, 0.5],
  top: [0.5, 0.1],
  bottom: [0.5, 0.9],
  center: [0.5, 0.5],
};

/** The layout as nested {kind, children: [{child, weight}]}; a window is its letter. */
export function parseLayout(text) {
  const tokens = text.match(/[HVST]\[|\]|[A-Z](?!\[)|:[\d.]+/g) ?? [];
  if (tokens.join("") !== text.replaceAll(" ", "")) throw new Error(`not a layout: ${text}`);
  const node = () => {
    const token = tokens.shift();
    if (!token.endsWith("[")) return token;
    const children = [];
    while (tokens[0] !== "]") {
      const child = node();
      const weight = tokens[0]?.startsWith(":") ? Number(tokens.shift().slice(1)) : 1;
      children.push({ child, weight });
    }
    tokens.shift();
    return { kind: token[0], children };
  };
  return node();
}

const isWindow = (node) => typeof node === "string";
const firstWindow = (node) => (isWindow(node) ? node : firstWindow(node.children[0].child));

export class LayoutScreen {
  constructor(settings = {}) {
    this.windows = new Map();
    this.stack = [];
    this.focused = null;
    this._fakeTime();
    this.ctx = createWindowManagerFixture({
      settings: {
        "window-gap-size": 4,
        "auto-exit-tabbed": true,
        "dnd-center-layout": "tabbed",
        "preview-hint-enabled": true,
        ...settings,
      },
    });
    const { display, workspaces } = this.ctx;
    this.wm = this.ctx.windowManager;
    this.tree = this.wm.tree;
    workspaces[0].get_work_area_for_monitor = () => new Rectangle(WORK_AREA);
    display.get_focus_window.mockImplementation(() => this.focused);
    display.sort_windows_by_stacking.mockImplementation((windows) =>
      this.stack.filter((w) => windows.includes(w))
    );
    display.get_tab_list.mockImplementation(() => [...this.stack].reverse());
    display.get_workspace_manager.mockReturnValue(this.ctx.workspaceManager);
    global.get_window_actors = () => this.stack.map((w) => w.get_compositor_private());
    this.wm.allowDragDropTile = () => true;
    this.settle();
  }

  /** Forge's timeouts and idles wait for settle(), in the order they fall due. */
  _fakeTime() {
    this._sources = new Map();
    let lastId = 0;
    const add = (delay, callback) => {
      this._sources.set(++lastId, { due: this._now + delay, delay, callback });
      return lastId;
    };
    this._now = 0;
    this._spies = [
      vi.spyOn(GLib, "timeout_add").mockImplementation((_priority, ms, cb) => add(ms, cb)),
      vi.spyOn(GLib, "idle_add").mockImplementation((_priority, cb) => add(0, cb)),
      vi.spyOn(GLib, "source_remove").mockImplementation((id) => this._sources.delete(id)),
      vi.spyOn(GLib.Source, "remove").mockImplementation((id) => this._sources.delete(id)),
    ];
  }

  settle() {
    for (let runs = 0; this._sources.size > 0; runs++) {
      if (runs > 500) throw new Error("Forge keeps scheduling work");
      const [id, source] = [...this._sources].reduce((a, b) => (b[1].due < a[1].due ? b : a));
      this._now = Math.max(this._now, source.due);
      const again = source.callback();
      if (!again) this._sources.delete(id);
      else if (this._sources.has(id)) source.due = this._now + Math.max(source.delay, 1);
    }
  }

  cleanup() {
    this._spies.forEach((spy) => spy.mockRestore());
    this.ctx.cleanup();
  }

  // --- Doing ----------------------------------------------------------------------------

  open(letter, overrides = {}) {
    const metaWindow = createMockWindow({
      id: letter,
      title: letter,
      rect: { x: 560, y: 300, width: 800, height: 600 },
      workspace: this.ctx.workspaces[0],
      ...overrides,
    });
    // Mutter hands out a copy
    metaWindow.get_frame_rect = () => new Rectangle({ ...metaWindow._rect });
    metaWindow.get_work_area_for_monitor = () => new Rectangle(WORK_AREA);
    metaWindow.get_work_area_current_monitor = () => new Rectangle(WORK_AREA);
    Object.assign(metaWindow.get_compositor_private(), { meta_window: metaWindow, visible: true });
    metaWindow.focus = () => this._giveFocus(metaWindow);
    metaWindow.activate = metaWindow.focus;
    metaWindow.raise = () => {
      this.stack = [...this.stack.filter((w) => w !== metaWindow), metaWindow];
    };
    this.windows.set(letter, metaWindow);
    this.stack.push(metaWindow);
    this.wm.trackWindow(this.ctx.display, metaWindow);
    this._giveFocus(metaWindow);
    this.settle();
    return metaWindow;
  }

  _giveFocus(metaWindow) {
    if (this.focused === metaWindow) return;
    this.focused = metaWindow;
    metaWindow?.raise();
    metaWindow?.emit("focus", metaWindow);
  }

  focus(letter) {
    this._giveFocus(this.windows.get(letter));
    this.settle();
  }

  /** Focus the window and run a Forge command on it, as its shortcut does. */
  command(letter, name, action = {}) {
    this.focus(letter);
    this.wm.command({ name, ...action });
    this.settle();
  }

  close(letter) {
    const metaWindow = this.windows.get(letter);
    const actor = metaWindow.get_compositor_private();
    metaWindow.emit("unmanaging", metaWindow);
    this.windows.delete(letter);
    this.stack = this.stack.filter((w) => w !== metaWindow);
    if (this.focused === metaWindow) this._giveFocus(this.stack.at(-1) ?? null);
    metaWindow.emit("unmanaged", metaWindow);
    this.wm.windowDestroy(actor);
    this.settle();
  }

  minimize(letter) {
    this._setMinimized(letter, true);
  }

  unminimize(letter) {
    this._setMinimized(letter, false);
    this.focus(letter);
  }

  _setMinimized(letter, minimized) {
    const metaWindow = this.windows.get(letter);
    metaWindow.minimized = minimized;
    this.wm._onMinimizeChange(minimized ? "minimize" : "unminimize", { metaWindow });
    this.settle();
  }

  /** Float the window, or tile it again (Super+c). */
  float(letter) {
    this.command(letter, "FloatToggle", {
      mode: "float",
      x: "center",
      y: "center",
      width: 0.3,
      height: 0.3,
    });
  }

  split(letter, orientation) {
    this.command(letter, "Split", { orientation });
  }

  move(letter, direction) {
    this.command(letter, "Move", { direction });
  }

  swap(letter, direction) {
    this.command(letter, "Swap", { direction });
  }

  /** Drag `letter` and drop it on a side or the middle of `target`, or cancel the drag. */
  drop(letter, target, zone, { cancel = false } = {}) {
    this.focus(letter);
    const metaWindow = this.windows.get(letter);
    const from = metaWindow.get_frame_rect();
    const to = this.windows.get(target).get_frame_rect();
    const [fx, fy] = DROP_POINTS[zone];
    const point = [Math.floor(to.x + to.width * fx), Math.floor(to.y + to.height * fy), 0];
    const { display } = this.ctx;
    const { get_pointer: getPointer } = global;
    global.get_pointer = () => [from.x + from.width / 2, from.y + 10, 0];
    this.wm._handleGrabOpBegin(display, metaWindow, Meta.GrabOp.MOVING_UNCONSTRAINED);
    global.get_pointer = () => point;
    metaWindow.move_frame(true, point[0] - from.width / 2, point[1] - 10);
    metaWindow.emit("position-changed", metaWindow);
    this.preview = this._shownPreview();
    if (cancel) global.get_pointer = () => [from.x + from.width / 2, from.y + 10, 0];
    if (cancel) metaWindow.move_frame(true, from.x, from.y);
    this.wm._handleGrabOpEnd(display, metaWindow, Meta.GrabOp.MOVING_UNCONSTRAINED);
    this.settle();
    global.get_pointer = getPointer;
  }

  _shownPreview() {
    const hint = this.wm.grab
      ? this.wm.grab.preview
      : this.tree.findNode(this.focused)?.previewHint;
    return hint?.visible && hint.width > 0 ? hint : null;
  }

  /** Write a setting, as Preferences or a shortcut does. */
  set(key, value) {
    const { settings } = this.ctx;
    if (typeof value === "boolean") settings.set_boolean(key, value);
    else if (typeof value === "string") settings.set_string(key, value);
    else settings.set_uint(key, value);
    this.wm._onSettingsChanged(key);
    this.settle();
  }

  /** Open windows and arrange them as `text`, with commands; equal shares. */
  build(text) {
    const root = parseLayout(text);
    if (!"HV".includes(root.kind)) throw new Error("the monitor itself is a split");
    this._fill(root, null);
    const wrong = this.mismatch(text);
    if (wrong) throw new Error(`could not build ${wrong}`);
  }

  _fill({ kind, children }, wrapped) {
    const first = firstWindow(children[0].child);
    if (wrapped === null) {
      this.open(first);
      if (kind === "V") this.command(first, "LayoutToggle");
    } else {
      this.split(wrapped, kind === "V" ? "vertical" : "horizontal");
    }
    children.slice(1).forEach(({ child }) => this.open(firstWindow(child)));
    for (const { child } of children) if (!isWindow(child)) this._fill(child, firstWindow(child));
    // Last: a window in a group cannot be split
    if ("ST".includes(kind)) {
      const member = children.find(({ child }) => isWindow(child)).child;
      this.command(member, kind === "T" ? "LayoutTabbedToggle" : "LayoutStackedToggle");
    }
  }

  // --- Looking --------------------------------------------------------------------------

  /** The frames of the windows on screen, by letter: [x, y, width, height]. */
  frames() {
    return Object.fromEntries(
      [...this.windows]
        .filter(([, w]) => !w.minimized)
        .map(([letter, w]) => {
          const { x, y, width, height } = w.get_frame_rect();
          return [letter, [x, y, width, height]];
        })
    );
  }

  /** Where the tiles go: the work area without the screen-edge margins and one gap. */
  area() {
    const { settings } = this.ctx;
    const [top, bottom, left, right] = ["top", "bottom", "left", "right"].map(
      (side) => settings.get_uint(`window-margin-${side}`) ?? 0
    );
    const gap = this.gap();
    return [
      WORK_AREA.x + left + gap,
      WORK_AREA.y + top + gap,
      WORK_AREA.width - left - right - 2 * gap,
      WORK_AREA.height - top - bottom - 2 * gap,
    ];
  }

  gap() {
    const { settings } = this.ctx;
    return settings.get_uint("window-gap-size") * settings.get_uint("window-gap-size-increment");
  }

  /**
   * What of `text` the frames are not, or null. The place of every container is derived
   * from the frames in it: a split's children lie end to end from the first pixel to the
   * last, on the whole of the other axis; a group's all in one place, beside its title
   * bars. Which tiles take the pixels that do not divide evenly is left open, so a tile
   * may be off its exact share by a pixel per tile of its split, plus `tolerance`.
   */
  mismatch(text, tolerance = 0) {
    const { settings } = this.ctx;
    const frames = this.frames();
    const gap = this.gap();
    const bar = settings.get_boolean("showtab-decoration-enabled")
      ? settings.get_uint("stacked-tab-bar-height")
      : 0;
    const bottom = settings.get_string("tab-position") === "bottom";
    const fail = (message) => {
      throw new Error(message);
    };
    const place = (node) => {
      if (isWindow(node)) {
        const [x, y, width, height] = frames[node] ?? fail(`${node} is not on screen`);
        return [x - gap, y - gap, width + 2 * gap, height + 2 * gap];
      }
      const rects = node.children.map(({ child }) => place(child));
      const shown = JSON.stringify(rects);
      if ("ST".includes(node.kind)) {
        if (rects.some((r) => `${r}` !== `${rects[0]}`)) fail(`a group in two places: ${shown}`);
        const [x, y, width, height] = rects[0];
        const bars = bar * (node.kind === "S" ? rects.length : 1);
        return [x, bottom ? y : y - bars, width, height + bars];
      }
      const axis = node.kind === "H" ? 0 : 1;
      const other = 1 - axis;
      rects.forEach((rect, i) => {
        const before = rects[i - 1];
        if (before && rect[axis] !== before[axis] + before[axis + 2])
          fail(`not end to end: ${shown}`);
        if (rect[other] !== rects[0][other] || rect[other + 2] !== rects[0][other + 2])
          fail(`the other axis differs: ${shown}`);
      });
      const size = rects.reduce((sum, rect) => sum + rect[axis + 2], 0);
      const total = node.children.reduce((sum, { weight }) => sum + weight, 0);
      node.children.forEach(({ weight }, i) => {
        const exact = (size * weight) / total;
        if (Math.abs(rects[i][axis + 2] - exact) > rects.length + tolerance)
          fail(`child ${i + 1} is ${rects[i][axis + 2]} px, not ${Math.round(exact)}: ${shown}`);
      });
      const whole = [...rects[0]];
      whole[axis + 2] = size;
      return whole;
    };
    try {
      const whole = place(parseLayout(text));
      if (`${whole}` !== `${this.area()}`) fail(`${whole} does not fill ${this.area()}`);
    } catch (e) {
      return `${text}: ${e.message}\nframes: ${JSON.stringify(frames)}`;
    }
    return null;
  }
}
