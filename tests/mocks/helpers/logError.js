/**
 * GJS's logError (the shell prints a CRITICAL with the stack trace), as a
 * record of what the test logged: tests/setup.js installs it and fails a test
 * that logged anything, as the e2e fuzz fails on one in the shell log.
 */

/** @type {{message: string, error: unknown}[]} */
const logged = [];

/**
 * @param {unknown} error
 * @param {string} [message]
 */
export function logError(error, message = "") {
  logged.push({ message, error });
}

/**
 * What was logged since the test started (or since the last call), which the
 * test then no longer fails on: for a test that makes Forge log on purpose.
 */
export function takeLoggedErrors() {
  return logged.splice(0);
}
