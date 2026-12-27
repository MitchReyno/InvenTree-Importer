"""When a CI run may skip its heavy jobs for a draft pull request."""

import io
from contextlib import redirect_stdout
from itertools import pairwise, product
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest import mock

import draft_state

WORKFLOWS = Path(__file__).resolve().parents[1] / "workflows"
REPOSITORY = "owner/repo"


def pull_request(draft):
    return {"pull_request": {"number": 7, "draft": draft}}


def gh_replies(*replies):
    """A `gh` whose calls give these replies in turn: printed text, or an error to raise."""

    def run(command, **options):
        reply = next(remaining)
        if isinstance(reply, Exception):
            raise reply
        return subprocess.CompletedProcess(command, 0, stdout=reply, stderr="")

    remaining = iter(replies)
    return mock.patch.object(draft_state.subprocess, "run", side_effect=run)


def run_main(mode, event):
    """The exit code, the step's output file and what was printed."""
    with TemporaryDirectory() as directory:
        event_path = Path(directory) / "event.json"
        event_path.write_text(json.dumps(event), encoding="utf-8")
        output = Path(directory) / "output"
        environment = {
            "GITHUB_EVENT_PATH": str(event_path),
            "GITHUB_OUTPUT": str(output),
            "GITHUB_REPOSITORY": REPOSITORY,
        }
        printed = io.StringIO()
        with (
            mock.patch.dict(os.environ, environment),
            mock.patch.object(draft_state.time, "sleep"),
            redirect_stdout(printed),
        ):
            code = draft_state.main([mode])
        written = output.read_text(encoding="utf-8") if output.exists() else ""
        return code, written, printed.getvalue()


FAILED = subprocess.CalledProcessError(1, "gh", stderr="HTTP 502")
TIMED_OUT = subprocess.TimeoutExpired("gh", 1)


class SelectTests(unittest.TestCase):
    def test_a_draft_event_skips_only_while_the_pull_request_is_a_draft(self):
        for live, selected in (
            ("true\n", "draft=true\n"),
            ("false\n", "draft=false\n"),
        ):
            with self.subTest(live=live), gh_replies(live) as gh:
                self.assertEqual(
                    run_main("select", pull_request(True))[:2], (0, selected)
                )
                command = gh.call_args.args[0]
                self.assertEqual(
                    command, ["gh", "api", "repos/owner/repo/pulls/7", "--jq", ".draft"]
                )

    def test_an_event_that_is_not_a_draft_runs_the_heavy_jobs_without_a_read(self):
        for event in (pull_request(False), {"before": "a", "after": "b"}, {}):
            with self.subTest(event=event), gh_replies() as gh:
                self.assertEqual(run_main("select", event)[:2], (0, "draft=false\n"))
                gh.assert_not_called()

    def test_a_read_that_keeps_failing_runs_the_heavy_jobs(self):
        for reply in (FAILED, TIMED_OUT, OSError("no gh"), "null\n", ""):
            with self.subTest(reply=reply), gh_replies(*[reply] * 3):
                code, output, printed = run_main("select", pull_request(True))
                self.assertEqual((code, output), (0, "draft=false\n"))
                self.assertIn("::warning::", printed)
                if reply is FAILED:
                    self.assertIn("HTTP 502", printed)

    def test_a_read_that_fails_once_is_tried_again(self):
        with gh_replies(FAILED, "true\n"):
            self.assertEqual(
                run_main("select", pull_request(True))[:2], (0, "draft=true\n")
            )


class ConfirmTests(unittest.TestCase):
    def test_a_run_that_skipped_passes_only_while_the_pull_request_is_a_draft(self):
        with gh_replies("true\n"):
            self.assertEqual(run_main("confirm", pull_request(True))[:2], (0, ""))
        for replies in (("false\n",), (FAILED,) * 3):
            with self.subTest(replies=replies), gh_replies(*replies):
                code, _, printed = run_main("confirm", pull_request(True))
                self.assertEqual(code, 1)
                self.assertIn("::error::", printed)
                self.assertIn("Re-run all jobs", printed)


