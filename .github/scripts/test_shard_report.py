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

    def test_main_reports_a_missing_environment_variable(self) -> None:
        stderr = io.StringIO()
        with mock.patch.dict(os.environ, {}, clear=True):
            with redirect_stderr(stderr):
                code = shard_report.main()
        self.assertEqual(code, 2)
        self.assertIn("REPORT_DIR", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
