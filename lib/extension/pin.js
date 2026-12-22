/**
 * Who holds a window's always-on-top pin (Meta.Window.make_above), as Forge
 * sees it. The value lives in the window's record (Utils.windowState), so it
 * outlives a tree reload; a window without one is NONE.
 *
 * NONE      Forge holds no pin. The window may still be above: that pin is
 *           the user's ("Always on Top" in the window menu).
 * FORGE     Forge pinned this float (float-always-on-top-enabled).
 * DEMOTED   Forge's pin on this float is lowered while it, or a window on its
 *           monitor, is fullscreen (forge-zo4, Bug #289); it comes back when
 *           that ends.
 * TRANSIENT The 50 ms pin Forge gives a window it focuses on Wayland (Bug
 *           #416); its timer takes it off (forge-ph7f).
 *
 * Forge holds the window above in FORGE and TRANSIENT only (holdsPin).
 * Utils.setPin moves a window's state and makes Mutter match it.
 *
 * `nextPin` is pure. An event that does not list a state leaves it, and
 * Utils.setPin then leaves the window alone; the caller checks what the
 * table cannot see (the setting, a user's pin, whether the window or its
 * monitor is fullscreen) before it sends one.
 */
import { createEnum } from "./enum.js";

export const PIN = createEnum(["NONE", "FORGE", "DEMOTED", "TRANSIENT"]);

const { NONE, FORGE, DEMOTED, TRANSIENT } = PIN;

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
  // is on (the float setter). A focus pin, held or taken off by the user
  // (forge-s7d1), and a pin lowered for a fullscreen window, become Forge's
  // float pin; the fullscreen reconcile that follows in the render lowers it
  // again if it must.
  float: { [NONE]: FORGE, [FORGE]: FORGE, [DEMOTED]: FORGE, [TRANSIENT]: FORGE },
  // The same for a float that is itself fullscreen: the pin is held lowered
  // until it leaves fullscreen (Bug #289, forge-bidd)
  "float-fullscreen": {
    [NONE]: DEMOTED,
    [FORGE]: DEMOTED,
    [DEMOTED]: DEMOTED,
    [TRANSIENT]: DEMOTED,
  },
  // A float tiles: Forge's pin goes, a lowered one included, or a later user
  // pin would be taken for Forge's (forge-dq9b)
  tile: LIFT,
  // A pinned float is fullscreen, or a window on its monitor is (forge-zo4).
  // A lowered float the user pins is lowered again, the user's pin taken for
  // Forge's (forge-q4q8).
  "fullscreen-up": { [FORGE]: DEMOTED, [DEMOTED]: DEMOTED },
  // Neither is fullscreen any more, or float-always-on-top is off
  "fullscreen-gone": { [DEMOTED]: FORGE },
  // _activate on Wayland, of a window that is not above and not lowered
  // under a fullscreen window (forge-dq9b), and its 50 ms timer. A Forge
  // float pin the user took off comes back as Forge's, which the timer leaves.
  "focus-pin": { [NONE]: TRANSIENT, [FORGE]: FORGE, [TRANSIENT]: TRANSIENT },
  "focus-pin-timeout": { [TRANSIENT]: NONE },
  // float-always-on-top-enabled is turned off; the user's pins stay (forge-q729)
  "setting-off": LIFT,
  // With tiling off, the window floats for no reason of its own (forge-74yh)
  "tiling-off": LIFT,
  // Forge stops managing the window (forge-e85)
  untrack: LIFT,
  // Mutter unmanaged the window: its focus pin went with it
  unmanaged: { [TRANSIENT]: NONE },
  // Forge is disabled: every pin it holds goes (forge-74yh, forge-ph7f)
  disable: { [FORGE]: NONE, [DEMOTED]: NONE, [TRANSIENT]: NONE },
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
  return pin === FORGE || pin === TRANSIENT;
}

/**
 * Whether a window's always-on-top is the user's own pin: above while Forge
 * holds none. The float setter leaves such a window alone (forge-s7d1). A
 * user pin set while Forge holds TRANSIENT (the 50 ms focus pin) cannot be
 * told apart from Forge's and is taken for it.
 * @param {string} pin
 * @param {boolean} above
 */
export function userPinned(pin, above) {
  return above && !holdsPin(pin);
}
