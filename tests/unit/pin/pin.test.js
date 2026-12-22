import { describe, it, expect } from "vitest";
import { PIN, PIN_TABLE, nextPin, holdsPin, userPinned } from "../../../lib/extension/pin.js";

const { NONE, FORGE, DEMOTED, TRANSIENT } = PIN;
const STATES = [NONE, FORGE, DEMOTED, TRANSIENT];

// Every (state, event) pair, written out: the next state, or "-" where the
// event does not apply and leaves the state and the window alone. A change to
// the pin's behaviour changes a cell here.
// prettier-ignore
const EXPECTED = {
  //                     NONE       FORGE    DEMOTED  TRANSIENT
  float:              [FORGE,     FORGE,   FORGE,   FORGE],
  "float-fullscreen": [DEMOTED,   DEMOTED, DEMOTED, DEMOTED],
  tile:               ["-",       NONE,    NONE,    "-"],
  "fullscreen-up":    ["-",       DEMOTED, DEMOTED, "-"],
  "fullscreen-gone":  ["-",       "-",     FORGE,   "-"],
  "focus-pin":        [TRANSIENT, FORGE,   "-",     TRANSIENT],
  "focus-pin-timeout":["-",       "-",     "-",     NONE],
  "setting-off":      ["-",       NONE,    NONE,    "-"],
  "tiling-off":       ["-",       NONE,    NONE,    "-"],
  untrack:            ["-",       NONE,    NONE,    "-"],
  unmanaged:          ["-",       "-",     "-",     NONE],
  disable:            ["-",       NONE,    NONE,    NONE],
};

describe("pin.js: the pin state machine", () => {
  it("has a row for every event and no other", () => {
    expect(Object.keys(PIN_TABLE).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  describe.each(Object.entries(EXPECTED))("%s", (event, row) => {
    it.each(STATES.map((state, i) => [state, row[i]]))("%s -> %s", (state, expected) => {
      expect(state in PIN_TABLE[event]).toBe(expected !== "-");
      expect(nextPin(state, event)).toBe(expected === "-" ? state : expected);
    });
  });

  it("throws on an unknown event", () => {
    expect(() => nextPin(NONE, "nope")).toThrow(/unknown pin event/);
  });

  it("holds the window above in FORGE and TRANSIENT only", () => {
    expect(STATES.filter(holdsPin)).toEqual([FORGE, TRANSIENT]);
  });

  it("reads an above window as the user's pin unless Forge holds one", () => {
    expect(STATES.filter((pin) => userPinned(pin, true))).toEqual([NONE, DEMOTED]);
    expect(STATES.filter((pin) => userPinned(pin, false))).toEqual([]);
  });
});
