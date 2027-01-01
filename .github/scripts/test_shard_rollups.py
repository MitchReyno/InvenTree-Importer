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
                self.assertIn(f"needs: [{shard_job}, {shard_job}-deep]\n", workflow)
                self.assertIn(f"name: {rollup_name}\n", workflow)
        self.assertEqual(workflow.count("fail-fast: false"), 5)
        self.assertIn("python3 .github/scripts/shard_report.py", workflow)
        self.assertIn("actions/upload-artifact@v6", workflow)
        self.assertEqual(workflow.count("actions/download-artifact@v7"), 2)
        # Each shard report is named for both runners, at one path.
        for built_in, vitest in (
            ("INTAKE_TEST_JUNIT", "TEST_VITEST_JUNIT"),
            ("INTAKE_TEST_INVENTORY", "TEST_INVENTORY"),
        ):
            paths = re.findall(rf"^ +(?:{built_in}|{vitest}): (.+)$", workflow, re.M)
            self.assertEqual(len(paths), 2, built_in)
            self.assertEqual(len(set(paths)), 1, built_in)
        self.assertIn(
            'node tooling/test-placement/node-collection.cjs --list "$REPORT_DIR/collection.json"',
            workflow,
        )
        # The shard says whether its checkout could write the list, for a baseline's rollup.
        self.assertIn('"collection": os.environ["COLLECTION_LIST"],', workflow)
        for value in ("uploaded", "unsupported"):
            self.assertIn(f"export COLLECTION_LIST={value}\n", workflow)
        self.assertIn(
            "name: intake-shard-${{ matrix.tier.group }}-${{ strategy.job-index }}",
            workflow,
        )
        self.assertIn("pattern: intake-shard-pg-*", workflow)
        self.assertIn("pattern: intake-shard-functional-*", workflow)

    def test_a_selected_rollup_always_gives_its_verdict(self) -> None:
        # A skipped required check passes. So a rollup skips only on the condition that
        # skips its shards; otherwise it runs whatever happened to them, and the report
        # step runs whatever happened before it and decides the job's result.
        workflow = INTAKE_TESTS_WORKFLOW.read_text(encoding="utf-8")
        jobs = dict(
            zip(
                *[iter(re.split(r"^  ([a-z][\w-]*):\n", workflow, flags=re.M)[1:])] * 2,
                strict=True,
            )
        )
        for shard_job, group, kinds in (
            ("integration", "pg", "integration"),
            ("functional", "functional", "functional serial"),
        ):
            with self.subTest(shard_job=shard_job):
                shards, rollup = jobs[shard_job], jobs[shard_job + "-report"]
                self.assertIn("    if: ${{ inputs.intake && !inputs.draft }}\n", shards)
                self.assertIn(
                    "    if: ${{ always() && inputs.intake && !inputs.draft }}\n",
                    rollup,
                )
                self.assertNotIn("needs." + shard_job + ".result !=", rollup)
                rows = shards.count(f"group: '{group}', level: '")
                self.assertGreater(rows, 1)
                steps = rollup.split("\n      - ")[1:]
                publish = [step for step in steps if "shard_report.py" in step]
                self.assertEqual(len(publish), 1)
                self.assertEqual(
                    publish[0],
                    "name: Publish the combined report\n"
                    "        if: ${{ always() }}\n"
                    "        env:\n"
                    "          REPORT_DIR: ${{ github.workspace }}/.temp/ci-shard-reports\n"
                    f"          SHARD_RESULT: ${{{{ needs.{shard_job}.result }}}}\n"
                    f"          REPORT_TITLE: Intake {shard_job}\n"
                    f"          EXPECTED_SHARDS: {rows}\n"
                    f"          TIER_KINDS: {kinds}\n"
                    "          BASELINE: ${{ inputs.baseline }}\n"
                    "          FILES_RUN_ELSEWHERE: "
                    "${{ inputs.deep && 'intake-server/tests/deep-files.json' || '' }}\n"
                    "        run: python3 .github/scripts/shard_report.py",
                )
                # The timings read every shard's report, by the matrix row that uploaded it.
                timings = [step for step in steps if "timings.cjs" in step]
                self.assertEqual(len(timings), 1)
                indices = " ".join(str(index) for index in range(rows))
                self.assertIn(f"          for index in {indices}; do\n", timings[0])
                # Nothing before the verdict can stop it from running.
                before = steps[: steps.index(publish[0])]
                self.assertEqual(len(before), 2)
                for step in before:
                    self.assertIn(
                        "if: ${{ always() }}",
                        [line.strip() for line in step.splitlines()],
                    )
                self.assertNotIn("continue-on-error", publish[0])

    def test_unit_and_policy_get_a_read_only_token(self) -> None:
        workflow = INTAKE_TESTS_WORKFLOW.read_text(encoding="utf-8")
        for name in ("Unit (${{ matrix.shard }}/2)", "Policy"):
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
        # The files kept on the built-in runner report beside the serial job's own files,
        # and the shard step joins the two.
        mounted = scripts["test:functional:mounted"]
        self.assertIn("--test-reporter-destination=$INTAKE_TEST_JUNIT.mounted", mounted)
        self.assertIn(
            "--test-reporter-destination=$INTAKE_TEST_INVENTORY.mounted", mounted
        )
        self.assertTrue(
            scripts["test:functional:serial"].endswith(
                "&& pnpm run test:functional:mounted"
            )
        )
        workflow = INTAKE_TESTS_WORKFLOW.read_text(encoding="utf-8")
        self.assertIn(
            'node tooling/test-placement/merge-reports.cjs "$REPORT_DIR/inventory.jsonl" '
            '"$REPORT_DIR/junit.xml"',
            workflow,
        )
        self.assertLess(
            workflow.index("merge-reports.cjs"),
            workflow.index("name: Upload the shard report"),
        )
        # The functional timings read both: Vitest's report for its files, and JUnit
        # for the files on the built-in runner.
        speed = workflow[workflow.index("REPORT_TITLE: Intake functional") :]
        speed = speed[: speed.index("timings.cjs")]
        self.assertIn('args+=(--vitest "intake-server=${shard}vitest.json")', speed)
        # Not an `else`: the serial shard has both.
        self.assertIn(
            '            fi\n            if [ -f "${shard}junit.xml" ] || [ ! -f "${shard}vitest.json" ]; then\n'
            '              args+=(--junit "intake-server=${shard}junit.xml")',
            speed,
        )
        # A Vitest script takes its reporters from the shared list, which reads this name.
        reporting = (
            ROOT / "tooling" / "test-placement" / "node-projects.cjs"
        ).read_text(encoding="utf-8")
        self.assertIn("env.TEST_VITEST_JUNIT", reporting)
        for script in (
            "test",
            "test:unit",
            "test:policy",
            "test:pg",
            "test:functional:parallel",
            "test:functional:serial",
        ):
            with self.subTest(script=script):
                if script == "test:pg":
                    self.assertEqual(
                        scripts[script],
                        "node scripts/run-duration-shard.cjs integration",
                    )
                elif script == "test:functional:parallel":
                    self.assertEqual(
                        scripts[script],
                        "node scripts/run-duration-shard.cjs functional",
                    )
                else:
                    self.assertIn("vitest run --project ", scripts[script])
                self.assertNotIn("--test-reporter", scripts[script])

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
        # Only the component shards are a matrix there.
        self.assertEqual(caller.count("fail-fast: false"), 1)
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
        self.assertEqual(
            nested.count(
                "if: ${{ always() && inputs.intake && !inputs.draft && !inputs.baseline }}\n"
            ),
            1,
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
                # A skipped matrix job shows its name unexpanded, so the kind is literal.
                "Unit (${{ matrix.shard }}/2)",
                "Unit",
                "Policy",
                "Integration (${{ matrix.tier.label }})",
                "Functional (${{ matrix.tier.label }})",
                "Integration deep (${{ matrix.group.name }})",
                "Functional deep (${{ matrix.group.name }})",
                "Integration",
                "Functional",
            ],
        )
        labels = re.findall(
            r"\{ label: '([^']+)', script: '[^']+', shard: '([^']*)', group: '(\w+)'"
            r", level: '\w+', part: '[\w-]+' \}",
            INTAKE_TESTS_WORKFLOW.read_text(encoding="utf-8"),
        )
        self.assertEqual(
            labels,
            [(f"{n}/5", f"{n}/5", "pg") for n in range(1, 6)]
            + [(f"{n}/3", f"{n}/3", "functional") for n in range(1, 4)]
            + [("serial", "", "functional")],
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
