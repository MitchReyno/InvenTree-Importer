"""The shard rollup jobs are the stable checks for each intake shard group."""

import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
TEST_WORKFLOW = WORKFLOWS / "test.yml"
INTAKE_TESTS_WORKFLOW = WORKFLOWS / "intake-tests.yml"
CI_WORKFLOW = WORKFLOWS / "ci.yml"
PACKAGE = ROOT / "intake-server" / "package.json"

# These majors are the first releases that run on Node 24 without turning on
# pnpm caching or changing how artifacts are zipped. setup-node v5 would cache
# pnpm because package.json sets packageManager, and download-artifact v6 still
# defaults to Node 20.
NODE_24_ACTIONS = (
    "actions/checkout@v5",
    "actions/setup-node@v6",
    "pnpm/action-setup@v5",
    "astral-sh/setup-uv@v7",
    "actions/upload-artifact@v6",
    "actions/download-artifact@v7",
)
RETIRED_NODE_20_ACTIONS = (
    "actions/checkout@v4",
    "actions/setup-node@v4",
    "pnpm/action-setup@v4",
    "astral-sh/setup-uv@v6",
    "actions/upload-artifact@v4",
    "actions/download-artifact@v4",
)


class ShardRollupTests(unittest.TestCase):
    def test_each_group_has_a_rollup_that_follows_its_shards(self) -> None:
        workflow = INTAKE_TESTS_WORKFLOW.read_text(encoding="utf-8")
        for shard_job, rollup_name in (
            ("integration", "Integration"),
            ("functional", "Functional"),
        ):
            with self.subTest(shard_job=shard_job):
                self.assertIn(f"needs: {shard_job}\n", workflow)
                self.assertIn(
                    "always() && !cancelled() && needs."
                    + shard_job
                    + ".result != 'skipped'",
                    workflow,
                )
                self.assertIn(f"name: {rollup_name}\n", workflow)
        self.assertEqual(workflow.count("fail-fast: false"), 2)
        self.assertIn("python3 .github/scripts/shard_report.py", workflow)
        self.assertIn("actions/upload-artifact@v6", workflow)
        self.assertEqual(workflow.count("actions/download-artifact@v7"), 2)
        self.assertIn("INTAKE_TEST_JUNIT", workflow)
        self.assertIn(
            "name: intake-shard-${{ matrix.tier.group }}-${{ strategy.job-index }}",
            workflow,
        )
        self.assertIn("pattern: intake-shard-pg-*", workflow)
        self.assertIn("pattern: intake-shard-process-*", workflow)

    def test_each_rollup_expects_a_report_from_every_matrix_row(self) -> None:
        workflow = INTAKE_TESTS_WORKFLOW.read_text(encoding="utf-8")
        for group, title in (("pg", "integration"), ("process", "functional")):
            with self.subTest(group=group):
                rows = workflow.count(f"group: '{group}' }}")
                self.assertGreater(rows, 1)
                self.assertIn(
                    f"REPORT_TITLE: Intake {title}\n"
                    f"          EXPECTED_SHARDS: {rows}\n",
                    workflow,
                )

    def test_unit_and_policy_get_a_read_only_token(self) -> None:
        workflow = INTAKE_TESTS_WORKFLOW.read_text(encoding="utf-8")
        for name in ("Unit", "Policy"):
            with self.subTest(name=name):
                self.assertIn(
                    f"    name: {name}\n"
                    "    if: ${{ inputs.intake && !inputs.draft && !inputs.baseline }}\n"
                    "    permissions:\n"
                    "      contents: read\n",
                    workflow,
                )

    def test_the_caller_can_upload_and_download_shard_reports(self) -> None:
        workflow = CI_WORKFLOW.read_text(encoding="utf-8")
        intake_job = workflow.split("name: Intake Tests\n", 1)[1].split(
            "uses: ./.github/workflows/intake-tests.yml", 1
        )[0]
        self.assertIn("actions: write", intake_job)
        test_job = workflow.split("name: Test\n", 1)[1].split(
            "uses: ./.github/workflows/test.yml", 1
        )[0]
        self.assertNotIn("actions: write", test_job)

    def test_shard_scripts_can_write_a_junit_report(self) -> None:
        scripts = json.loads(PACKAGE.read_text(encoding="utf-8"))["scripts"]
        for script in (
            "test",
            "test:unit",
            "test:policy",
            "test:pg",
            "test:process:parallel",
            "test:process:serial",
        ):
            with self.subTest(script=script):
                self.assertIn("INTAKE_TEST_JUNIT", scripts[script])
                self.assertIn("--test-reporter=junit", scripts[script])

    def test_intake_tests_are_their_own_actions_group(self) -> None:
        # The Actions list collapses only a workflow ci.yml calls. A call inside
        # Test is shown flat under Test, so this job stays beside Test and is
        # always called. Its jobs skip when intake is not selected.
        ci = CI_WORKFLOW.read_text(encoding="utf-8")
        self.assertIn(
            "name: Intake Tests\n"
            "    needs: changes\n"
            "    permissions:\n"
            "      contents: read\n"
            "      actions: write\n"
            "    uses: ./.github/workflows/intake-tests.yml\n"
            "    with:\n"
            "      intake: ${{ needs.changes.outputs.intake == 'true' }}\n",
            ci,
        )
        caller = TEST_WORKFLOW.read_text(encoding="utf-8")
        self.assertNotIn("intake-tests", caller)
        self.assertNotIn("@invimport/intake-server test", caller)
        self.assertNotIn("fail-fast:", caller)
        nested = INTAKE_TESTS_WORKFLOW.read_text(encoding="utf-8")
        for job in ("unit", "policy", "integration", "functional"):
            self.assertIn(f"\n  {job}:\n", nested)
        self.assertEqual(nested.count("if: ${{ inputs.intake && !inputs.draft }}\n"), 2)
        # A tier baseline measures the shards only.
        self.assertEqual(
            nested.count(
                "if: ${{ inputs.intake && !inputs.draft && !inputs.baseline }}\n"
            ),
            2,
        )

    def test_every_check_is_named_for_its_kind(self) -> None:
        names = re.findall(
            r"^    name: (.+)$",
            INTAKE_TESTS_WORKFLOW.read_text(encoding="utf-8"),
            flags=re.MULTILINE,
        )
        self.assertEqual(
            names,
            [
                "Unit",
                "Policy",
                # A skipped matrix job shows its name unexpanded, so the kind is literal.
                "Integration (${{ matrix.tier.label }})",
                "Functional (${{ matrix.tier.label }})",
                "Integration",
                "Functional",
            ],
        )
        labels = re.findall(
            r"\{ label: '([^']+)', script: '[^']+', shard: '([^']*)', group: '(\w+)' \}",
            INTAKE_TESTS_WORKFLOW.read_text(encoding="utf-8"),
        )
        quarters = [f"{n}/4" for n in range(1, 5)]
        self.assertEqual(
            labels,
            [(shard, shard, "pg") for shard in quarters]
            + [(shard, shard, "process") for shard in quarters]
            + [("serial", "", "process")],
        )
        ci = CI_WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("\n  intake-tests:\n    name: Intake Tests\n", ci)

    def test_workflow_actions_run_on_node_24(self) -> None:
        workflow = "\n".join(
            path.read_text(encoding="utf-8") for path in sorted(WORKFLOWS.glob("*.yml"))
        )
        for action in NODE_24_ACTIONS:
            with self.subTest(action=action):
                self.assertIn(action, workflow)
        for action in RETIRED_NODE_20_ACTIONS:
            with self.subTest(action=action):
                self.assertNotIn(action, workflow)


if __name__ == "__main__":
    unittest.main()
