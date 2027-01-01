"""Combine one CI shard group's JUnit reports into the workflow summary.

The rollup job runs this after every shard in the group has finished. Exit 0
only when that job result is success, every expected shard uploaded a report,
every report parsed with no failing test, and the files in the shards' case
lists are the tier's files, each in one shard. The workflow skips the rollup,
and therefore this program, only on the condition that skips the shard jobs.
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
FILE_LIST_LIMIT = 25

PACKAGE = "intake-server"
# Longest first: a serial file also ends with the functional suffix's last part.
KIND_SUFFIXES = (
    (".functional.serial.test.ts", "serial"),
    (".functional.test.ts", "functional"),
    (".integration.test.ts", "integration"),
    (".policy.test.ts", "policy"),
    (".test.ts", "unit"),
)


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
    kinds = tuple(os.environ.get("TIER_KINDS", "").split())
    known = {kind for _, kind in KIND_SUFFIXES}
    if not kinds or not set(kinds) <= known:
        print("TIER_KINDS must name the tier's kinds of test file", file=sys.stderr)
        return 2

    try:
        elsewhere = files_run_elsewhere(os.environ.get("FILES_RUN_ELSEWHERE", ""))
    except (OSError, ValueError) as error:
        print(f"FILES_RUN_ELSEWHERE could not be read: {error}", file=sys.stderr)
        return 2

    markdown, code = publish(
        report_dir,
        shard_result,
        title,
        int(raw_expected),
        kinds,
        baseline=os.environ.get("BASELINE") == "true",
        elsewhere=elsewhere,
    )
    sys.stdout.write(markdown)
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with Path(summary_path).open("a", encoding="utf-8") as summary:
            summary.write(markdown)
    return code


def files_run_elsewhere(path: str) -> frozenset[str]:
    """The tier's files that another job runs in this run, from a JSON list; no path means none."""
    if not path:
        return frozenset()
    files = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(files, list) or not all(isinstance(file, str) for file in files):
        raise ValueError(f"{path} is not a list of files")
    return frozenset(files)


def publish(
    report_dir: Path,
    shard_result: str,
    title: str,
    expected: int | None = None,
    kinds: tuple[str, ...] | None = None,
    baseline: bool = False,
    elsewhere: frozenset[str] = frozenset(),
) -> tuple[str, int]:
    """`expected` is the number of shards that must each have uploaded a report.

    `kinds` names the tier's kinds of test file, which the shards' case lists
    are held to. `elsewhere` names files of those kinds that no shard may run.
    """
    shards = load_reports(report_dir)
    file_problems: list[str] = []
    file_note = None
    if kinds is not None and baseline and predates_collection_list(report_dir):
        file_note = (
            "The measured commit predates the collection list, "
            "so the files its shards ran are not checked."
        )
    elif kinds is not None:
        file_problems = tier_file_problems(report_dir, kinds, elsewhere)
    return render(title, shard_result, shards, expected, file_problems, file_note)


def predates_collection_list(report_dir: Path) -> bool:
    """Whether every shard says its checkout cannot write a collection list.

    Only a tier baseline measures a commit other than the workflow's own, so
    only there can the list be rightly absent.
    """
    directories = shard_directories(report_dir)
    return bool(directories) and all(
        shard_metadata(directory).get("collection") == "unsupported"
        and not (directory / "collection.json").exists()
        for directory in directories
    )


def shard_directories(report_dir: Path) -> list[Path]:
    if not report_dir.is_dir():
        return []
    return sorted(
        (child for child in report_dir.iterdir() if child.is_dir()),
        key=lambda directory: directory.name,
    )


def file_kind(file: str) -> str | None:
    for suffix, kind in KIND_SUFFIXES:
        if file.endswith(suffix):
            return kind
    return None


