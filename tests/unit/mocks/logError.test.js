import { describe, it, expect } from "vitest";
import { takeLoggedErrors } from "../../mocks/helpers/logError.js";

/**
 * tests/setup.js installs GJS's logError as a recorder and fails a test that
 * logged anything it did not take: in the shell the error is a CRITICAL the e2e
 * fuzz fails on, so a unit test must not pass over it.
 */
describe("logError", () => {
  it.fails("fails a test that logged an error", () => {
    logError(new Error("boom"), "Forge: a handler");
  });

  it("does not fail a test that took what it logged", () => {
    const error = new Error("boom");
    logError(error, "Forge: a handler");
    expect(takeLoggedErrors()).toEqual([{ message: "Forge: a handler", error }]);
  });
});
