// Counts what a run of Forge executes (make e2e-coverage): adds istanbul's counters to the
// built extension in place. Usage: node instrument.mjs <built extension dir>
// The shell keeps the counts in globalThis.__forgeCoverage; coverage.py saves and reports them.
import fs from "fs";
import path from "path";
import { createInstrumenter } from "istanbul-lib-instrument";

const root = process.argv[2];
const instrumenter = createInstrumenter({
  esModules: true,
  compact: false,
  preserveComments: true,
  coverageVariable: "__forgeCoverage",
  coverageGlobalScope: "globalThis",
  coverageGlobalScopeFunc: false,
});

const files = fs
  .readdirSync(path.join(root, "lib"), { recursive: true })
  // The preferences window runs in a process of its own
  .filter((file) => file.endsWith(".js") && !file.startsWith("prefs"))
  .map((file) => path.join("lib", file));
for (const file of ["extension.js", ...files]) {
  const full = path.join(root, file);
  fs.writeFileSync(full, instrumenter.instrumentSync(fs.readFileSync(full, "utf8"), file));
}
