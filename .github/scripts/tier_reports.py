"""Fetches the integration and functional shard reports for one commit.

Reuses a CI run that already tested the commit, waits for one still running, and starts a
tier-baseline run only when neither exists. Run it locally: `pnpm tier:reports <sha>`.
"""

from __future__ import annotations

import argparse
from collections.abc import Callable
from dataclasses import dataclass
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from typing import Protocol

from tier_baseline import problems

POLL_SECONDS = 30
# A started run takes a moment to be listed.
APPEAR_SECONDS = 180
# Longer than the tiers take, so a stuck run ends the wait.
DEFAULT_WAIT_MINUTES = 90
MAX_WAIT_MINUTES = 360
# One stalled gh call must not outlast the wait.
GH_SECONDS = 120
DOWNLOAD_SECONDS = 900
BASELINE_WORKFLOW = "tier-baseline.yml"
CI_WORKFLOW = "ci.yml"
CI_WORKFLOW_PATH = f".github/workflows/{CI_WORKFLOW}"
# Older runs still upload intake-shard-process-*; reuse of those reports has to find them.
SHARD_ARTIFACT = re.compile(r"intake-shard-(pg|process|functional)-\d+")
WORKFLOW_SCRIPT = re.compile(r"script: '([^']+)'")
# The current workflow can still run a checkout that only has the old names.
SCRIPT_FALLBACK = {
    "test:functional:parallel": "test:process:parallel",
    "test:functional:serial": "test:process:serial",
}


@dataclass(frozen=True)
class Run:
    id: int
    # A re-run keeps the id and uploads again, so reports belong to one attempt.
    attempt: int
    status: str
    conclusion: str | None
    url: str


class Github(Protocol):
    def runs(self, sha: str) -> list[Run]: ...

    def download(self, run_id: int, directory: Path) -> None: ...

    def dispatch(self, sha: str) -> None: ...


class NoReports(Exception):
    pass


def runs_from_api(
    commit_runs: list[dict], baseline_runs: list[dict], sha: str
) -> list[Run]:
    """The runs that tested `sha` itself, newest first.

    A push to the trunk tests the pushed commit. A baseline run tests the commit in its name;
    its own head is the branch it was started from.
    """
    pushes = [
        entry
        for entry in commit_runs
        if entry["event"] == "push"
        # GitHub may add "@<ref>" to the path.
        and entry["path"].split("@")[0] == CI_WORKFLOW_PATH
        and entry["head_sha"] == sha
    ]
    baselines = [
        entry
        for entry in baseline_runs
        if entry["display_title"] == f"Tier baseline {sha}"
    ]
    measured = sorted(pushes + baselines, key=lambda entry: entry["id"], reverse=True)
    return [
        Run(
            entry["id"],
            entry["run_attempt"],
            entry["status"],
            entry["conclusion"],
            entry["html_url"],
        )
        for entry in measured
    ]


def _say(line: str) -> None:
    # Flushed, so progress shows while the output is piped to a file.
    print(line, flush=True)


def shard_artifacts(artifacts: list[dict]) -> list[str]:
    """The unexpired shard reports of a run; a baseline's fast-suite report is not one."""
    names = {
        entry["name"]
        for entry in artifacts
        if not entry["expired"] and SHARD_ARTIFACT.fullmatch(entry["name"])
    }
    return sorted(names)


