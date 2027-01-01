"""Regressions for the combined shard report on the workflow summary."""

from contextlib import redirect_stderr
import io
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest import mock

import shard_report
from shard_report import FAILURE_LIST_LIMIT, FAILURE_MESSAGE_LIMIT, publish


def write_shard(root: Path, directory: str, name: str, xml: str | None) -> None:
    shard = root / directory
    shard.mkdir()
    (shard / "shard.json").write_text(
        json.dumps({"name": name, "script": "test:pg", "shard": "1/4"}) + "\n",
        encoding="utf-8",
    )
    if xml is not None:
        (shard / "junit.xml").write_text(xml, encoding="utf-8")


PASSING = """<?xml version="1.0" encoding="utf-8"?>
<testsuites>
  <testsuite name="batch">
    <testcase name="keeps the row" classname="batch" time="0.25"/>
    <testcase name="holds a note" classname="batch" time="0.75">
      <skipped type="skipped" message="not this shard"/>
    </testcase>
  </testsuite>
</testsuites>
"""

FAILING = """<?xml version="1.0" encoding="utf-8"?>
<testsuites>
  <testcase name="rejects a mismatch" classname="batch" time="1.5" failure="2 !== 3">
    <failure type="testCodeFailure" message="2 !== 3">Expected values to be strictly equal:

2 !== 3</failure>
  </testcase>
</testsuites>
"""


# What Vitest's JUnit reporter writes: a suite per file, and a case named by its path.
VITEST = """<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="3" failures="1" errors="0" time="1.5">
    <testsuite name="src/batch.integration.test.ts" tests="3" failures="1" errors="0" skipped="1" time="1.5">
        <testcase classname="src/batch.integration.test.ts" name="batch &gt; keeps the row" time="0.25">
        </testcase>
        <testcase classname="src/batch.integration.test.ts" name="batch &gt; holds a note" time="0">
            <skipped/>
        </testcase>
        <testcase classname="src/batch.integration.test.ts" name="batch &gt; rejects a mismatch" time="1.25">
            <failure message="2 !== 3" type="AssertionError">
AssertionError: 2 !== 3
            </failure>
        </testcase>
    </testsuite>
</testsuites>
"""

TIER = [
    "src/a.integration.test.ts",
    "src/b.integration.test.ts",
    "tests/c.integration.test.ts",
]
# The tier's files among every kind of the package, and another package's file.
COLLECTION = [
    *({"package": "intake-server", "file": file} for file in TIER),
    {"package": "intake-server", "file": "src/a.test.ts"},
    {"package": "intake-server", "file": "src/a.functional.test.ts"},
    {"package": "intake-server", "file": "src/a.functional.serial.test.ts"},
    {"package": "contracts", "file": "src/x.integration.test.ts"},
]


def write_files(
    root: Path,
    directory: str,
    ran: list[str] | None,
    collection: object = COLLECTION,
) -> None:
    """A shard's case list and its copy of the collection list."""
    shard = root / directory
    if ran is not None:
        lines = [
            json.dumps(
                {
                    "file": file,
                    "names": ["suite", name],
                    "type": "case",
                    "outcome": outcome,
                }
            )
            for file in ran
            for name, outcome in (("holds", "pass"), ("needs a service", "skip"))
        ]
        (shard / "inventory.jsonl").write_text(
            "\n".join(lines) + "\n", encoding="utf-8"
        )
    if collection is not None:
        (shard / "collection.json").write_text(json.dumps(collection), encoding="utf-8")


def mark_collection(root: Path, directory: str, value: str) -> None:
    """What the shard job recorded about its checkout's collection list."""
    path = root / directory / "shard.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    path.write_text(json.dumps({**payload, "collection": value}), encoding="utf-8")


def two_shards(root: Path, first: list[str] | None, second: list[str] | None) -> None:
    write_shard(root, "pg-0", "Integration (1/2)", PASSING)
    write_shard(root, "pg-1", "Integration (2/2)", PASSING)
    write_files(root, "pg-0", first)
    write_files(root, "pg-1", second)


