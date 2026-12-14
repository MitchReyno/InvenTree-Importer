"""Combine one CI shard group's JUnit reports into the workflow summary.

The rollup job runs this after every shard in the group has finished. Exit 0
only when that job result is success, every expected shard uploaded a report,
and every report parsed with no failing test. The workflow skips the rollup, and therefore this program, only
on the condition that skips the shard jobs.
"""

from __future__ import annotations

import json
import os
import sys
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

# The run summary is for triage. The artifact keeps the rest of the report.
FAILURE_LIST_LIMIT = 25
FAILURE_MESSAGE_LIMIT = 2_000


@dataclass(frozen=True)
class TestFailure:
    shard: str
    name: str
    message: str


@dataclass(frozen=True)
class ShardReport:
    name: str
    tests: int
    failed: int
    skipped: int
    duration_seconds: float
    failures: tuple[TestFailure, ...]
    note: str | None


class UnreadableReport(Exception):
    """A shard JUnit file was not well-formed XML."""


def main() -> int:
    try:
        report_dir = Path(os.environ["REPORT_DIR"])
        shard_result = os.environ["SHARD_RESULT"]
        title = os.environ["REPORT_TITLE"]
        raw_expected = os.environ["EXPECTED_SHARDS"]
    except KeyError as error:
        missing = error.args[0]
        print(f"Missing environment variable {missing}", file=sys.stderr)
        return 2
    if not raw_expected.isdecimal() or int(raw_expected) < 1:
        print("EXPECTED_SHARDS must be a count of at least 1", file=sys.stderr)
        return 2

    markdown, code = publish(report_dir, shard_result, title, int(raw_expected))
    sys.stdout.write(markdown)
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with Path(summary_path).open("a", encoding="utf-8") as summary:
            summary.write(markdown)
    return code


def publish(
    report_dir: Path, shard_result: str, title: str, expected: int | None = None
) -> tuple[str, int]:
    """`expected` is the number of shards that must each have uploaded a report."""
    shards = load_reports(report_dir)
    return render(title, shard_result, shards, expected)


def load_reports(report_dir: Path) -> list[ShardReport]:
    if not report_dir.is_dir():
        return []
    directories = [
        child
        for child in report_dir.iterdir()
        if child.is_dir()
        and ((child / "junit.xml").is_file() or (child / "shard.json").is_file())
    ]
    directories.sort(key=lambda directory: directory.name)
    reports = [load_shard(directory) for directory in directories]
    reports.sort(key=lambda shard: shard.name)
    return reports


def load_shard(directory: Path) -> ShardReport:
    name = shard_name(directory)
    junit = directory / "junit.xml"
    if not junit.is_file():
        return ShardReport(name, 0, 0, 0, 0.0, (), "no JUnit report was uploaded")
    try:
        tests, failed, skipped, duration, failures = parse_junit(junit, name)
    except UnreadableReport as error:
        return ShardReport(
            name, 0, 0, 0, 0.0, (), f"JUnit report could not be parsed: {error}"
        )
    return ShardReport(name, tests, failed, skipped, duration, tuple(failures), None)


