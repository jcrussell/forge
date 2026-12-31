import { describe, it, expect } from "vitest";
import { runTitleBarSession } from "../../mocks/helpers/titleBarSession.js";

const SEEDS = Array.from(
  { length: Number(process.env.SEEDS ?? 60) },
  (_, i) => 0x7ab5 + i * 0x9e37
);

describe("WindowManager - title bar session fuzzer", () => {
  for (const seed of SEEDS) {
    it(`keeps one owner per tab and strip for seed ${seed}`, () => {
      expect(runTitleBarSession(seed)).toEqual([]);
    });
  }
});
