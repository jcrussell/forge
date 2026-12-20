/*
 * This file is part of the Forge extension for GNOME
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

import GLib from "gi://GLib";

/**
 * The GLib timeouts and idles one owner has scheduled, by key.
 *
 * A key names one piece of deferred work ("render", "reload", a Meta.Window for
 * work that is per window). Scheduling a key that is already scheduled replaces
 * it, so a caller that wants to keep the earlier one checks has() first.
 *
 * A key stays scheduled until its callback returns, whether it returns normally
 * or throws, so a failed callback cannot leave a key that blocks every later
 * request. clearAll() in the owner's teardown removes whatever is left.
 */
export class Timers {
  /** @type {Map<unknown, {id: number}>} */
  #sources = new Map();

  /** Whether `key` is scheduled or its callback is running. */
  has(key) {
    return this.#sources.has(key);
  }

  /** The keys that are scheduled or running. */
  keys() {
    return [...this.#sources.keys()];
  }

  /**
   * Run `callback` after `delayMs`. It runs again each `delayMs` for as long as
   * it returns GLib.SOURCE_CONTINUE.
   * @param {unknown} key
   * @param {number} delayMs
   * @param {() => boolean | void} callback
   */
  timeout(key, delayMs, callback) {
    this.#schedule(key, callback, (run) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, run));
  }

  /**
   * Run `callback` when the main loop is idle. It runs again on each idle for as
   * long as it returns GLib.SOURCE_CONTINUE.
   * @param {unknown} key
   * @param {number} priority a GLib.PRIORITY_* value
   * @param {() => boolean | void} callback
   */
  idle(key, priority, callback) {
    this.#schedule(key, callback, (run) => GLib.idle_add(priority, run));
  }

  /** Cancel `key`. Safe for a key that is not scheduled, and from its own callback. */
  clear(key) {
    const source = this.#sources.get(key);
    if (!source) return;
    this.#sources.delete(key);
    GLib.Source.remove(source.id);
  }

  clearAll() {
    for (const key of this.keys()) this.clear(key);
  }

  #schedule(key, callback, add) {
    this.clear(key);
    const source = { id: 0 };
    this.#sources.set(key, source);
    try {
      source.id = add(() => {
        let again = false;
        try {
          // A callback that cleared or rescheduled its own key has ended this source
          again = callback() === GLib.SOURCE_CONTINUE && this.#sources.get(key) === source;
        } finally {
          if (!again && this.#sources.get(key) === source) this.#sources.delete(key);
        }
        return again;
      });
    } catch (e) {
      // A key whose source GLib never took would read as scheduled for good
      this.#sources.delete(key);
      throw e;
    }
  }
}