class TierFilesTests(unittest.TestCase):
    def rollup(self, root: Path, kinds: tuple[str, ...] = ("integration",)):
        return publish(root, "success", "Intake integration", 2, kinds)

    def test_shards_that_ran_each_file_of_the_tier_once_pass(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, TIER[:2], TIER[2:])
            markdown, code = self.rollup(root)

        self.assertEqual(code, 0)
        self.assertIn("Every shard succeeded.", markdown)
        self.assertNotIn("Files the shards ran", markdown)

    def test_a_shard_run_twice_fails(self) -> None:
        # A fixed shard number in place of the matrix value: both jobs run the first shard.
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, TIER[:2], TIER[:2])
            markdown, code = self.rollup(root)

        self.assertEqual(code, 1)
        self.assertNotIn("Every shard succeeded.", markdown)
        self.assertIn(
            "2 files in more than one shard's case list: "
            "src/a.integration.test.ts (Integration (1/2), Integration (2/2)), "
            "src/b.integration.test.ts (Integration (1/2), Integration (2/2))",
            markdown,
        )
        self.assertIn(
            "1 file of the tier in no shard's case list: tests/c.integration.test.ts",
            markdown,
        )

    def test_a_shard_left_out_fails(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, TIER[:1], TIER[2:])
            markdown, code = self.rollup(root)

        self.assertEqual(code, 1)
        self.assertIn(
            "1 file of the tier in no shard's case list: src/b.integration.test.ts",
            markdown,
        )
        self.assertNotIn("more than one", markdown)

    def test_a_file_of_another_tier_fails(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, TIER[:2], [*TIER[2:], "src/a.functional.test.ts"])
            markdown, code = self.rollup(root)

        self.assertEqual(code, 1)
        self.assertIn(
            "1 file in a case list and not of the tier: src/a.functional.test.ts",
            markdown,
        )

    def test_the_functional_tier_is_its_parallel_and_serial_files(self) -> None:
        ran = ["src/a.functional.test.ts"], ["src/a.functional.serial.test.ts"]
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, *ran)
            _markdown, both = self.rollup(root, ("functional", "serial"))
            markdown, parallel_only = self.rollup(root, ("functional",))

        self.assertEqual(both, 0)
        self.assertEqual(parallel_only, 1)
        self.assertIn("not of the tier: src/a.functional.serial.test.ts", markdown)

    def test_a_shard_with_no_case_list_or_collection_list_fails(self) -> None:
        for missing, expected in (
            (
                "inventory.jsonl",
                "Integration (2/2): no readable case list was uploaded",
            ),
            (
                "collection.json",
                "Integration (2/2): no readable collection list was uploaded",
            ),
        ):
            with self.subTest(missing=missing), TemporaryDirectory() as tmp:
                root = Path(tmp)
                two_shards(root, TIER[:2], TIER[2:])
                (root / "pg-1" / missing).unlink()
                markdown, code = self.rollup(root)
                self.assertEqual(code, 1)
                self.assertIn(expected, markdown)

    def test_no_collection_list_at_all_fails(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, TIER[:2], TIER[2:])
            for directory in ("pg-0", "pg-1"):
                (root / directory / "collection.json").unlink()
            markdown, code = self.rollup(root)

        self.assertEqual(code, 1)
        self.assertIn("No shard uploaded a collection list", markdown)

    def test_unreadable_lists_fail(self) -> None:
        for name, text in (
            ("inventory.jsonl", "not json\n"),
            ("inventory.jsonl", '{"names": []}\n'),
            ("collection.json", "{"),
            ("collection.json", '{"file": "x"}'),
            ("collection.json", '[{"package": "intake-server"}]'),
        ):
            with self.subTest(name=name, text=text), TemporaryDirectory() as tmp:
                root = Path(tmp)
                two_shards(root, TIER[:2], TIER[2:])
                (root / "pg-0" / name).write_text(text, encoding="utf-8")
                markdown, code = self.rollup(root)
                self.assertEqual(code, 1)
                self.assertIn("Integration (1/2): no readable", markdown)

    def test_shards_with_different_collection_lists_fail(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, TIER[:2], TIER[2:])
            write_files(root, "pg-1", None, COLLECTION[1:])
            markdown, code = self.rollup(root)

        self.assertEqual(code, 1)
        self.assertIn("its collection list differs from another shard's", markdown)

    def test_a_row_that_is_not_a_case_list_row_is_no_evidence_of_a_file(self) -> None:
        row = {
            "file": TIER[2],
            "names": ["suite", "case"],
            "type": "case",
            "outcome": "pass",
        }
        for broken in (
            {"file": TIER[2]},
            {**row, "names": []},
            {**row, "names": ["suite", 3]},
            {**row, "type": "file"},
            {**row, "outcome": "ran"},
        ):
            with self.subTest(broken=broken), TemporaryDirectory() as tmp:
                root = Path(tmp)
                two_shards(root, TIER[:2], TIER[2:])
                (root / "pg-1" / "inventory.jsonl").write_text(
                    json.dumps(broken) + "\n", encoding="utf-8"
                )
                markdown, code = self.rollup(root)
                self.assertEqual(code, 1)
                self.assertIn("Integration (2/2): no readable case list", markdown)

    def test_a_baseline_of_a_commit_from_before_the_list_is_not_held_to_it(
        self,
    ) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, TIER[:2], TIER[:2])
            for directory in ("pg-0", "pg-1"):
                (root / directory / "collection.json").unlink()
                mark_collection(root, directory, "unsupported")
            markdown, code = publish(
                root,
                "success",
                "Intake integration",
                2,
                ("integration",),
                baseline=True,
            )
            # Outside a baseline the workflow measures its own commit, which has the list.
            _markdown, own_commit = self.rollup(root)

        self.assertEqual(code, 0)
        self.assertIn("Every shard succeeded.", markdown)
        self.assertIn("predates the collection list", markdown)
        self.assertEqual(own_commit, 1)

    def test_a_baseline_is_held_to_a_list_any_shard_could_write(self) -> None:
        for change in (
            "one shard supports it",
            "a list was uploaded",
            "one shard says nothing",
        ):
            with self.subTest(change=change), TemporaryDirectory() as tmp:
                root = Path(tmp)
                two_shards(root, TIER[:2], TIER[:2])
                for directory in ("pg-0", "pg-1"):
                    mark_collection(root, directory, "unsupported")
                (root / "pg-0" / "collection.json").unlink()
                if change != "a list was uploaded":
                    (root / "pg-1" / "collection.json").unlink()
                if change == "one shard supports it":
                    mark_collection(root, "pg-1", "uploaded")
                if change == "one shard says nothing":
                    (root / "pg-1" / "shard.json").unlink()
                markdown, code = publish(
                    root,
                    "success",
                    "Intake integration",
                    2,
                    ("integration",),
                    baseline=True,
                )
                self.assertEqual(code, 1)
                self.assertNotIn("predates the collection list", markdown)

    def test_a_list_that_is_not_text_is_unreadable(self) -> None:
        for name, message in (
            ("inventory.jsonl", "no readable case list"),
            ("collection.json", "no readable collection list"),
        ):
            with self.subTest(name=name), TemporaryDirectory() as tmp:
                root = Path(tmp)
                two_shards(root, TIER[:2], TIER[2:])
                (root / "pg-1" / name).write_bytes(b"\xff\xfe")
                markdown, code = self.rollup(root)
                self.assertEqual(code, 1)
                self.assertIn(f"Integration (2/2): {message}", markdown)

    def test_metadata_that_is_not_text_earns_no_exemption(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, TIER[:2], TIER[:2])
            for directory in ("pg-0", "pg-1"):
                (root / directory / "collection.json").unlink()
                mark_collection(root, directory, "unsupported")
            (root / "pg-1" / "shard.json").write_bytes(b"\xff\xfe")
            markdown, code = publish(
                root,
                "success",
                "Intake integration",
                2,
                ("integration",),
                baseline=True,
            )

        self.assertEqual(code, 1)
        self.assertNotIn("predates the collection list", markdown)

    def test_a_case_name_may_hold_a_line_separator(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, TIER[:2], TIER[2:])
            row = {
                "file": TIER[2],
                "names": ["suite", "keeps\u2028both lines"],
                "type": "case",
                "outcome": "pass",
            }
            (root / "pg-1" / "inventory.jsonl").write_text(
                json.dumps(row, ensure_ascii=False) + "\n", encoding="utf-8"
            )
            _markdown, code = self.rollup(root)

        self.assertEqual(code, 0)

    def test_a_long_list_of_files_is_cut(self) -> None:
        files = [f"src/f{index:02}.integration.test.ts" for index in range(30)]
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            two_shards(root, [], [])
            for directory in ("pg-0", "pg-1"):
                write_files(
                    root,
                    directory,
                    None,
                    [{"package": "intake-server", "file": file} for file in files],
                )
            markdown, code = self.rollup(root)

        self.assertEqual(code, 1)
        self.assertIn("30 files of the tier in no shard's case list", markdown)
        self.assertIn("src/f24.integration.test.ts, and 5 more", markdown)
        self.assertNotIn("src/f25.integration.test.ts", markdown)

    def test_a_vitest_junit_report_reads_as_the_built_in_runners_does(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "pg-0", "Integration (1/1)", VITEST)
            markdown, code = publish(root, "success", "Intake integration", 1)

        self.assertEqual(code, 1)
        self.assertIn("1 shard, 3 tests, 1 failed, 1 skipped.", markdown)
        self.assertIn(
            "### Integration (1/1) — src/batch.integration.test.ts / batch > rejects a mismatch",
            markdown,
        )
        self.assertIn("AssertionError: 2 !== 3", markdown)