def find_reports(
    sha: str,
    out: Path,
    github: Github,
    *,
    clock: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
    wait_seconds: float = DEFAULT_WAIT_MINUTES * 60,
    dispatch: bool = True,
    log: Callable[[str], None] = _say,
) -> Path:
    """Returns a directory holding every shard's report for `sha`, or raises NoReports."""
    deadline = clock() + wait_seconds
    rejected: dict[tuple[int, int], list[str]] = {}
    waiting_on: set[tuple[int, int]] = set()
    dispatched_at: float | None = None

    while True:
        runs = github.runs(sha)
        for run in runs:
            key = (run.id, run.attempt)
            if run.status != "completed" or key in rejected:
                continue
            directory = out / f"{run.id}-{run.attempt}"
            github.download(run.id, directory)
            issues = problems(directory, sha, inventory=True)
            if not issues:
                log(f"Reports for {sha} from {run.url}")
                return directory
            rejected[key] = issues
            log(f"Not usable ({run.conclusion}): {run.url}: {'; '.join(issues)}")

        pending = [run for run in runs if run.status != "completed"]
        for run in pending:
            if (run.id, run.attempt) not in waiting_on:
                waiting_on.add((run.id, run.attempt))
                log(f"Waiting for {run.url} ({run.status})")
        if clock() >= deadline:
            still = ", ".join(run.url for run in pending) or "none"
            raise NoReports(
                f"No reports for {sha} after the wait. Still running: {still}"
            )
        if not pending:
            if not dispatch:
                raise NoReports(_summary(sha, rejected))
            if dispatched_at is None:
                github.dispatch(sha)
                dispatched_at = clock()
                log(f"No run to reuse. Started a tier baseline for {sha}")
            elif clock() - dispatched_at >= APPEAR_SECONDS:
                raise NoReports(_summary(sha, rejected))
        # A slow call may have used up the budget; the next pass then ends the wait.
        sleep(max(0.0, min(POLL_SECONDS, deadline - clock())))


def _summary(sha: str, rejected: dict[tuple[int, int], list[str]]) -> str:
    reasons = [
        f"run {run_id}: {'; '.join(issues)}"
        for (run_id, _attempt), issues in rejected.items()
    ]
    return f"No usable reports for {sha}. " + (
        " | ".join(reasons) or "No run tested it."
    )


def scripts_from_package(text: str) -> set[str]:
    scripts = json.loads(text).get("scripts", {})
    return set(scripts) if isinstance(scripts, dict) else set()


def workflow_can_measure(workflow: str, package: str) -> bool:
    """Whether that workflow can run the measured checkout's scripts."""
    # TODO(#1070): a workflow with no shard scripts is treated as able to measure.
    # TODO(#1078): the check ignores whether the shard step runs the fallback.
    have = scripts_from_package(package)
    for script in WORKFLOW_SCRIPT.findall(workflow):
        if script in have:
            continue
        fallback = SCRIPT_FALLBACK.get(script)
        if (
            fallback
            and fallback in have
            and f"{script}) TIER_SCRIPT={fallback}" in workflow
        ):
            continue
        return False
    return True


def unique(names: list[str]) -> list[str]:
    seen = []
    for name in names:
        if name not in seen:
            seen.append(name)
    return seen


