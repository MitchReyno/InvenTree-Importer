from __future__ import annotations

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tier_baseline import EXPECTED_SHARDS
from tier_reports import (
    APPEAR_SECONDS,
    POLL_SECONDS,
    GithubCli,
    NoReports,
    Run,
    find_reports,
    runs_from_api,
    shard_artifacts,
    workflow_can_measure,
)

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
SHA = "a" * 40
OTHER = "b" * 40
CASE = {"file": "x.test.ts", "names": ["a"], "type": "case", "outcome": "pass"}


def run(
    identity: int,
    status: str = "completed",
    conclusion: str | None = "success",
    attempt: int = 1,
):
    return Run(
        identity, attempt, status, conclusion, f"https://example.test/runs/{identity}"
    )


def write_reports(directory: Path, sha: str = SHA, shards=EXPECTED_SHARDS) -> None:
    for index, (script, shard) in enumerate(shards):
        folder = directory / f"intake-shard-{index}"
        folder.mkdir(parents=True)
        metadata = {
            "name": f"shard {index}",
            "script": script,
            "shard": shard,
            "sha": sha,
        }
        (folder / "shard.json").write_text(json.dumps(metadata))
        (folder / "junit.xml").write_text("<testsuites/>")
        (folder / "inventory.jsonl").write_text(json.dumps(CASE) + "\n")


class FakeGithub:
    """Run lists in the order the tool will see them; the last one repeats."""

    def __init__(self, listings, reports=(), after_dispatch=None):
        self.listings = list(listings)
        self.reports = dict(reports)
        self.after_dispatch = after_dispatch
        self.dispatched = []
        self.downloaded = []

    def runs(self, sha):
        listing = self.listings[0]
        if len(self.listings) > 1:
            self.listings.pop(0)
        return listing

    def download(self, run_id, directory):
        self.downloaded.append(run_id)
        writer = self.reports.get(run_id)
        if writer:
            writer(directory)

    def dispatch(self, sha):
        self.dispatched.append(sha)
        if self.after_dispatch is not None:
            self.listings = list(self.after_dispatch)


class Clock:
    def __init__(self):
        self.now = 0.0
        self.sleeps = 0

    def time(self):
        return self.now

    def sleep(self, seconds):
        # As time.sleep does.
        if seconds < 0:
            raise ValueError("sleep length must be non-negative")
        self.sleeps += 1
        self.now += seconds


