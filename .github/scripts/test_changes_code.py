"""Whether a change counts as code for the closing-reference check, and how CI runs it."""

import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import unittest

from changes_code import changes_code
from comment_changes import may_be_comment_only

CI = Path(__file__).resolve().parents[1] / "workflows" / "ci.yml"
CLOSING = CI.with_name("closing-references.yml")


class ChangesCodeTests(unittest.TestCase):
    def counts_as_code(self, paths, comment_only=()):
        return changes_code(paths, frozenset(comment_only))

    def test_docs_and_plans_are_not_code(self):
        plan = [
            "docs/openspec.md",
            "openspec/changes/bi-041-test-kinds-and-test-kit/.openspec.yaml",
            "openspec/changes/bi-041-test-kinds-and-test-kit/design.md",
        ]
        self.assertFalse(self.counts_as_code(plan))
        self.assertFalse(self.counts_as_code([".github/PULL_REQUEST_TEMPLATE.md"]))

    def test_comment_only_scripts_are_not_code(self):
        skill = (
            ".claude/skills/inventree-stock-import/browser-scripts/alldatasheet/"
            "01-hide-adblock-wall.js"
        )
        for path in ("intake-server/src/server.ts", "frontend/src/App.tsx", skill):
            with self.subTest(path=path):
                self.assertFalse(self.counts_as_code([path], [path]))
        # CI still runs the skill mirror check for it; the closing check sets it aside.
        self.assertTrue(may_be_comment_only(skill))
        plan = "openspec/changes/plan/design.md"
        self.assertFalse(self.counts_as_code([plan, skill], [skill]))
        # ci_paths never treats a Python change as comment-only, so it is always code.
        python = "backend/src/invimport/cli.py"
        self.assertFalse(may_be_comment_only(python))
        self.assertTrue(self.counts_as_code([python]))

    def test_code_skills_ci_and_an_unknown_base_are_code(self):
        for paths in (
            ["intake-server/src/server.ts"],
            ["backend/src/invimport/cli.py"],
            ["frontend/src/App.tsx", "docs/notes.md"],
            [".claude/skills/crop/SKILL.md"],
            [".github/workflows/ci.yml"],
            ["tooling/known-issues/check.cjs"],
            None,
        ):
            with self.subTest(paths=paths):
                self.assertTrue(self.counts_as_code(paths))


class EventOutputTests(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.git("init", "-q", "-b", "base")
        self.git("config", "user.email", "ci-test@example.invalid")
        self.git("config", "user.name", "CI filter tests")
        self.write("README.md", "initial\n")
        self.initial = self.commit()

    def git(self, *args):
        return subprocess.run(
            ["git", *args], cwd=self.root, check=True, capture_output=True, text=True
        ).stdout.strip()

    def write(self, name, body):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body, encoding="utf-8")

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-qm", "test change")
        return self.git("rev-parse", "HEAD")

    def output_for(self, event_name, event):
        event_path = self.root / "event.json"
        event_path.write_text(json.dumps(event), encoding="utf-8")
        output = self.root / "outputs"
        output.unlink(missing_ok=True)
        subprocess.run(
            ["python3", str(Path(__file__).with_name("changes_code.py"))],
            cwd=self.root,
            check=True,
            env=os.environ
            | {
                "GITHUB_EVENT_PATH": str(event_path),
                "GITHUB_EVENT_NAME": event_name,
                "GITHUB_OUTPUT": str(output),
            },
            capture_output=True,
        )
        return output.read_text().splitlines()

    def pr_event(self, base, head):
        return {"pull_request": {"base": {"sha": base}, "head": {"sha": head}}}

    def test_event_file_to_github_output(self):
        self.write("openspec/changes/plan/design.md", "plan\n")
        plan = self.commit()
        self.assertEqual(
            self.output_for("pull_request", self.pr_event(self.initial, plan)),
            ["code=false"],
        )
        self.write("frontend/src/App.tsx", "change\n")
        fix = self.commit()
        self.assertEqual(
            self.output_for("pull_request", self.pr_event(self.initial, fix)),
            ["code=true"],
        )
        self.assertEqual(
            self.output_for("push", {"before": self.initial, "after": plan}),
            ["code=false"],
        )


