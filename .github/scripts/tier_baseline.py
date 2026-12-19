"""Checks a tier baseline: every shard report exists and names the commit it measured.

Used by tier-baseline.yml. The shards are the matrix rows of intake-tests.yml: four
integration shards, four parallel functional shards and the serial functional run. Each must
report exactly once, so a duplicated shard cannot stand in for a missing one.
"""

from __future__ import annotations

from collections import Counter
import itertools
import json
import os
from pathlib import Path
import sys

EXPECTED_SHARDS = (
    ("test:pg", "1/4"),
    ("test:pg", "2/4"),
    ("test:pg", "3/4"),
    ("test:pg", "4/4"),
    ("test:functional:parallel", "1/4"),
    ("test:functional:parallel", "2/4"),
    ("test:functional:parallel", "3/4"),
    ("test:functional:parallel", "4/4"),
    ("test:functional:serial", ""),
)
# Reports from before the functional rename still name the old scripts.
SCRIPT_ALIASES = {
    "test:process:parallel": "test:functional:parallel",
    "test:process:serial": "test:functional:serial",
}


def canonical_script(script: str) -> str:
    """The current name of a shard script, including a report written before the rename."""
    return SCRIPT_ALIASES.get(script, script)


def problems(
    report_dir: Path,
    expected_sha: str,
    expected_shards: tuple[tuple[str, str], ...] = EXPECTED_SHARDS,
    *,
    inventory: bool = False,
) -> list[str]:
    found: Counter[tuple[str, str]] = Counter()
    issues = []
    for metadata in sorted(report_dir.glob("*/shard.json")):
        shard = json.loads(metadata.read_text(encoding="utf-8"))
        found[(canonical_script(shard.get("script", "")), shard.get("shard", ""))] += 1
        name = shard.get("name", metadata.parent.name)
        if shard.get("sha") != expected_sha:
            issues.append(f"{name} measured {shard.get('sha')!r}, not {expected_sha}")
        # TODO(#882): a JUnit file cut short by a dead runner is accepted.
        if not (metadata.parent / "junit.xml").is_file():
            issues.append(f"{name} has no JUnit report")
        if inventory:
            report = metadata.parent / "inventory.jsonl"
            if not report.is_file() or not report.stat().st_size:
                issues.append(f"{name} has no inventory")
            else:
                # A row ends with a line feed; a name may hold any other line break.
                for line in report.read_text(encoding="utf-8").split("\n"):
                    if not line:
                        continue
                    row = json.loads(line)
                    if not (
                        row.get("names")
                        and row.get("file")
                        and row.get("type") in {"case", "suite"}
                        and row.get("outcome") in {"pass", "fail", "skip", "todo"}
                    ):
                        issues.append(f"{name} has an invalid inventory")
                        break
    expected = Counter(expected_shards)
    for key in sorted(set(expected) | set(found)):
        if found[key] != expected[key]:
            script, shard = key
            issues.append(
                f"{script} {shard or '(all)'}: {found[key]} reports, expected {expected[key]}"
            )
    return issues


def writes_inventory(manifest: str) -> bool:
    """Whether the measured checkout's tier scripts list their cases.

    A built-in-runner script names the list's variable itself. A Vitest script names nothing:
    its shared configuration always writes the list. The duration shard runner starts that
    same Vitest run.
    """
    if "INTAKE_TEST_INVENTORY" in manifest:
        return True
    try:
        scripts = json.loads(manifest).get("scripts", {})
    except (ValueError, AttributeError):
        return False
    tiers = [
        scripts.get(script) for script in sorted({name for name, _ in EXPECTED_SHARDS})
    ]
    return all(
        isinstance(script, str) and writes_vitest_inventory(script) for script in tiers
    )


def writes_vitest_inventory(script: str) -> bool:
    """Whether a package script starts Vitest, directly or through the duration shard runner."""
    words = script.split()
    if any(
        word == "vitest" and following == "run"
        for word, following in itertools.pairwise(words)
    ):
        return True
    return words[:2] == ["node", "scripts/run-duration-shard.cjs"] and len(words) == 3


def main() -> int:
    expected_sha = os.environ["EXPECTED_SHA"]
    expected = EXPECTED_SHARDS
    if os.environ.get("FAST") == "true":
        expected = (*expected, ("test", ""))
    package = Path(os.environ["MEASURED_PACKAGE"])
    inventory = writes_inventory(package.read_text(encoding="utf-8"))
    if not inventory:
        print("Older checkout. JUnit names only, no case inventory.")
    issues = problems(
        Path(os.environ["REPORT_DIR"]), expected_sha, expected, inventory=inventory
    )
    for issue in issues:
        print(issue, file=sys.stderr)
    if issues:
        return 1
    print(f"All {len(expected)} shard reports measured {expected_sha}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