class FindReportsTests(unittest.TestCase):
    def find(self, github, clock=None, **options):
        clock = clock or Clock()
        self.clock = clock
        options.setdefault("wait_seconds", 3600)
        return find_reports(
            SHA,
            Path(self.directory),
            github,
            clock=clock.time,
            sleep=clock.sleep,
            log=lambda line: None,
            **options,
        )

    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = temporary.name

    def test_a_finished_run_with_every_report_is_reused(self):
        github = FakeGithub([[run(1)]], {1: write_reports})
        found = self.find(github)
        self.assertEqual(found, Path(self.directory) / "1-1")
        self.assertTrue((found / "intake-shard-0" / "inventory.jsonl").is_file())
        self.assertEqual(github.dispatched, [])
        self.assertEqual(self.clock.sleeps, 0)

    def test_a_pre_rename_run_with_every_report_is_reused(self):
        def old_reports(directory):
            shards = tuple(
                (script.replace("test:functional:", "test:process:"), shard)
                for script, shard in EXPECTED_SHARDS
            )
            write_reports(directory, shards=shards)

        github = FakeGithub([[run(1)]], {1: old_reports})
        self.assertEqual(self.find(github).name, "1-1")
        self.assertEqual(github.dispatched, [])

    def test_a_run_that_failed_a_case_is_still_reused(self):
        github = FakeGithub([[run(1, conclusion="failure")]], {1: write_reports})
        self.assertEqual(self.find(github).name, "1-1")
        self.assertEqual(github.dispatched, [])

    def test_a_run_in_progress_is_waited_for_not_duplicated(self):
        listings = [[run(1, "queued", None)], [run(1, "in_progress", None)], [run(1)]]
        github = FakeGithub(listings, {1: write_reports})
        self.assertEqual(self.find(github).name, "1-1")
        self.assertEqual(github.dispatched, [])
        self.assertEqual(self.clock.sleeps, 2)
        self.assertEqual(self.clock.now, 2 * POLL_SECONDS)

    def test_a_cancelled_run_falls_back_to_a_fresh_one(self):
        listings = [[run(1, "in_progress", None)], [run(1, conclusion="cancelled")]]
        after = [
            [run(1, conclusion="cancelled")],
            [run(2, "in_progress", None), run(1, conclusion="cancelled")],
            [run(2), run(1, conclusion="cancelled")],
        ]
        github = FakeGithub(listings, {2: write_reports}, after_dispatch=after)
        self.assertEqual(self.find(github).name, "2-1")
        self.assertEqual(github.dispatched, [SHA])
        # The cancelled run is read once, not on every poll.
        self.assertEqual(github.downloaded, [1, 2])

    def test_a_run_missing_a_shard_is_not_reused(self):
        def partial(directory):
            write_reports(directory, shards=EXPECTED_SHARDS[:-1])

        github = FakeGithub(
            [[run(1)]],
            {1: partial, 2: write_reports},
            after_dispatch=[[run(2), run(1)]],
        )
        self.assertEqual(self.find(github).name, "2-1")
        self.assertEqual(github.dispatched, [SHA])

    def test_reports_from_another_commit_are_not_reused(self):
        def other(directory):
            write_reports(directory, sha=OTHER)

        github = FakeGithub([[run(1)]], {1: other})
        with self.assertRaises(NoReports) as raised:
            self.find(github, dispatch=False)
        self.assertIn(OTHER, str(raised.exception))

    def test_the_newest_usable_run_wins(self):
        github = FakeGithub(
            [[run(3), run(2), run(1)]], {2: write_reports, 1: write_reports}
        )
        self.assertEqual(self.find(github).name, "2-1")
        self.assertEqual(github.downloaded, [3, 2])

    def test_a_rerun_of_a_rejected_run_is_read_again(self):
        def partial(directory):
            write_reports(directory, shards=EXPECTED_SHARDS[:-1])

        class Rerun(FakeGithub):
            def download(self, run_id, directory):
                self.downloaded.append(directory.name)
                (write_reports if directory.name == "1-2" else partial)(directory)

        # Another run keeps the tool waiting while the rejected one is run again.
        other = run(9, "in_progress", None)
        listings = [[other, run(1)], [other, run(1, attempt=2)]]
        github = Rerun(listings)
        self.assertEqual(self.find(github).name, "1-2")
        self.assertEqual(github.downloaded, ["1-1", "1-2"])
        self.assertEqual(github.dispatched, [])

    def test_a_slow_start_past_the_deadline_ends_the_wait(self):
        clock = Clock()

        class Slow(FakeGithub):
            def dispatch(self, sha):
                super().dispatch(sha)
                clock.now += 5 * POLL_SECONDS

        github = Slow([[]])
        with self.assertRaises(NoReports):
            self.find(github, clock=clock, wait_seconds=POLL_SECONDS)
        self.assertEqual(github.dispatched, [SHA])

    def test_the_last_sleep_stops_at_the_deadline(self):
        github = FakeGithub([[run(1, "in_progress", None)]])
        with self.assertRaises(NoReports):
            self.find(github, wait_seconds=POLL_SECONDS + 7)
        self.assertEqual(self.clock.now, POLL_SECONDS + 7)

    def test_without_dispatch_nothing_is_started(self):
        github = FakeGithub([[]])
        with self.assertRaises(NoReports):
            self.find(github, dispatch=False)
        self.assertEqual(github.dispatched, [])

    def test_a_run_still_going_at_the_deadline_is_not_duplicated(self):
        github = FakeGithub([[run(1, "in_progress", None)]])
        with self.assertRaises(NoReports) as raised:
            self.find(github, wait_seconds=10 * POLL_SECONDS)
        self.assertIn("https://example.test/runs/1", str(raised.exception))
        self.assertEqual(github.dispatched, [])
        self.assertEqual(self.clock.now, 10 * POLL_SECONDS)

    def test_a_dispatched_run_that_never_appears_fails(self):
        github = FakeGithub([[]])
        with self.assertRaises(NoReports):
            self.find(github)
        self.assertEqual(github.dispatched, [SHA])
        self.assertGreaterEqual(self.clock.now, APPEAR_SECONDS)
        self.assertLess(self.clock.now, APPEAR_SECONDS + 2 * POLL_SECONDS)

    def test_a_fresh_run_is_started_once(self):
        after = [[run(2, "in_progress", None)], [run(2, conclusion="failure")]]
        github = FakeGithub([[]], after_dispatch=after)
        with self.assertRaises(NoReports):
            self.find(github)
        self.assertEqual(github.dispatched, [SHA])


