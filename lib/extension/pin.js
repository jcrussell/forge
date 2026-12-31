/**
 * Who holds a window's always-on-top pin (Meta.Window.make_above), as Forge
 * sees it. The value lives in the window's record (Utils.windowState), so it
 * outlives a tree reload; a window without one is NONE.
 *
 * NONE      Forge holds no pin. The window may still be above: that pin is
 *           the user's ("Always on Top" in the window menu).
 * FORGE     Forge pinned this float (float-always-on-top-enabled).
 * DEMOTED   Forge's pin on this float is lowered while it is fullscreen, or a
 *           fullscreen window covers it (forge-zo4, Bug #289); it comes back
 *           when that ends.
 *
 * Forge holds the window above in FORGE only (holdsPin).
 * Utils.setPin moves a window's state and makes Mutter match it.
 *
 * `nextPin` is pure. An event that does not list a state leaves it, and
 * Utils.setPin then leaves the window alone; the caller checks what the
 * table cannot see (the setting, a user's pin, whether the window or its
 * monitor is fullscreen) before it sends one.
 */
import { createEnum } from "./enum.js";

export const PIN = createEnum(["NONE", "FORGE", "DEMOTED"]);

const { NONE, FORGE, DEMOTED } = PIN;

/** The row of an event that lifts Forge's float pin, a lowered one included. */
const LIFT = Object.freeze({ [FORGE]: NONE, [DEMOTED]: NONE });

/**
 * The transitions, by event: {state: next}. A state an event does not list
 * keeps its value. A state listed as itself is applied again: Forge pins the
 * window again if the user took its pin off.
 * @type {Readonly<Record<string, Readonly<Partial<Record<string, string>>>>>}
 */
export const PIN_TABLE = Object.freeze({
  // A float the user has not pinned (userPinned) while float-always-on-top
  // is on (the float setter, on every render). A pin lowered for a fullscreen
  // window stays lowered: the fullscreen reconcile that follows restores it
  // (fullscreen-gone). Raised here, it would be lowered again on each render,
  // and its notify::above would ask for another (forge-5ejd).
  float: { [NONE]: FORGE, [FORGE]: FORGE },
  // The same for a float that is itself fullscreen: the pin is held lowered
  // until it leaves fullscreen (Bug #289, forge-bidd)
  "float-fullscreen": { [NONE]: DEMOTED, [FORGE]: DEMOTED, [DEMOTED]: DEMOTED },
  // A float tiles: Forge's pin goes, a lowered one included, or a later user
  // pin would be taken for Forge's (forge-dq9b)
  tile: LIFT,
  // A pinned float is fullscreen, or a fullscreen window covers it (forge-zo4)
  "fullscreen-up": { [FORGE]: DEMOTED },
  // The user pins a float whose pin Forge has lowered: the pin is the user's, over
  // the fullscreen window and after it (forge-q4q8). Mutter has it already
  // (Utils.takeUserPin).
  "user-pin": { [DEMOTED]: NONE },
  // Neither is so any more, or float-always-on-top is off
  "fullscreen-gone": { [DEMOTED]: FORGE },
  // float-always-on-top-enabled is turned off; the user's pins stay (forge-q729)
  "setting-off": LIFT,
  // With tiling off, the window floats for no reason of its own (forge-74yh)
  "tiling-off": LIFT,
  // Forge stops managing the window (forge-e85)
  untrack: LIFT,
  // Forge is disabled: every pin it holds goes (forge-74yh)
  disable: LIFT,
});

/**
 * @param {string} pin a PIN value
 * @param {string} event a key of PIN_TABLE
 * @returns {string} the next PIN value
 */
export function nextPin(pin, event) {
  const row = PIN_TABLE[event];
  if (!row) throw new Error(`unknown pin event ${event}`);
  return row[pin] ?? pin;
}

/**
 * Whether Forge holds the window above in this state.
 * @param {string} pin
 */
export function holdsPin(pin) {
  return pin === FORGE;
}

/**
 * Whether a window's always-on-top is the user's own pin: above while Forge
 * holds none. The float setter leaves such a window alone (forge-s7d1).
 * @param {string} pin
 * @param {boolean} above
 */
export function userPinned(pin, above) {
  return above && !holdsPin(pin);
}
