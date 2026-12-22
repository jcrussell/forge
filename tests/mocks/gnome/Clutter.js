// Mock Clutter namespace
import { withSignals } from "../helpers/signalMixin.js";

export class Actor extends withSignals(class {}, { destroySignal: true, kind: "Clutter.Actor" }) {
  constructor(params = {}) {
    super();
    this.name = params.name || "";
    this.x = params.x || 0;
    this.y = params.y || 0;
    this.width = params.width || 0;
    this.height = params.height || 0;
    this.visible = params.visible !== false;
    this.reactive = params.reactive !== false;
  }

  get_width() {
    return this.width;
  }

  set_width(width) {
    this.width = width;
  }

  get_height() {
    return this.height;
  }

  set_height(height) {
    this.height = height;
  }

  set_position(x, y) {
    this.x = x;
    this.y = y;
  }

  set_size(width, height) {
    this.width = width;
    this.height = height;
  }

  show() {
    this.visible = true;
  }

  hide() {
    this.visible = false;
  }

  destroy() {
    this.emit("destroy", this);
  }
}

export const ActorAlign = {
  FILL: 0,
  START: 1,
  CENTER: 2,
  END: 3,
};

export const Orientation = {
  HORIZONTAL: 0,
  VERTICAL: 1,
};

export const AnimationMode = {
  LINEAR: 0,
  EASE_OUT_QUAD: 1,
};

export const PickMode = {
  NONE: 0,
  REACTIVE: 1,
  ALL: 2,
};

export const BUTTON_PRIMARY = 1;
export const BUTTON_MIDDLE = 2;

// Clutter key symbol + event-handler return constants used by the cheatsheet.
export const KEY_Escape = 0xff1b;
export const EVENT_STOP = true;
export const EVENT_PROPAGATE = false;

// Import vi from vitest for spying
import { vi } from "vitest";

// Mock Clutter backend and seat for pointer warping
export class Seat {
  constructor() {
    this.warp_pointer = vi.fn();
  }
}

export class Backend {
  constructor() {
    this._seat = new Seat();
  }

  get_default_seat() {
    return this._seat;
  }
}

const _defaultBackend = new Backend();
const _defaultSeat = _defaultBackend.get_default_seat();

export function get_default_backend() {
  return _defaultBackend;
}

// Export the default seat so tests can access and verify calls
export { _defaultSeat as mockSeat };

export default {
  Actor,
  ActorAlign,
  Orientation,
  AnimationMode,
  PickMode,
  BUTTON_PRIMARY,
  BUTTON_MIDDLE,
  KEY_Escape,
  EVENT_STOP,
  EVENT_PROPAGATE,
  Seat,
  Backend,
  get_default_backend,
  mockSeat: _defaultSeat,
};
