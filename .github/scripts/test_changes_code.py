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


class ChangesCodeTests(unittest.TestCase):
    def counts_as_code(self, paths, comment_only=()):
        return changes_code(paths, frozenset(comment_only))

    def test_docs_and_plans_are_not_code(self):
        plan = [
            "docs/PLANNED_FUNCTIONALITY.md",
            "openspec/changes/test-kinds-and-test-kit/.openspec.yaml",
            "openspec/changes/test-kinds-and-test-kit/design.md",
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
    def test_changed_paths_checks_closing_references_on_every_body_edit(self):
        ci = CI.read_text(encoding="utf-8")
        types = re.search(r"^  pull_request:\n    types: \[(.*)\]$", ci, re.MULTILINE)
        self.assertIsNotNone(types)
        self.assertEqual(
            {name.strip() for name in types.group(1).split(",")},
            {"opened", "synchronize", "reopened", "edited"},
        )
        job = ci.split("\n  changes:\n", 1)[1].split("\n  test:\n", 1)[0]
        self.assertIn("    name: Changed paths\n", job)
        self.assertIn("      pull-requests: read\n", job)
        self.assertIn("      issues: read\n", job)
        classify = job.index("run: python3 .github/scripts/changes_code.py")
        check = job.index("run: node tooling/known-issues/closing-references.cjs")
        self.assertLess(classify, check)
        step = job[: classify].rsplit("\n      - ", 1)[1]
        self.assertIn("        id: code\n", step)
        self.assertIn("        if: github.event_name == 'pull_request'\n", step)
        self.assertIn(
            "CHANGES_CODE: ${{ steps.code.outputs.code }}", job[classify:check]
        )


if __name__ == "__main__":
    unittest.main()
