from __future__ import annotations

import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest

from tier_baseline import problems

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
SHA = "a" * 40


def write_shards(directory: Path, shas: list[str], junit: bool = True) -> None:
    for index, sha in enumerate(shas):
        shard = directory / f"intake-shard-{index}"
        shard.mkdir()
        (shard / "shard.json").write_text(
            json.dumps({"name": f"shard {index}", "sha": sha})
        )
        if junit:
            (shard / "junit.xml").write_text("<testsuites/>")


class TierBaselineTests(unittest.TestCase):
    def test_seven_reports_from_the_measured_commit_pass(self):
        with TemporaryDirectory() as directory:
            write_shards(Path(directory), [SHA] * 7)
            self.assertEqual(problems(Path(directory), SHA), [])

    def test_a_missing_shard_fails(self):
        with TemporaryDirectory() as directory:
            write_shards(Path(directory), [SHA] * 6)
            self.assertEqual(
                problems(Path(directory), SHA), ["6 shard reports, expected 7"]
            )

    def test_a_report_from_another_commit_fails(self):
        with TemporaryDirectory() as directory:
            write_shards(Path(directory), [SHA] * 6 + ["b" * 40])
            self.assertEqual(len(problems(Path(directory), SHA)), 1)

    def test_a_shard_without_junit_fails(self):
        with TemporaryDirectory() as directory:
            write_shards(Path(directory), [SHA] * 7, junit=False)
            self.assertEqual(len(problems(Path(directory), SHA)), 7)

    def test_every_tier_checkout_uses_the_ref_input(self):
        workflow = (WORKFLOWS / "intake-database.yml").read_text(encoding="utf-8")
        checkouts = re.findall(
            r"- uses: actions/checkout@v\d+\n(?:\s+with:\n\s+ref: ([^\n]+))?", workflow
        )
        self.assertEqual(checkouts, ["${{ inputs.ref }}"] * 3)

    def test_the_pull_request_trigger_measures_the_base(self):
        workflow = (WORKFLOWS / "tier-baseline.yml").read_text(encoding="utf-8")
        self.assertEqual(workflow.count("github.event.pull_request.base.sha"), 2)
        self.assertIn(
            "ref: ${{ github.event_name == 'pull_request' && github.event.pull_request.base.sha || inputs.sha }}",
            workflow,
        )

    def test_shards_record_the_commit_they_tested(self):
        workflow = (WORKFLOWS / "intake-database.yml").read_text(encoding="utf-8")
        self.assertIn("TESTED_SHA=$(git rev-parse HEAD)", workflow)
        self.assertIn('"sha": os.environ["TESTED_SHA"]', workflow)


if __name__ == "__main__":
    unittest.main()
