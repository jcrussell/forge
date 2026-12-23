"""Which statements and branches of Forge a run executes in the real shell.

`make e2e-coverage` instruments the built extension (instrument.mjs) and sets
FORGE_E2E_COVERAGE; conftest.py then saves the shell's counters after each test, and this
file, run as a script, prints them per file:

    python3 tests/e2e/framework/coverage.py e2e-results/coverage

Several directories give the coverage of all of them together. A line that runs is not a
line that is checked, so this finds what no test reaches and is no goal for CI.
"""

import json
import sys
from pathlib import Path

_SAVE = """
(() => {
  const files = globalThis.__forgeCoverage;
  const out = {};
  for (const [name, { s, b, f, fnMap }] of Object.entries(files))
    out[name] = {
      statements: Object.values(s),
      branches: Object.values(b).flat(),
      functions: Object.values(f),
      names: Object.values(fnMap).map((fn) => `${fn.name}:${fn.loc.start.line}`),
    };
  imports.gi.GLib.file_set_contents(%s, JSON.stringify(out));
  return 'ok';
})()
"""


def save(shell_proxy, path: Path) -> None:
    """Write the counters of the running shell, as they are now, to `path`."""
    path.parent.mkdir(exist_ok=True)
    shell_proxy.eval(_SAVE % json.dumps(str(path)))


def report(directories) -> None:
    """Print the statements, branches and functions the runs reached, and those they did not."""
    hit = {}
    for saved in sorted(path for d in directories for path in Path(d).glob("*.json")):
        for name, counts in json.loads(saved.read_text()).items():
            total = hit.setdefault(name, counts)
            for kind in ("statements", "branches", "functions"):
                total[kind] = [max(pair) for pair in zip(total[kind], counts[kind])]

    if not hit:
        sys.exit("no coverage saved in " + " ".join(map(str, directories)))

    def line(label, files):
        cells = []
        for kind in ("statements", "branches", "functions"):
            counts = [n for f in files for n in f[kind]]
            share = 100 * sum(n > 0 for n in counts) / len(counts) if counts else 100
            cells.append(f"{share:10.1f}%")
        print(f"{label:44}", *cells)

    print(f"{'file':44} {'statements':>11} {'branches':>11} {'functions':>11}")
    for name in sorted(hit):
        line(name, [hit[name]])
    line("all", hit.values())
    print("\nFunctions no test enters:")
    for name in sorted(hit):
        missed = [n for n, count in zip(hit[name]["names"], hit[name]["functions"]) if not count]
        if missed:
            print(f"  {name}: {', '.join(missed)}")


if __name__ == "__main__":
    report(sys.argv[1:])