class GithubCli:
    """The `gh` command, in the repository of the working directory."""

    def __init__(self, workflow_ref: str | None = None):
        self.workflow_ref = workflow_ref

    def _api(self, path: str) -> dict | list:
        result = subprocess.run(
            ["gh", "api", path],
            check=True,
            capture_output=True,
            text=True,
            timeout=GH_SECONDS,
        )
        return json.loads(result.stdout)

    def _raw(self, path: str) -> str:
        result = subprocess.run(
            ["gh", "api", "-H", "Accept: application/vnd.github.raw", path],
            check=True,
            capture_output=True,
            text=True,
            timeout=GH_SECONDS,
        )
        return result.stdout

    def candidate_refs(self, sha: str) -> list[str]:
        """Branches GitHub can start a baseline from for this commit."""
        default = self._api("repos/{owner}/{repo}")["default_branch"]
        heads = [
            entry["name"]
            for entry in self._api(
                f"repos/{{owner}}/{{repo}}/commits/{sha}/branches-where-head"
            )
        ]
        pulls = [
            entry["head"]["ref"]
            for entry in self._api(f"repos/{{owner}}/{{repo}}/commits/{sha}/pulls")
        ]
        return unique([default, *heads, *pulls])

    def verified_workflow_ref(self, sha: str) -> str:
        """A pushed workflow that can run the measured scripts, or a refusal."""
        package = self._raw(
            f"repos/{{owner}}/{{repo}}/contents/intake-server/package.json?ref={sha}"
        )
        candidates = (
            [self.workflow_ref] if self.workflow_ref else self.candidate_refs(sha)
        )
        for ref in candidates:
            # TODO(#1071): a deleted closed-PR head branch fails this contents read.
            workflow = self._raw(
                "repos/{owner}/{repo}/contents/.github/workflows/"
                f"intake-tests.yml?ref={ref}"
            )
            if workflow_can_measure(workflow, package):
                return ref
        wanted = self.workflow_ref or ", ".join(candidates) or "none"
        raise NoReports(
            f"No pushed workflow can measure {sha}. Checked: {wanted}. "
            "Pass --workflow-ref with a branch whose intake-tests.yml can run "
            "that commit's scripts."
        )

    def runs(self, sha: str) -> list[Run]:
        commit_runs = self._api(
            f"repos/{{owner}}/{{repo}}/actions/workflows/{CI_WORKFLOW}/runs"
            f"?head_sha={sha}&event=push&per_page=100"
        )
        baseline_runs = self._api(
            f"repos/{{owner}}/{{repo}}/actions/workflows/{BASELINE_WORKFLOW}/runs?per_page=100"
        )
        return runs_from_api(
            commit_runs["workflow_runs"], baseline_runs["workflow_runs"], sha
        )

    def download(self, run_id: int, directory: Path) -> None:
        if directory.exists():
            return
        listed = self._api(
            f"repos/{{owner}}/{{repo}}/actions/runs/{run_id}/artifacts?per_page=100"
        )
        names = shard_artifacts(listed["artifacts"])
        directory.parent.mkdir(parents=True, exist_ok=True)
        if not names:
            directory.mkdir()
            return
        # Downloaded beside the target and renamed, so a failed download leaves nothing behind.
        partial = Path(tempfile.mkdtemp(prefix="partial-", dir=directory.parent))
        command = ["gh", "run", "download", str(run_id), "--dir", str(partial)]
        for name in names:
            command += ["--name", name]
        try:
            subprocess.run(
                command,
                check=True,
                capture_output=True,
                text=True,
                timeout=DOWNLOAD_SECONDS,
            )
        except subprocess.SubprocessError:
            shutil.rmtree(partial)
            raise
        partial.replace(directory)

    def dispatch(self, sha: str) -> None:
        command = ["gh", "workflow", "run", BASELINE_WORKFLOW, "-f", f"sha={sha}"]
        command += ["--ref", self.verified_workflow_ref(sha)]
        subprocess.run(
            command, check=True, capture_output=True, text=True, timeout=GH_SECONDS
        )


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("sha", help="Full commit SHA")
    parser.add_argument(
        "--out", type=Path, default=None, help="Default: .temp/tier-reports/<sha>"
    )
    parser.add_argument("--wait-minutes", type=float, default=DEFAULT_WAIT_MINUTES)
    parser.add_argument("--no-dispatch", action="store_true", help="Never start a run")
    parser.add_argument(
        "--workflow-ref",
        default=None,
        help="Branch whose tier-baseline.yml a started run uses. Default: a pushed workflow that can run the measured scripts",
    )
    options = parser.parse_args(argv)
    if not re.fullmatch(r"[0-9a-f]{40}", options.sha):
        parser.error("sha must be a full 40-character commit SHA")
    if not 0 <= options.wait_minutes <= MAX_WAIT_MINUTES:
        parser.error(f"--wait-minutes must be between 0 and {MAX_WAIT_MINUTES}")
    out = options.out or Path(".temp") / "tier-reports" / options.sha
    try:
        directory = find_reports(
            options.sha,
            out,
            GithubCli(options.workflow_ref),
            wait_seconds=options.wait_minutes * 60,
            dispatch=not options.no_dispatch,
        )
    except NoReports as error:
        print(error, file=sys.stderr)
        return 1
    except subprocess.CalledProcessError as error:
        print(f"{' '.join(error.cmd)} failed: {error.stderr.strip()}", file=sys.stderr)
        return 1
    except subprocess.TimeoutExpired as error:
        print(f"{' '.join(error.cmd)} timed out", file=sys.stderr)
        return 1
    print(directory)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
