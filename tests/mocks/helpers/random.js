/**
 * Seeded randomness for property and recorded tests. No Date.now or Math.random,
 * so one seed always replays the same session and a failure reproduces from its
 * printed seed.
 */

/** A deterministic PRNG (mulberry32): returns a function yielding floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One element of `arr`. */
export const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

/** An integer in [min, max]. */
export const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));

/** True with probability `p`. */
export const chance = (rng, p) => rng() < p;