class RunsFromApiTests(unittest.TestCase):
    # TODO(#883): nothing checks the requests GithubCli.runs sends.
    def api_run(self, identity, **fields):
        base = {
            "id": identity,
            "run_attempt": 1,
            "status": "completed",
            "conclusion": "success",
            "html_url": f"https://example.test/runs/{identity}",
            "event": "push",
            "head_sha": SHA,
            "path": ".github/workflows/ci.yml",
            "display_title": "a commit",
        }
        return {**base, **fields}

    def test_pushes_of_the_commit_and_baselines_named_for_it_count(self):
        commit_runs = [
            self.api_run(1),
            self.api_run(4, path=".github/workflows/ci.yml@main", status="in_progress"),
            # A pull request run tests the merge commit, not this one.
            self.api_run(2, event="pull_request"),
            self.api_run(3, path=".github/workflows/lint.yml"),
            # A nightly run leaves some files out of the shards.
            self.api_run(8, event="schedule"),
        ]
        baseline_runs = [
            self.api_run(
                5,
                event="workflow_dispatch",
                head_sha=OTHER,
                path=".github/workflows/tier-baseline.yml",
                display_title=f"Tier baseline {SHA}",
                status="in_progress",
                conclusion=None,
            ),
            self.api_run(6, display_title=f"Tier baseline {OTHER}"),
            self.api_run(7, display_title="Tier baseline"),
        ]
        found = runs_from_api(commit_runs, baseline_runs, SHA)
        self.assertEqual([entry.id for entry in found], [5, 4, 1])
        self.assertEqual(found[0].status, "in_progress")
        self.assertIsNone(found[0].conclusion)
        self.assertEqual(found[2].url, "https://example.test/runs/1")


class ShardArtifactsTests(unittest.TestCase):
    def test_only_unexpired_shard_reports_are_downloaded(self):
        def artifact(name, expired=False):
            return {"name": name, "expired": expired}

        listed = [
            artifact("intake-shard-functional-4"),
            artifact("intake-shard-process-3"),
            artifact("intake-shard-pg-0"),
            # A rerun uploads the same name again.
            artifact("intake-shard-pg-0"),
            artifact("intake-shard-pg-1", expired=True),
            artifact("intake-shard-fast"),
            artifact("test-speed-intake-pg"),
        ]
        self.assertEqual(
            shard_artifacts(listed),
            [
                "intake-shard-functional-4",
                "intake-shard-pg-0",
                "intake-shard-process-3",
            ],
        )


class FakeGithubCli(GithubCli):
    def __init__(
        self, packages, workflows, heads=(), pulls=(), default="main", workflow_ref=None
    ):
        super().__init__(workflow_ref)
        self.packages = packages
        self.workflows = workflows
        self.heads = list(heads)
        self.pulls = list(pulls)
        self.default = default
        self.commands = []

    def _api(self, path):
        if path == "repos/{owner}/{repo}":
            return {"default_branch": self.default}
        if path.endswith("/branches-where-head"):
            return [{"name": name} for name in self.heads]
        if path.endswith("/pulls"):
            return [{"head": {"ref": name}} for name in self.pulls]
        raise AssertionError(path)

    def _raw(self, path):
        if "package.json" in path:
            sha = path.rsplit("ref=", 1)[1]
            return self.packages[sha]
        ref = path.rsplit("ref=", 1)[1]
        return self.workflows[ref]


