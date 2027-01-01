from __future__ import annotations

import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest

from tier_baseline import EXPECTED_SHARDS, problems, writes_inventory

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
SHA = "a" * 40
COUNT = len(EXPECTED_SHARDS)


def write_shards(
    directory: Path, shas: list[str], junit: bool = True, shards=EXPECTED_SHARDS
) -> None:
    for index, (sha, (script, shard)) in enumerate(zip(shas, shards, strict=False)):
        folder = directory / f"intake-shard-{index}"
        folder.mkdir()
        metadata = {
            "name": f"shard {index}",
            "script": script,
            "shard": shard,
            "sha": sha,
        }
        (folder / "shard.json").write_text(json.dumps(metadata))
        if junit:
            (folder / "junit.xml").write_text("<testsuites/>")


class TierBaselineTests(unittest.TestCase):
    def test_a_report_per_shard_from_the_measured_commit_passes(self):
        with TemporaryDirectory() as directory:
            write_shards(Path(directory), [SHA] * COUNT)
            self.assertEqual(problems(Path(directory), SHA), [])

    def test_fast_report_and_inventory_follow_measured_checkout(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            shards = (*EXPECTED_SHARDS, ("test", ""))
            write_shards(root, [SHA] * COUNT + ["b" * 40], shards=shards)
            self.assertEqual(len(problems(root, SHA, shards)), 1)
            fast = root / f"intake-shard-{COUNT}" / "shard.json"
            fast.write_text(json.dumps({"script": "test", "shard": "", "sha": SHA}))
            self.assertEqual(problems(root, SHA, shards, inventory=False), [])
            self.assertEqual(
                len(problems(root, SHA, shards, inventory=True)), COUNT + 1
            )
            for folder in root.iterdir():
                (folder / "inventory.jsonl").write_text(
                    json.dumps(
                        {
                            "file": "example.test.ts",
                            # A name may hold a line break that is not the row's end.
                            "names": ["keeps\u2028both lines"],
                            "type": "case",
                            "outcome": "pass",
                        },
                        ensure_ascii=False,
                    )
                    + "\n",
                    encoding="utf-8",
                )
            self.assertEqual(problems(root, SHA, shards, inventory=True), [])

    def test_a_checkout_lists_its_cases_on_either_runner(self):
        def manifest(scripts):
            return json.dumps({"scripts": scripts})

        tiers = ("test:pg", "test:functional:parallel", "test:functional:serial")
        built_in = "tsx --test ${INTAKE_TEST_INVENTORY:+--test-reporter=x}"
        self.assertTrue(writes_inventory(manifest(dict.fromkeys(tiers, built_in))))
        vitest = dict.fromkeys(tiers, "vitest run --project functional")
        self.assertTrue(writes_inventory(manifest(vitest)))
        sharded = {
            **vitest,
            "test:pg": "node scripts/run-duration-shard.cjs integration",
            "test:functional:parallel": "node scripts/run-duration-shard.cjs functional",
        }
        self.assertTrue(writes_inventory(manifest(sharded)))
        # A serial script that sets a variable first is still a Vitest run.
        vitest["test:functional:serial"] = (
            "INTAKE_TEST_NO_SWEEP=1 vitest run --project s"
        )
        self.assertTrue(writes_inventory(manifest(vitest)))
        # From before the list: the built-in runner with no reporter for it.
        older = dict.fromkeys(tiers, "tsx --test 'tests/**/*.test.ts'")
        self.assertFalse(writes_inventory(manifest(older)))
        self.assertFalse(
            writes_inventory(manifest({**vitest, "test:pg": older["test:pg"]}))
        )
        self.assertFalse(writes_inventory(manifest({"test:pg": "vitest run"})))
        self.assertFalse(writes_inventory("not a manifest"))
        self.assertFalse(writes_inventory("[]"))
        # This checkout's own scripts.
        package = (ROOT / "intake-server" / "package.json").read_text(encoding="utf-8")
        self.assertTrue(writes_inventory(package))
        self.assertTrue(writes_inventory(package.replace("INTAKE_TEST_INVENTORY", "X")))

    def test_a_pre_rename_report_counts_as_the_functional_shard(self):
        shards = tuple(
            (
                script.replace("test:functional:", "test:process:"),
                shard,
            )
            for script, shard in EXPECTED_SHARDS
        )
        with TemporaryDirectory() as directory:
            write_shards(Path(directory), [SHA] * COUNT, shards=shards)
            self.assertEqual(problems(Path(directory), SHA), [])

    def test_a_missing_shard_fails(self):
        with TemporaryDirectory() as directory:
            write_shards(Path(directory), [SHA] * (COUNT - 1))
            self.assertEqual(
                problems(Path(directory), SHA),
                ["test:functional:serial (all): 0 reports, expected 1"],
            )

    def test_a_duplicated_shard_cannot_stand_in_for_a_missing_one(self):
        shards = list(EXPECTED_SHARDS)
        shards[2] = shards[1]
        with TemporaryDirectory() as directory:
            write_shards(Path(directory), [SHA] * COUNT, shards=shards)
            self.assertEqual(
                problems(Path(directory), SHA),
                [
                    "test:pg 2/4: 2 reports, expected 1",
                    "test:pg 3/4: 0 reports, expected 1",
                ],
            )

    def test_the_expected_shards_are_the_workflow_matrix(self):
        workflow = (WORKFLOWS / "intake-tests.yml").read_text(encoding="utf-8")
        rows = re.findall(r"script: '([^']+)', shard: '([^']*)'", workflow)
        self.assertEqual(sorted(rows), sorted(EXPECTED_SHARDS))

    def test_a_report_from_another_commit_fails(self):
        with TemporaryDirectory() as directory:
            write_shards(Path(directory), [SHA] * (COUNT - 1) + ["b" * 40])
            self.assertEqual(len(problems(Path(directory), SHA)), 1)

    def test_a_shard_without_junit_fails(self):
        with TemporaryDirectory() as directory:
            write_shards(Path(directory), [SHA] * COUNT, junit=False)
            self.assertEqual(len(problems(Path(directory), SHA)), COUNT)

    def test_shards_check_out_the_measured_commit_and_rollups_their_own(self):
        # Unit, its rollup and policy do not run in a baseline. The shard steps are one anchor shared by
        # both shard jobs; the Deep jobs never run in one; the rollups run this commit's reporting scripts, which an older
        # measured commit may not have.
        workflow = (WORKFLOWS / "intake-tests.yml").read_text(encoding="utf-8")
        checkouts = re.findall(
            r"- uses: actions/checkout@v\d+\n(?:\s+with:\n\s+ref: ([^\n]+))?", workflow
        )
        self.assertEqual(checkouts, ["", "", "", "${{ inputs.ref }}", "", "", ""])
        self.assertIn("steps: *intake-shard-steps", workflow)
        # TODO(#1077): this only checks that the old script names appear.
        self.assertIn("test:process:parallel", workflow)
        self.assertIn("test:process:serial", workflow)

    def test_the_run_measures_and_checks_the_requested_commit(self):
        workflow = (WORKFLOWS / "tier-baseline.yml").read_text(encoding="utf-8")
        self.assertEqual(workflow.count("ref: ${{ inputs.sha }}"), 3)
        self.assertIn("EXPECTED_SHA: ${{ inputs.sha }}", workflow)

    def test_shards_record_the_commit_they_tested(self):
        workflow = (WORKFLOWS / "intake-tests.yml").read_text(encoding="utf-8")
        self.assertIn("TESTED_SHA=$(git rev-parse HEAD)", workflow)
        self.assertIn('"sha": os.environ["TESTED_SHA"]', workflow)


if __name__ == "__main__":
    unittest.main()