class ShardReportTests(unittest.TestCase):
    def test_success_lists_every_shard_and_passes(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "b", "PostgreSQL 2/4", PASSING)
            write_shard(root, "a", "PostgreSQL 1/4", PASSING)
            markdown, code = publish(root, "success", "Intake PostgreSQL")

        self.assertEqual(code, 0)
        self.assertIn("# Intake PostgreSQL", markdown)
        self.assertIn("Every shard succeeded.", markdown)
        self.assertIn("2 shards, 4 tests, 0 failed, 2 skipped.", markdown)
        self.assertLess(
            markdown.index("PostgreSQL 1/4"),
            markdown.index("PostgreSQL 2/4"),
        )
        self.assertNotIn("## Failures", markdown)
        self.assertIn("1.0s", markdown)

    def test_failure_includes_the_message_and_fails_the_rollup(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "ok", "PostgreSQL 1/4", PASSING)
            write_shard(root, "bad", "PostgreSQL 2/4", FAILING)
            markdown, code = publish(root, "failure", "Intake PostgreSQL")

        self.assertEqual(code, 1)
        self.assertIn("The shard jobs finished with `failure`.", markdown)
        self.assertIn("## Failures", markdown)
        self.assertIn("PostgreSQL 2/4 — batch / rejects a mismatch", markdown)
        self.assertIn("2 !== 3", markdown)
        self.assertIn("PostgreSQL 1/4", markdown)

    def test_a_green_shard_result_still_fails_when_a_report_has_a_failure(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "bad", "PostgreSQL 1/4", FAILING)
            markdown, code = publish(root, "success", "Intake PostgreSQL")

        self.assertEqual(code, 1)
        self.assertIn("contains a failing test", markdown)

    def test_cancelled_and_skipped_results_fail(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "only", "PostgreSQL 1/4", PASSING)
            for result in ("cancelled", "skipped", "timed_out"):
                with self.subTest(result=result):
                    markdown, code = publish(root, result, "Intake PostgreSQL")
                    self.assertEqual(code, 1)
                    self.assertIn(f"`{result}`", markdown)

    def test_missing_reports_fail_on_success_and_on_failure(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for result in ("success", "failure"):
                with self.subTest(result=result):
                    markdown, code = publish(root, result, "Intake process")
                    self.assertEqual(code, 1)
                    self.assertIn("No shard reports were uploaded.", markdown)

    def test_a_shard_without_junit_is_listed_and_fails_the_rollup(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "empty", "process serial", None)
            markdown, code = publish(root, "success", "Intake process")

        self.assertEqual(code, 1)
        self.assertIn("process serial: no JUnit report was uploaded", markdown)

    def test_unreadable_junit_fails_the_rollup(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(
                root, "bad", "PostgreSQL 4/4", "<testsuites><testcase></testsuites>"
            )
            markdown, code = publish(root, "failure", "Intake PostgreSQL")

        self.assertEqual(code, 1)
        self.assertIn("could not be parsed", markdown)

    def test_top_level_error_element_counts_as_a_failure(self) -> None:
        xml = """<?xml version="1.0"?>
        <testsuites>
          <testcase name="hook" classname="suite" time="0.1">
            <error type="testCodeFailure" message="setup failed">setup failed</error>
          </testcase>
        </testsuites>
        """
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "only", "process 1/2", xml)
            markdown, code = publish(root, "success", "Intake process")

        self.assertEqual(code, 1)
        self.assertIn("setup failed", markdown)
        self.assertIn("| process 1/2 | 1 | 1 | 0 | 0.1s |", markdown)

    def test_long_failure_lists_are_truncated(self) -> None:
        cases = "\n".join(
            f'<testcase name="case {index}" classname="suite" failure="no">'
            f"<failure>failure {index}</failure></testcase>"
            for index in range(FAILURE_LIST_LIMIT + 3)
        )
        xml = f"<testsuites>{cases}</testsuites>"
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "only", "PostgreSQL 3/4", xml)
            markdown, code = publish(root, "failure", "Intake PostgreSQL")

        self.assertEqual(code, 1)
        self.assertIn("failure 0", markdown)
        self.assertNotIn(f"failure {FAILURE_LIST_LIMIT}", markdown)
        self.assertIn("3 more failures are in the uploaded shard reports.", markdown)

    def test_long_messages_are_clipped(self) -> None:
        message = "x" * (FAILURE_MESSAGE_LIMIT + 50)
        xml = (
            "<testsuites><testcase name='big' classname='suite'>"
            f"<failure>{message}</failure></testcase></testsuites>"
        )
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "only", "PostgreSQL 1/4", xml)
            markdown, _code = publish(root, "failure", "Intake PostgreSQL")

        self.assertIn("…", markdown)
        self.assertNotIn("x" * (FAILURE_MESSAGE_LIMIT + 1), markdown)

    def test_main_appends_the_summary_and_returns_the_status(self) -> None:
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "only", "PostgreSQL 1/4", PASSING)
            write_files(root, "only", TIER)
            summary = root / "summary.md"
            summary.write_text("previous\n", encoding="utf-8")
            stdout = io.StringIO()
            with mock.patch.dict(
                os.environ,
                {
                    "REPORT_DIR": str(root),
                    "SHARD_RESULT": "success",
                    "REPORT_TITLE": "Intake PostgreSQL",
                    "EXPECTED_SHARDS": "1",
                    "TIER_KINDS": "integration",
                    "BASELINE": "false",
                    "GITHUB_STEP_SUMMARY": str(summary),
                },
                clear=False,
            ):
                with redirect_stderr(io.StringIO()), mock.patch("sys.stdout", stdout):
                    code = shard_report.main()
            written = summary.read_text(encoding="utf-8")

        self.assertEqual(code, 0)
        self.assertTrue(written.startswith("previous\n"))
        self.assertIn("# Intake PostgreSQL", written)
        self.assertIn("# Intake PostgreSQL", stdout.getvalue())

    def test_a_shard_that_never_reported_fails_the_rollup(self) -> None:
        # GitHub can call the shard jobs a success when one leg never ran.
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for index in range(3):
                write_shard(root, str(index), f"Integration ({index + 1}/4)", PASSING)
            markdown, code = publish(root, "success", "Intake integration", 4)
            self.assertEqual(code, 1)
            self.assertIn("3 of 4 shard reports were uploaded.", markdown)
            self.assertNotIn("Every shard succeeded.", markdown)
            write_shard(root, "3", "Integration (4/4)", PASSING)
            _markdown, code = publish(root, "success", "Intake integration", 4)
            self.assertEqual(code, 0)
            write_shard(root, "4", "Integration (4/4)", PASSING)
            _markdown, code = publish(root, "success", "Intake integration", 4)
            self.assertEqual(code, 1)

    def test_a_file_another_job_runs_is_not_expected_and_not_allowed(self) -> None:
        moved = sorted(TIER)[0]
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_shard(root, "only", "Integration (1/1)", PASSING)
            write_files(root, "only", [file for file in TIER if file != moved])
            arguments = (root, "success", "Intake integration", 1, ("integration",))
            markdown, code = publish(*arguments)
            self.assertEqual(code, 1)
            self.assertIn(moved, markdown)
            _markdown, code = publish(*arguments, elsewhere=frozenset({moved}))
            self.assertEqual(code, 0)
            # Run here as well, it would have run twice.
            write_files(root, "only", TIER)
            markdown, code = publish(*arguments, elsewhere=frozenset({moved}))
            self.assertEqual(code, 1)
            self.assertIn(moved, markdown)

    def test_a_list_of_files_run_elsewhere_must_be_readable(self) -> None:
        with TemporaryDirectory() as tmp:
            path = Path(tmp, "files.json")
            self.assertEqual(shard_report.files_run_elsewhere(""), frozenset())
            path.write_text('["a.test.ts"]', encoding="utf-8")
            self.assertEqual(
                shard_report.files_run_elsewhere(str(path)), frozenset({"a.test.ts"})
            )
            for text in ("{}", "[1]", "not JSON"):
                path.write_text(text, encoding="utf-8")
                with self.subTest(text=text), self.assertRaises(ValueError):
                    shard_report.files_run_elsewhere(str(path))

    def test_main_needs_the_expected_shard_count(self) -> None:
        for value in (None, "", "four", "0"):
            environment = {
                "REPORT_DIR": ".",
                "SHARD_RESULT": "success",
                "REPORT_TITLE": "Intake integration",
            }
            if value is not None:
                environment["EXPECTED_SHARDS"] = value
            stderr = io.StringIO()
            with (
                self.subTest(value=value),
                mock.patch.dict(os.environ, environment, clear=True),
                redirect_stderr(stderr),
            ):
                self.assertEqual(shard_report.main(), 2)
                self.assertIn("EXPECTED_SHARDS", stderr.getvalue())

    def test_main_needs_the_kinds_of_the_tier(self) -> None:
        for value in (None, "", "integration process"):
            environment = {
                "REPORT_DIR": ".",
                "SHARD_RESULT": "success",
                "REPORT_TITLE": "Intake integration",
                "EXPECTED_SHARDS": "4",
            }
            if value is not None:
                environment["TIER_KINDS"] = value
            stderr = io.StringIO()
            with (
                self.subTest(value=value),
                mock.patch.dict(os.environ, environment, clear=True),
                redirect_stderr(stderr),
            ):
                self.assertEqual(shard_report.main(), 2)
                self.assertIn("TIER_KINDS", stderr.getvalue())

    def test_main_reports_a_missing_environment_variable(self) -> None:
        stderr = io.StringIO()
        with mock.patch.dict(os.environ, {}, clear=True):
            with redirect_stderr(stderr):
                code = shard_report.main()
        self.assertEqual(code, 2)
        self.assertIn("REPORT_DIR", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