OLD_WORKFLOW = "script: 'test:pg'\nscript: 'test:process:parallel'\nscript: 'test:process:serial'\n"
NEW_WORKFLOW = (
    "script: 'test:pg'\n"
    "script: 'test:functional:parallel'\n"
    "script: 'test:functional:serial'\n"
    "test:functional:parallel) TIER_SCRIPT=test:process:parallel ;;\n"
    "test:functional:serial) TIER_SCRIPT=test:process:serial ;;\n"
)
OLD_PACKAGE = json.dumps(
    {
        "scripts": {
            "test:pg": "vitest",
            "test:process:parallel": "vitest",
            "test:process:serial": "vitest",
        }
    }
)
NEW_PACKAGE = json.dumps(
    {
        "scripts": {
            "test:pg": "vitest",
            "test:functional:parallel": "vitest",
            "test:functional:serial": "vitest",
        }
    }
)


class WorkflowRefTests(unittest.TestCase):
    def test_each_pairing_of_workflow_and_checkout_is_judged(self):
        self.assertTrue(workflow_can_measure(OLD_WORKFLOW, OLD_PACKAGE))
        self.assertFalse(workflow_can_measure(OLD_WORKFLOW, NEW_PACKAGE))
        self.assertTrue(workflow_can_measure(NEW_WORKFLOW, NEW_PACKAGE))
        self.assertTrue(workflow_can_measure(NEW_WORKFLOW, OLD_PACKAGE))
        comment_only = NEW_WORKFLOW.replace(
            "test:functional:parallel) TIER_SCRIPT=test:process:parallel ;;\n",
            "# test:process:parallel\n",
        )
        self.assertFalse(workflow_can_measure(comment_only, OLD_PACKAGE))

    def test_a_head_commit_uses_a_workflow_that_can_run_its_scripts(self):
        github = FakeGithubCli(
            {SHA: NEW_PACKAGE, OTHER: OLD_PACKAGE},
            {"main": OLD_WORKFLOW, "topic": NEW_WORKFLOW},
            heads=["topic"],
            pulls=["topic"],
        )
        self.assertEqual(github.verified_workflow_ref(SHA), "topic")
        self.assertEqual(github.verified_workflow_ref(OTHER), "main")

    def test_a_missing_local_branch_still_uses_the_github_head(self):
        github = FakeGithubCli(
            {SHA: NEW_PACKAGE},
            {"main": OLD_WORKFLOW, "topic": NEW_WORKFLOW},
            heads=["topic"],
        )
        self.assertEqual(github.verified_workflow_ref(SHA), "topic")

    def test_dispatch_refuses_when_no_workflow_can_measure_the_commit(self):
        github = FakeGithubCli(
            {SHA: NEW_PACKAGE},
            {"main": OLD_WORKFLOW},
        )
        with self.assertRaises(NoReports) as raised:
            github.dispatch(SHA)
        self.assertIn("No pushed workflow can measure", str(raised.exception))

    def test_an_explicit_ref_is_still_verified(self):
        github = FakeGithubCli(
            {SHA: NEW_PACKAGE},
            {"main": OLD_WORKFLOW, "topic": NEW_WORKFLOW},
            workflow_ref="main",
        )
        with self.assertRaises(NoReports):
            github.verified_workflow_ref(SHA)
        github.workflow_ref = "topic"
        self.assertEqual(github.verified_workflow_ref(SHA), "topic")


class WorkflowTests(unittest.TestCase):
    def test_every_shard_run_writes_the_case_inventory(self):
        workflow = (WORKFLOWS / "intake-tests.yml").read_text(encoding="utf-8")
        self.assertIn(
            "INTAKE_TEST_INVENTORY: ${{ github.workspace }}/.temp/ci-shard-reports/inventory.jsonl",
            workflow,
        )

    def test_a_baseline_run_is_named_for_the_commit_and_started_only_by_hand(self):
        workflow = (WORKFLOWS / "tier-baseline.yml").read_text(encoding="utf-8")
        self.assertIn("run-name: Tier baseline ${{ inputs.sha }}\n", workflow)
        self.assertNotIn("pull_request", workflow)


if __name__ == "__main__":
    unittest.main()