def shard_name(directory: Path) -> str:
    metadata = directory / "shard.json"
    if not metadata.is_file():
        return directory.name
    try:
        payload = json.loads(metadata.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return directory.name
    name = payload.get("name") if isinstance(payload, dict) else None
    if isinstance(name, str) and name.strip():
        return name.strip()
    return directory.name


def parse_junit(
    path: Path, shard: str
) -> tuple[int, int, int, float, list[TestFailure]]:
    try:
        root = ET.parse(path).getroot()
    except ET.ParseError as error:
        raise UnreadableReport(str(error)) from error

    tests = 0
    failed = 0
    skipped = 0
    duration = 0.0
    failures: list[TestFailure] = []
    for case in root.iter("testcase"):
        tests += 1
        duration += case_seconds(case)
        label = case_label(case)
        problem = case.find("failure")
        if problem is None:
            problem = case.find("error")
        if problem is not None or case.get("failure") or case.get("error"):
            failed += 1
            message = problem_message(problem, case.get("failure") or case.get("error"))
            failures.append(TestFailure(shard, label, clip(message)))
            continue
        if case.find("skipped") is not None:
            skipped += 1
    return tests, failed, skipped, duration, failures


def case_label(case: ET.Element) -> str:
    name = one_line(case.get("name") or "(unnamed)")
    classname = one_line(case.get("classname") or "")
    if classname and classname != name:
        return f"{classname} / {name}"
    return name


def problem_message(problem: ET.Element | None, fallback: str | None) -> str:
    if problem is not None:
        text = (problem.text or "").strip()
        if text:
            return text
        attribute = (problem.get("message") or "").strip()
        if attribute:
            return attribute
    if fallback and fallback.strip():
        return fallback.strip()
    return "failed"


def case_seconds(case: ET.Element) -> float:
    raw = case.get("time")
    if raw is None or raw == "":
        return 0.0
    try:
        return float(raw)
    except ValueError:
        return 0.0


def clip(message: str) -> str:
    text = message.strip()
    if len(text) <= FAILURE_MESSAGE_LIMIT:
        return text
    return text[:FAILURE_MESSAGE_LIMIT].rstrip() + "\n…"


def one_line(value: str) -> str:
    return " ".join(value.split())


def render(
    title: str,
    shard_result: str,
    shards: list[ShardReport],
    expected: int | None = None,
) -> tuple[str, int]:
    code = report_status(shard_result, shards, expected)
    lines = [f"# {title}", "", status_line(shard_result, code), ""]
    if expected is not None and len(shards) != expected:
        lines.append(f"{len(shards)} of {expected} shard reports were uploaded.")
        lines.append("")
    if not shards:
        lines.append("No shard reports were uploaded.")
        lines.append("")
        return "\n".join(lines), code

    lines.append(totals_line(shards))
    lines.append("")
    lines.append("| Shard | Tests | Failed | Skipped | Duration |")
    lines.append("| --- | ---: | ---: | ---: | ---: |")
    for shard in shards:
        lines.append(
            "| "
            + " | ".join(
                (
                    table_cell(shard.name),
                    str(shard.tests),
                    str(shard.failed),
                    str(shard.skipped),
                    format_seconds(shard.duration_seconds),
                )
            )
            + " |"
        )
    lines.append("")

    notes = [shard for shard in shards if shard.note]
    if notes:
        lines.append("## Missing reports")
        lines.append("")
        for shard in notes:
            lines.append(f"- {table_cell(shard.name)}: {shard.note}")
        lines.append("")

    failures = [failure for shard in shards for failure in shard.failures]
    if failures:
        lines.append("## Failures")
        lines.append("")
        shown = failures[:FAILURE_LIST_LIMIT]
        for failure in shown:
            lines.append(
                f"### {table_cell(failure.shard)} — {table_cell(failure.name)}"
            )
            lines.append("")
            lines.append(fence(failure.message))
            lines.append("")
        hidden = len(failures) - len(shown)
        if hidden:
            lines.append(f"{hidden} more failures are in the uploaded shard reports.")
            lines.append("")
    return "\n".join(lines), code


def report_status(
    shard_result: str, shards: list[ShardReport], expected: int | None = None
) -> int:
    if shard_result != "success":
        return 1
    if not shards:
        return 1
    # The jobs' combined result can read success when one shard never ran.
    if expected is not None and len(shards) != expected:
        return 1
    for shard in shards:
        if shard.note is not None or shard.failed:
            return 1
    return 0


def status_line(shard_result: str, code: int) -> str:
    if code == 0:
        return "Every shard succeeded."
    if shard_result == "success":
        return (
            "The shard jobs reported success. The combined report is missing, "
            "unreadable, or contains a failing test."
        )
    return f"The shard jobs finished with `{shard_result}`."


def totals_line(shards: list[ShardReport]) -> str:
    tests = sum(shard.tests for shard in shards)
    failed = sum(shard.failed for shard in shards)
    skipped = sum(shard.skipped for shard in shards)
    return (
        f"{count_phrase(len(shards), 'shard', 'shards')}, "
        f"{count_phrase(tests, 'test', 'tests')}, "
        f"{failed} failed, "
        f"{skipped} skipped."
    )


def count_phrase(count: int, singular: str, plural: str) -> str:
    noun = singular if count == 1 else plural
    return f"{count} {noun}"


def format_seconds(seconds: float) -> str:
    return f"{seconds:.1f}s"


def table_cell(value: str) -> str:
    return one_line(value).replace("|", "\\|")


def fence(message: str) -> str:
    marker = "```"
    while marker in message:
        marker += "`"
    return f"{marker}text\n{message}\n{marker}"


if __name__ == "__main__":
    raise SystemExit(main())
