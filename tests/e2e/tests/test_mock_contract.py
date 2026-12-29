"""The unit-test mocks claim nothing the shell lacks.

The vitest suite runs Forge against mocks of Mutter and the shell
(tests/mocks/). A mock that has a method, property or signal the real object
does not have lets code that calls it pass every unit test and throw in the
shell. framework/mock-contract.json lists what the mocks define. It is not
committed: `make e2e-contract` (part of `make e2e-build`) writes it from
tests/mocks/helpers/shellContract.js. This test looks each name up on the real
object of the GNOME version it runs on.

A member or signal with a version range (the entry's "versions") must exist inside the
range and be absent outside it. A "knownMissing" name is one lib/ uses although
the shell lacks it; it names the bead, and fails here once it exists.

It does not check the reverse (the mocks cover only what Forge uses), nor
arguments or return values.
"""

import json
import re
import subprocess
from pathlib import Path

import framework
from framework.shell_proxy import ShellProxyError

CONTRACT_FILE = Path(framework.__file__).parent / "mock-contract.json"


def _shell_major() -> int:
    version = subprocess.run(
        ["gnome-shell", "--version"], capture_output=True, text=True, check=True
    ).stdout
    return int(re.search(r"(\d+)", version).group(1))


def _in_range(major: int, version_range: list) -> bool:
    since, until = version_range
    return (since is None or major >= since) and (until is None or major <= until)


def test_mocks_define_only_what_the_shell_has(shell_proxy, test_window):
    assert CONTRACT_FILE.exists(), f"{CONTRACT_FILE} is missing: run `make e2e-contract`"
    major = _shell_major()
    problems = []
    for name, entry in json.loads(CONTRACT_FILE.read_text()).items():
        try:
            presence = shell_proxy.mock_contract_presence(
                entry["real"], entry["members"], entry["signals"]
            )
        except ShellProxyError as e:
            problems.append(f"{name}: cannot reach the real object ({entry['real']}): {e}")
            continue
        if not isinstance(presence, dict):
            problems.append(f"{name}: cannot reach the real object ({entry['real']}): {presence}")
            continue
        for member, present in presence["members"].items():
            expected = _in_range(major, entry["versions"].get(member, [None, None]))
            if present and not expected:
                problems.append(f"{name}.{member}: listed as absent on GNOME {major}, but exists")
            elif expected and not present:
                problems.append(f"{name}.{member}: the mock has it, GNOME {major} does not")
        for signal, present in presence["signals"].items():
            bead = entry["knownMissing"].get(signal)
            if bead and present:
                problems.append(f"{name}: '{signal}' is exempt as missing ({bead}), but exists")
            expected = _in_range(major, entry["versions"].get(signal, [None, None]))
            if present and not expected:
                problems.append(f"{name}: signal '{signal}' listed as absent on GNOME {major}")
            elif not bead and expected and not present:
                problems.append(f"{name}: no signal '{signal}' on GNOME {major}")
    assert not problems, f"{len(problems)} mock/shell mismatches:\n" + "\n".join(problems)
