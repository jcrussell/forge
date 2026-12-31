import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { buildContract, classesWithoutInstance } from "../../mocks/helpers/shellContract.js";
import { SHELL_SIGNALS } from "../../mocks/helpers/shellSignals.js";

/**
 * The e2e contract test reads the mocks' members and signals from
 * tests/e2e/framework/mock-contract.json. `make e2e-contract` writes that file
 * by running this test with FORGE_CONTRACT_OUT set to its path (the mocks load
 * only under vitest).
 */
describe("the mock contract", () => {
  it("lists each mock object's members and the signals of its kind", () => {
    const contract = buildContract();
    expect(contract["Meta.Window"].real).toBe("window");
    expect(contract["Meta.Window"].members).toContain("get_frame_rect");
    expect(contract["Meta.Window"].signals).toEqual(SHELL_SIGNALS["Meta.Window"]);
    expect(contract["Meta.GrabOp"].members).toContain("MOVING");
    // A JS emitter has no signal list; the file still carries the key
    expect(JSON.parse(JSON.stringify(contract))["Main.overview"].signals).toEqual([]);
    if (process.env.FORGE_CONTRACT_OUT) {
      fs.writeFileSync(process.env.FORGE_CONTRACT_OUT, JSON.stringify(contract, null, 2));
    }
  });

  it("names a mock class with instance members that no listed object is an instance of", () => {
    class Listed {
      get_x() {}
    }
    class Unlisted {
      get_y() {}
    }
    class StaticsOnly {
      static get_default() {}
    }
    const namespaces = { Meta: { Listed, Unlisted, StaticsOnly, SomeEnum: { A: 0 } } };
    expect(classesWithoutInstance(namespaces, [new Listed()])).toEqual(["Meta.Unlisted"]);
  });
});