class WorkflowStepTests(unittest.TestCase):
    def test_only_the_closing_reference_check_reruns_on_a_body_edit(self):
        """ci.yml ignores title and body edits; closing-references.yml checks them."""
        ci = CI.read_text(encoding="utf-8")
        self.assertEqual(
            pull_request_types(ci),
            {"opened", "synchronize", "reopened", "ready_for_review"},
        )
        self.assertNotIn("closing-references.cjs", ci)
        self.assertNotIn("changes_code.py", ci)

        workflow = CLOSING.read_text(encoding="utf-8")
        self.assertEqual(
            pull_request_types(workflow),
            {"opened", "synchronize", "reopened", "edited"},
        )
        self.assertIn("  pull-requests: read\n", workflow)
        self.assertIn("  issues: read\n", workflow)
        self.assertIn("    name: Closing references\n", workflow)
        classify = workflow.index("run: python3 .github/scripts/changes_code.py")
        check = workflow.index("run: node tooling/known-issues/closing-references.cjs")
        self.assertLess(classify, check)
        step = workflow[:classify].rsplit("\n      - ", 1)[1]
        self.assertIn("        id: code\n", step)
        self.assertIn(
            "CHANGES_CODE: ${{ steps.code.outputs.code }}", workflow[classify:check]
        )

    def test_a_body_edit_cannot_cancel_a_ci_run(self):
        groups = [
            re.search(
                r"^  group: (.+)$", path.read_text(encoding="utf-8"), re.MULTILINE
            )
            for path in (CI, CLOSING)
        ]
        self.assertTrue(all(groups))
        self.assertNotEqual(groups[0].group(1), groups[1].group(1))

    def test_both_workflows_classify_with_the_same_compiler(self):
        pins = [
            re.findall(r"typescript@(\S+)", path.read_text(encoding="utf-8"))
            for path in (CI, CLOSING)
        ]
        self.assertEqual(len(pins[0]), 1)
        self.assertEqual(pins[0], pins[1])

    def test_a_draft_skips_the_heavy_jobs_and_ready_runs_them(self):
        """Sharded database tests, full suites and the deep profile."""
        workflows = CI.parent
        ci = workflows.joinpath("ci.yml").read_text(encoding="utf-8")
        # Test and Intake Tests are told of a draft. Coverage gathers what they measured, so it
        # has nothing to gather on one and skips itself.
        self.assertEqual(ci.count("github.event.pull_request.draft == true"), 2)
        coverage = ci[ci.index("\n  coverage:\n") : ci.index("\n  lint:\n")]
        self.assertEqual(coverage.count("github.event.pull_request.draft != true"), 1)
        self.assertEqual(ci.count("github.event.pull_request.draft != true"), 1)
        suites = workflows.joinpath("test.yml").read_text(encoding="utf-8")
        # Backend, frontend other, frontend component, the frontend rollup, packages and
        # tooling, and end-to-end.
        self.assertEqual(suites.count("!inputs.draft"), 6)
        intake = workflows.joinpath("intake-tests.yml").read_text(encoding="utf-8")
        # Unit, policy, the integration and functional shards, and their two rollups.
        self.assertEqual(intake.count("!inputs.draft"), 6)
        direct = "github.event.pull_request.draft == false"
        self.assertIn(
            direct, workflows.joinpath("deep.yml").read_text(encoding="utf-8")
        )
        for name in ("lint.yml", "closing-references.yml"):
            text = workflows.joinpath(name).read_text(encoding="utf-8")
            self.assertNotIn("draft", text, name)
        for name in ("ci.yml", "deep.yml"):
            self.assertIn(
                "ready_for_review",
                workflows.joinpath(name).read_text(encoding="utf-8"),
                name,
            )


def pull_request_types(workflow: str) -> set[str]:
    types = re.search(r"^  pull_request:\n    types: \[(.*)\]$", workflow, re.MULTILINE)
    assert types is not None
    return {name.strip() for name in types.group(1).split(",")}


if __name__ == "__main__":
    unittest.main()
