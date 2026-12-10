"""Checks a tier baseline: every shard report exists and names the commit it measured.

Used by tier-baseline.yml. The shards are the matrix rows of intake-database.yml: four
PostgreSQL shards, two parallel process shards and the serial process run. Each must report
exactly once, so a duplicated shard cannot stand in for a missing one.
"""

from __future__ import annotations

from collections import Counter
import json
import os
from pathlib import Path
import sys

EXPECTED_SHARDS = (
    ("test:pg", "1/4"),
    ("test:pg", "2/4"),
    ("test:pg", "3/4"),
    ("test:pg", "4/4"),
    ("test:process:parallel", "1/2"),
    ("test:process:parallel", "2/2"),
    ("test:process:serial", ""),
)


def problems(
    report_dir: Path,
    expected_sha: str,
    expected_shards: tuple[tuple[str, str], ...] = EXPECTED_SHARDS,
) -> list[str]:
    found: Counter[tuple[str, str]] = Counter()
    issues = []
    for metadata in sorted(report_dir.glob("*/shard.json")):
        shard = json.loads(metadata.read_text(encoding="utf-8"))
        found[(shard.get("script", ""), shard.get("shard", ""))] += 1
        name = shard.get("name", metadata.parent.name)
        if shard.get("sha") != expected_sha:
            issues.append(f"{name} measured {shard.get('sha')!r}, not {expected_sha}")
        if not (metadata.parent / "junit.xml").is_file():
            issues.append(f"{name} has no JUnit report")
    expected = Counter(expected_shards)
    for key in sorted(set(expected) | set(found)):
        if found[key] != expected[key]:
            script, shard = key
            issues.append(
                f"{script} {shard or '(all)'}: {found[key]} reports, expected {expected[key]}"
            )
    return issues


def main() -> int:
    expected_sha = os.environ["EXPECTED_SHA"]
    issues = problems(Path(os.environ["REPORT_DIR"]), expected_sha)
    for issue in issues:
        print(issue, file=sys.stderr)
    if issues:
        return 1
    print(f"All {len(EXPECTED_SHARDS)} shard reports measured {expected_sha}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
