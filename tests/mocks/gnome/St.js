// Mock St (Shell Toolkit) namespace
import { withSignals } from "../helpers/signalMixin.js";
import { finalizeActor } from "../helpers/finalizeActor.js";

/**
 * Clutter refuses to add a child that has a parent (a critical, and the child
 * stays where it was): the double-parent bug (forge-bomy).
 */
export function _parentActor(child, parent) {
  if (child?._parent) {
    throw new Error("clutter_actor_add_child: assertion 'child->priv->parent == NULL' failed");
  }
  if (child) child._parent = parent;
}

export class Widget extends withSignals(class {}, { destroySignal: true, kind: "St.Widget" }) {
  constructor(params = {}) {
    super();
    this.name = params.name || "";
    this.style_class = params.style_class || "";
    this.visible = params.visible !== false;
  }

  get_style_class_name() {
    return this.style_class;
  }

  set_style_class_name(name) {
    this.style_class = name;
  }

  add_style_class_name(name) {
    if (!this.style_class.includes(name)) {
      this.style_class += ` ${name}`;
    }
  }

  remove_style_class_name(name) {
    this.style_class = this.style_class.replace(name, "").trim();
  }

  has_style_class_name(name) {
    return this.style_class.split(/\s+/).includes(name);
  }

  show() {
    this.visible = true;
  }

  hide() {
    this.visible = false;
  }

  // Clutter: emit `destroy` while the actor still works, destroy the children,
  // leave the parent. After that every method throws.
  destroy() {
    this.emit("destroy", this);
    for (const child of [...(this.children ?? [])]) child.destroy?.();
    this._parent?.remove_child(this);
    finalizeActor(this, `St.${this.constructor.name}`);
  }

  grab_key_focus() {
    // Mock: actor-level key focus is a no-op in tests
  }

  remove_all_transitions() {
    // Mock: no in-flight Clutter transitions to cancel in tests
  }

  get_parent() {
    return this._parent || null;
  }

  // St.Widget theme-node accessor. Tests don't compute real CSS, so return a stub
  // whose metrics are all zero (the decoration code reads border widths off it).
  get_theme_node() {
    return {
      get_border_width: () => 0,
      get_padding: () => 0,
    };
  }

  set_size(width, height) {
    this.width = width;
    this.height = height;
  }

  set_position(x, y) {
    this.x = x;
    this.y = y;
  }

  // Clutter.Actor.set_width: a fixed width overrides the preferred width; -1
  // unsets it. `width` stays the natural width tests assign.
  set_width(width) {
    this.fixedWidth = width < 0 ? null : width;
  }

  // Clutter.Actor.set_height: a fixed height overrides the preferred height;
  // -1 unsets it. `height` stays the natural height tests assign.
  set_height(height) {
    this.fixedHeight = height < 0 ? null : height;
  }

  // Clutter.Actor preferred-size queries: return [min, natural].
  get_preferred_width(_forHeight) {
    return [0, this.fixedWidth ?? this.width ?? 0];
  }

  get_preferred_height(_forWidth) {
    const height = this.fixedHeight ?? this.height ?? 0;
    return [0, height];
  }

  // Clutter.Actor.ease: apply final values immediately and run onComplete
  // synchronously unless a test overrides this to control timing.
  ease(params = {}) {
    for (const [key, value] of Object.entries(params)) {
      if (key === "duration" || key === "mode" || key === "onComplete") continue;
      this[key] = value;
    }
    if (typeof params.onComplete === "function") params.onComplete();
  }
}

export class Bin extends Widget {
  constructor(params = {}) {
    super(params);
    this.child = params.child || null;
    this.children = [];
  }

  set_child(child) {
    this.child = child;
  }

  get_child() {
    return this.child;
  }

  add_child(child) {
    _parentActor(child, this);
    this.children.push(child);
  }

  remove_child(child) {
    const index = this.children.indexOf(child);
    if (index !== -1) {
      this.children.splice(index, 1);
      child._parent = null;
    }
  }

  get_children() {
    return [...this.children];
  }

  get_child_at_index(index) {
    return this.children[index] || null;
  }

  contains(child) {
    return this.children.includes(child);
  }
}

export const PolicyType = { ALWAYS: 0, AUTOMATIC: 1, NEVER: 2, EXTERNAL: 3 };

// GNOME 46+ sets the child with set_child() (from Bin here); GNOME 45 with
// add_actor() (ClutterContainer).
export class ScrollView extends Bin {
  add_actor(child) {
    this.child = child;
  }
}

export class BoxLayout extends Widget {
  constructor(params = {}) {
    super(params);
    this.children = [];
    // Keep the raw construct params so tests can assert which properties were
    // passed (GNOME 51 removed `vertical`; passing it there throws).
    this.constructParams = params;
    // `vertical` (GNOME <= 50) and `orientation` (Clutter.Orientation, 0 =
    // HORIZONTAL, 1 = VERTICAL; GNOME 48+) are plain, independent fields that
    // record what production code wrote, so a test can tell which property was
    // used. Which one is valid on which release is Compat.stBoxOrientation's
    // job (compat.test.js); production code must go through it.
    this.vertical = params.vertical ?? false;
    this.orientation = params.orientation ?? 0;
  }

  add_child(child) {
    _parentActor(child, this);
    this.children.push(child);
  }

  remove_child(child) {
    const index = this.children.indexOf(child);
    if (index !== -1) {
      this.children.splice(index, 1);
      child._parent = null;
    }
  }

  get_children() {
    return [...this.children];
  }

  get_child_at_index(index) {
    return this.children[index] || null;
  }

  contains(child) {
    return this.children.includes(child);
  }

  destroy_all_children() {
    // Mirror Clutter: destroy and detach every child.
    for (const child of [...this.children]) {
      child.destroy?.();
      this.remove_child(child);
    }
  }
}

export class Label extends Widget {
  constructor(params = {}) {
    super(params);
    this.text = params.text || "";
    this.clutter_text = { line_wrap: false, ellipsize: 3 };
  }

  get_text() {
    return this.text;
  }

  set_text(text) {
    this.text = text;
  }
}

export class Button extends Widget {
  constructor(params = {}) {
    super(params);
    this._signalKind = "St.Button";
    this.label = params.label || "";
  }
}

// Module-level scale factor so tests can simulate HiDPI. get_for_stage returns a
// fresh instance per call, so the getter must read this shared var (not a field).
let _scaleFactor = 1;
export function __setScaleFactor(value) {
  _scaleFactor = value;
}
export function __resetScaleFactor() {
  _scaleFactor = 1;
}

export class ThemeContext {
  static get_for_stage(stage) {
    return new ThemeContext();
  }

  get_theme() {
    return {
      load_stylesheet: () => {},
      unload_stylesheet: () => {},
    };
  }

  get scale_factor() {
    return _scaleFactor;
  }
}

export class Icon extends Widget {
  constructor(params = {}) {
    super(params);
    this.gicon = params.gicon || null;
    this.icon_name = params.icon_name || "";
    this.icon_size = params.icon_size || 16;
  }
}

export const Side = { TOP: 0, RIGHT: 1, BOTTOM: 2, LEFT: 3 };

export default {
  Widget,
  Bin,
  BoxLayout,
  ScrollView,
  PolicyType,
  Label,
  Button,
  ThemeContext,
  Icon,
  Side,
  __setScaleFactor,
  __resetScaleFactor,
};
