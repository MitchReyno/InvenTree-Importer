"""Checks a tier baseline: every shard report exists and names the commit it measured.

Used by tier-baseline.yml. The seven shards are the four PostgreSQL shards, the two parallel
process shards and the serial process run that intake-database.yml defines.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import sys

EXPECTED_SHARDS = 7


def problems(
    report_dir: Path, expected_sha: str, expected_shards: int = EXPECTED_SHARDS
) -> list[str]:
    found = []
    issues = []
    for metadata in sorted(report_dir.glob("*/shard.json")):
        shard = json.loads(metadata.read_text(encoding="utf-8"))
        found.append(shard)
        name = shard.get("name", metadata.parent.name)
        if shard.get("sha") != expected_sha:
            issues.append(f"{name} measured {shard.get('sha')!r}, not {expected_sha}")
        if not (metadata.parent / "junit.xml").is_file():
            issues.append(f"{name} has no JUnit report")
    if len(found) != expected_shards:
        issues.append(f"{len(found)} shard reports, expected {expected_shards}")
    return issues


def main() -> int:
    expected_sha = os.environ["EXPECTED_SHA"]
    issues = problems(Path(os.environ["REPORT_DIR"]), expected_sha)
    for issue in issues:
        print(issue, file=sys.stderr)
    if issues:
        return 1
    print(f"All {EXPECTED_SHARDS} shard reports measured {expected_sha}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