def tier_file_problems(
    report_dir: Path,
    kinds: tuple[str, ...],
    elsewhere: frozenset[str] = frozenset(),
) -> list[str]:
    """What stops the shards' case lists from proving the tier ran its files.

    Each shard uploads the measured commit's collection list beside its case
    list. The tier's files are that list's files of the tier's kinds, less those
    another job runs. Every one must be in exactly one shard's case list, and no other file in any.
    """
    problems: list[str] = []
    expected: set[str] | None = None
    ran: dict[str, list[str]] = {}
    for directory in shard_directories(report_dir):
        name = shard_name(directory)
        listed = collection_files(directory / "collection.json", kinds)
        if listed is None:
            problems.append(f"{name}: no readable collection list was uploaded")
        elif expected is None:
            expected = listed
        elif listed != expected:
            problems.append(f"{name}: its collection list differs from another shard's")
        files = inventory_files(directory / "inventory.jsonl")
        if files is None:
            problems.append(f"{name}: no readable case list was uploaded")
            continue
        for file in files:
            ran.setdefault(file, []).append(name)
    if expected is None:
        problems.append(
            "No shard uploaded a collection list, so the files are unchecked"
        )
        return problems
    expected -= elsewhere

    twice = [
        f"{file} ({', '.join(sorted(names))})"
        for file, names in sorted(ran.items())
        if len(names) > 1
    ]
    problems.extend(listed_files("in more than one shard's case list", twice))
    problems.extend(
        listed_files("of the tier in no shard's case list", sorted(expected - set(ran)))
    )
    problems.extend(
        listed_files("in a case list and not of the tier", sorted(set(ran) - expected))
    )
    return problems


def listed_files(what: str, files: list[str]) -> list[str]:
    if not files:
        return []
    shown = files[:FILE_LIST_LIMIT]
    hidden = len(files) - len(shown)
    more = f", and {hidden} more" if hidden else ""
    return [
        f"{count_phrase(len(files), 'file', 'files')} {what}: {', '.join(shown)}{more}"
    ]


def collection_files(path: Path, kinds: tuple[str, ...]) -> set[str] | None:
    """The package's files of these kinds in a collection list, or None if unreadable."""
    try:
        entries = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(entries, list):
        return None
    files: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("file"), str):
            return None
        if entry.get("package") == PACKAGE and file_kind(entry["file"]) in kinds:
            files.add(entry["file"])
    return files


def inventory_files(path: Path) -> set[str] | None:
    """The files a case list names, or None if it is missing or unreadable."""
    try:
        # The reporters end a row with a line feed; a name may hold any other line break.
        lines = path.read_text(encoding="utf-8").split("\n")
    except (OSError, ValueError):
        return None
    files: set[str] = set()
    for line in lines:
        if not line.strip():
            continue
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            return None
        if not is_case_list_row(entry):
            return None
        files.add(entry["file"])
    return files


def is_case_list_row(entry: object) -> bool:
    """A row as the inventory reporters write it: a file, a name path, a type, an outcome."""
    if not isinstance(entry, dict):
        return False
    names = entry.get("names")
    return (
        isinstance(entry.get("file"), str)
        and isinstance(names, list)
        and bool(names)
        and all(isinstance(name, str) for name in names)
        and entry.get("type") in ("suite", "case")
        and entry.get("outcome") in ("pass", "fail", "skip", "todo")
    )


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


def shard_metadata(directory: Path) -> dict:
    """What the shard job recorded about itself, or nothing if unreadable."""
    try:
        payload = json.loads((directory / "shard.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return payload if isinstance(payload, dict) else {}


def shard_name(directory: Path) -> str:
    name = shard_metadata(directory).get("name")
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
    file_problems: list[str] | None = None,
    file_note: str | None = None,
) -> tuple[str, int]:
    file_problems = file_problems or []
    code = report_status(shard_result, shards, expected)
    if file_problems:
        code = 1
    lines = [f"# {title}", "", status_line(shard_result, code), ""]
    if file_note:
        lines.append(file_note)
        lines.append("")
    if file_problems:
        lines.append("## Files the shards ran")
        lines.append("")
        for problem in file_problems:
            lines.append(f"- {table_cell(problem)}")
        lines.append("")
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
            "unreadable, contains a failing test, or does not cover the tier's files."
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