class EventOrderTests(unittest.TestCase):
    """Every order of up to six events, with the surviving run reading at any point.

    GitHub's concurrency group leaves one run of those started together, and does not promise
    which: https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency
    A payload holds the draft state at its event, and a push or `ready` starts a run, while a
    return to draft starts none (`types` in ci.yml).
    """

    def surviving_run(self, order):
        live, run, waiting = True, None, []
        for event in (*order, "read"):
            if event == "read":
                if waiting:
                    # `swap` leaves the earlier run of those that have not read.
                    payload = waiting[-1]
                    run = {"skipped": self.selected(payload, live)}
                    waiting = []
            elif event == "swap":
                waiting.reverse()
            else:
                if event in ("ready", "draft"):
                    live = event == "draft"
                if event != "draft":
                    waiting.append(live)
        return live, run

    def selected(self, payload, live):
        with gh_replies(json.dumps(live)):
            return "draft=true" in run_main("select", pull_request(payload))[1]

    def test_a_ready_pull_request_never_ends_on_a_run_that_skipped(self):
        saw_skip = saw_swap = False
        for order in product(("push", "ready", "draft", "read", "swap"), repeat=5):
            if any(before == after for before, after in pairwise(order)):
                continue
            live, run = self.surviving_run(("push", *order))
            saw_swap |= order[:2] == ("ready", "swap")
            saw_skip |= live and run is not None and run["skipped"]
            if run is not None and run["skipped"]:
                self.assertTrue(live, order)
        self.assertTrue(saw_skip)
        self.assertTrue(saw_swap)


class WorkflowTests(unittest.TestCase):
    """The workflows take the decision from the script, never from the event."""

    def text(self, name):
        return (WORKFLOWS / name).read_text(encoding="utf-8")

    def job(self, name, job):
        jobs = re.split(
            r"^  ([a-z][\w-]*):\n",
            self.text(name).split("\njobs:\n", 1)[1],
            flags=re.MULTILINE,
        )
        return dict(zip(jobs[1::2], jobs[2::2], strict=True))[job]

    def test_no_workflow_reads_the_draft_state_of_its_event(self):
        for path in sorted(WORKFLOWS.glob("*.yml")):
            text = path.read_text(encoding="utf-8")
            self.assertNotIn("pull_request.draft", text, path.name)
            self.assertNotIn("pull_request_target", text, path.name)

    def test_ci_reads_last_and_hands_the_answer_to_every_heavy_job(self):
        changes = self.job("ci.yml", "changes")
        self.assertIn("      draft: ${{ steps.draft.outputs.draft }}\n", changes)
        self.assertIn("      pull-requests: read\n", changes)
        # Last, so the answer is as late as it can be.
        self.assertRegex(
            changes.rsplit("\n      - ", 1)[1],
            r"id: draft\n        env:\n          GH_TOKEN: \$\{\{ github\.token \}\}\n"
            r"        run: python3 \.github/scripts/draft_state\.py select\n",
        )
        for job in ("test", "intake-tests"):
            self.assertIn(
                "      draft: ${{ needs.changes.outputs.draft == 'true' }}\n",
                self.job("ci.yml", job),
            )
        for job in ("coverage", "test-speed"):
            self.assertIn(
                "!cancelled() && needs.changes.outputs.draft != 'true'",
                self.job("ci.yml", job),
            )

    def test_a_ci_run_that_skipped_reads_again_after_every_job_that_can_be_rerun(self):
        """A rerun of failed jobs keeps the earlier `changes` outputs, and reruns dependents."""
        confirm = self.job("ci.yml", "draft-check")
        self.assertIn(
            "    needs: [changes, test, intake-tests, coverage, test-speed, lint]\n",
            confirm,
        )
        self.assertIn(
            "    if: ${{ !cancelled() && needs.changes.outputs.draft == 'true' }}\n",
            confirm,
        )
        self.assertIn("      pull-requests: read\n", confirm)
        self.assertIn("run: python3 .github/scripts/draft_state.py confirm\n", confirm)
        self.assertNotIn("continue-on-error", confirm)

    def test_every_deep_job_waits_for_the_draft_state(self):
        text = self.text("deep.yml")
        state = self.job("deep.yml", "draft-state")
        self.assertIn("      draft: ${{ steps.draft.outputs.draft }}\n", state)
        self.assertIn("      pull-requests: read\n", state)
        self.assertIn("run: python3 .github/scripts/draft_state.py select\n", state)
        jobs = re.findall(
            r"^  ([a-z][\w-]*):\n", text.split("\njobs:\n", 1)[1], flags=re.MULTILINE
        )
        self.assertGreater(len(jobs), 1)
        for job in jobs:
            if job != "draft-state":
                self.assertIn("    needs: draft-state\n", self.job("deep.yml", job))
                self.assertIn(
                    "    if: ${{ needs.draft-state.outputs.draft != 'true' }}\n",
                    self.job("deep.yml", job),
                )

    def test_a_superseded_pull_request_run_is_still_cancelled(self):
        for name in ("ci.yml", "deep.yml"):
            header = self.text(name).split("\njobs:\n", 1)[0]
            self.assertIn("  cancel-in-progress: true\n", header, name)
        self.assertIn("  group: ci-${{ github.ref }}\n", self.text("ci.yml"))


if __name__ == "__main__":
    unittest.main()
