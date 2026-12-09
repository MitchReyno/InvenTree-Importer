"""Executable CI selection regressions; only Python's standard library and Git."""

from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import unittest
import unittest.mock

from ci_paths import (
    CHECKS,
    PRETTIER_SUFFIXES,
    changed_files,
    changed_paths,
    comment_only_paths,
    select_checks,
)
from comment_changes import is_comment_only_change


class SelectionTests(unittest.TestCase):
    def assert_checks(self, paths, *expected):
        """Compares the application checks; formatting selection has its own tests."""
        self.assertEqual(
            {
                name
                for name, selected in select_checks(paths).items()
                if selected and name != "formatting"
            },
            set(expected) - {"formatting"},
        )
        if "formatting" in expected:
            self.assert_formatting(paths, True)

    def assert_formatting(self, paths, expected):
        self.assertEqual(select_checks(paths)["formatting"], expected)

    def test_formatting_runs_for_prettier_inputs_and_its_configuration(self):
        for path in (
            "frontend/src/App.tsx",
            "contracts/src/match-target.ts",
            "intake-server/src/main.ts",
            "tooling/dev.cjs",
            "tooling/deployment/guest/browser-seccomp.json",
            "frontend/src/styles/tokens.css",
            ".prettierrc.json",
            ".prettierignore",
            ".gitignore",
            ".gitattributes",
            "frontend/.gitattributes",
            "frontend/.prettierrc",
            "frontend/.prettierrc.yaml",
            "contracts/prettier.config.mjs",
            ".editorconfig",
            "frontend/.editorconfig",
            "package.yaml",
            "intake-server/package.yaml",
            "package.json",
            "pnpm-lock.yaml",
            ".json",
            "docs/examples/.ts",
        ):
            with self.subTest(path=path):
                self.assert_formatting([path], True)

    def test_formatting_suffixes_match_the_prettierignore_opt_ins(self) -> None:
        ignore = Path(__file__).resolve().parents[2] / ".prettierignore"
        rules = [
            line
            for line in ignore.read_text().splitlines()
            if line and not line.startswith("#")
        ]
        # Everything is ignored first and directories reopened, so only the opt-ins below apply.
        self.assertEqual(rules[:2], ["*", "!*/"])
        negations = [line for line in rules if line.startswith("!")]
        # The selector only knows suffix opt-ins; any other negation would admit files it misses.
        self.assertEqual(
            [
                line
                for line in negations
                if line != "!*/" and not line.startswith("!**/*.")
            ],
            [],
        )
        opted_in = {
            line.removeprefix("!**/*")
            for line in negations
            if line.startswith("!**/*.")
        }
        self.assertEqual(opted_in, PRETTIER_SUFFIXES)

    def test_formatting_skips_files_prettier_does_not_own(self):
        for path in (
            "README.md",
            "backend/src/invimport/cli.py",
            "intake-server/migrations/0001_foundation.sql",
            "tooling/deployment/guest.compose.yaml",
        ):
            with self.subTest(path=path):
                self.assert_formatting([path], False)

    def test_documentation_does_not_run_application_suites(self):
        for path in (
            "README.md",
            "docs/intake-plan.md",
            "backend/README.md",
            "frontend/ARCHITECTURE.md",
            "intake-server/TESTING.md",
            "contracts/README.md",
            "media-decoder/README.md",
            "spikes/shared/README.md",
            ".github/scripts/README.md",
            ".github/workflows/README.md",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "markdown")

    def test_backend_and_frontend_are_asymmetric(self):
        for path in (
            "backend/src/invimport/cli.py",
            "backend/tests/test_config.py",
            "backend/uv.lock",
            "backend/.python-version",
            "backend/pyproject.toml",
            "spikes/shared/schemas/message.schema.json",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "backend", "backend_lint")
        self.assert_checks(
            ["backend/config/units.yaml"], "backend", "backend_lint", "intake"
        )
        for path in (
            "frontend/src/App.tsx",
            "frontend/vite.config.ts",
            "frontend/tsconfig.json",
            "frontend/eslint.config.js",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "frontend")

    def test_local_inventree_tooling_selects_intake_and_lints_its_python(self):
        for path in (
            "tooling/inventree-dev/cli.cjs",
            "tooling/inventree-dev/compose.yaml",
            "tooling/inventree-dev/seed/fixtures.json",
            "tooling/tests/inventree-dev.test.cjs",
            "tooling/tests/inventree-dev-seed.test.cjs",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "intake")
        self.assert_checks(
            ["tooling/inventree-dev/scripts/bootstrap.py"], "intake", "backend_lint"
        )
        self.assert_checks(["tooling/inventree-dev/README.md"], "markdown")

    def test_deployment_tooling_selects_the_job_running_its_tests(self):
        for path in (
            "tooling/deployment/bridge/guest-egress.py",
            "tooling/deployment/tests/test_guest_egress.py",
            "tooling/deployment/bridge/tool-turn.sh",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "intake")

    def test_openspec_overlap_tooling_selects_its_node_tests(self):
        for path in (
            "tooling/openspec/overlap.mjs",
            "tooling/tests/openspec-overlap.test.mjs",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "intake")

    def test_intake_and_browser_select_actual_contract_consumers_not_python(self):
        for path in (
            "intake-server/src/api/server.ts",
            "intake-server/package.json",
            "intake-server/tsconfig.json",
            "intake-server/migrations/0001_foundation.sql",
            "intake-server/scripts/dev-services.cjs",
            "intake-server/tests/support/database.ts",
            "media-decoder/src/decode.ts",
            "media-decoder/package.json",
            "tooling/dev.cjs",
            "tooling/dev/process.cjs",
            "tooling/tests/dev.test.cjs",
            "tooling/tests/dev-settings.test.cjs",
            "tooling/codex-login.cjs",
            "tooling/tests/codex-login.test.cjs",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "intake")
        for path in (
            "contracts/package.json",
            "contracts/tsconfig.json",
            "contracts/src/index.ts",
            "contracts/generated/api.d.ts",
            "contracts/generated/client.ts",
            "contracts/generated/openapi.json",
            "contracts/vectors/canonical-v1.json",
            "contracts/scripts/generate.cjs",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "intake", "frontend")
        self.assert_checks(
            ["intake-server-other/foo.ts", "contracts-other/schema.json"]
        )
        self.assert_checks(
            ["intake-server/src/config.ts", "frontend/src/App.tsx"],
            "intake",
            "frontend",
        )

    def test_shared_readability_tools_select_both_typescript_consumers(self):
        for path in (
            "eslint.config.mjs",
            "tooling/eslint/readability.mjs",
            "tooling/tests/readability.test.mjs",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "frontend", "intake")
        self.assert_checks(["tooling/unrelated.txt"])
        self.assert_checks(["tooling/eslint/README.md"], "markdown")

    def test_tooling_scripts_select_the_lint_that_checks_them(self):
        for path in ("tooling/deployment/bridge/relay.mjs", "tooling/unrelated.cjs"):
            with self.subTest(path=path):
                self.assert_checks([path], "intake")

    def test_unused_code_tooling_selects_both_typescript_consumers(self):
        for path in (
            "knip.json",
            "tooling/unused-code/check.mjs",
            "tooling/unused-code/baseline.json",
            "tooling/tests/unused-code.test.mjs",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "frontend", "intake")

    def test_openapi_generator_inputs_select_contract_consumers(self):
        for path in (
            "tooling/openapi-generator/index.cjs",
            "tooling/openapi-generator/package.json",
            "tooling/openapi-generator/tsconfig.json",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "frontend", "intake")
        for path in (
            "tooling/openapi-generator/README.md",
            "tooling/openapi-generator/CHANGELOG.markdown",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "markdown")
        # Not contract inputs, but tooling scripts the lint job checks for undefined names.
        self.assert_checks(
            [
                "tooling/openapi-generator-other/index.cjs",
                "tooling/unrelated/index.cjs",
            ],
            "intake",
        )

    def test_shared_skills_agents_and_resources_need_sync_not_full_tests(self):
        for path in (
            ".agents/skills/crop/reference.png",
            ".claude/skills/crop/reference.json",
            ".codex/agents/component-researcher.toml",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "workflow_sync")
        self.assert_checks(
            [".claude/agents/component-researcher.md"], "workflow_sync", "markdown"
        )
        self.assert_checks(
            [".agents/skills/crop/SKILL.md"], "workflow_sync", "markdown"
        )

    def test_either_skill_python_mirror_selects_behavioral_backend_tests(self):
        for root in (".agents/skills", ".claude/skills"):
            for script in (
                "component-photo-crops/scripts/crop.py",
                "company-logos/scripts/scan_logo.py",
            ):
                with self.subTest(root=root, script=script):
                    # Each mirror alone must select the consumers, not only a paired change.
                    self.assert_checks(
                        [f"{root}/{script}"], "backend", "backend_lint", "workflow_sync"
                    )

    def test_api_spec_is_a_backend_test_input_not_ordinary_documentation(self):
        self.assert_checks(["docs/InvenTree API.yaml"], "backend")
        self.assert_checks(["docs/unrelated.yaml"])

    def test_manifests_and_tool_configuration(self):
        for path in (
            "package.json",
            "pnpm-lock.yaml",
            "pnpm-workspace.yaml",
            ".node-version",
        ):
            with self.subTest(path=path):
                self.assert_checks(
                    [path], "frontend", "intake", "markdown", "workflow_sync"
                )
        self.assert_checks(["frontend/package.json"], "frontend", "workflow_sync")
        self.assert_checks([".remarkrc.json", ".gitignore"], "markdown")

    def test_ci_changes_validate_all_jobs(self):
        for path in (
            ".github/workflows/ci.yml",
            ".github/workflows/test.yml",
            ".github/workflows/lint.yml",
            ".github/scripts/ci_paths.py",
            ".github/scripts/test_ci_paths.py",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], *CHECKS)

    def test_any_migrations_entry_selects_intake(self) -> None:
        for path in (
            "intake-server/migrations/0065_add_index.sql",
            "intake-server/migrations/notes.txt",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "intake")
        self.assert_checks(
            ["intake-server/migrations/0065_add_index.md"], "intake", "markdown"
        )

    def test_empty_unrelated_mixed_and_unavailable(self):
        self.assert_checks([])
        self.assert_formatting([], False)
        self.assert_formatting(["LICENSE", ".github/ISSUE_TEMPLATE/bug.yml"], False)
        self.assert_checks(
            ["LICENSE", ".github/ISSUE_TEMPLATE/bug.yml", "frontend-other/file.ts"]
        )
        self.assert_checks(
            ["frontend/src/App.tsx", "docs/design.md"], "frontend", "markdown"
        )
        self.assert_checks(
            ["backend/config/units.yaml", "frontend/src/App.tsx"],
            "backend",
            "backend_lint",
            "frontend",
            "intake",
        )
        self.assert_checks(None, *CHECKS)


TYPESCRIPT = os.environ.get("CI_TYPESCRIPT")
# Changes keep line 1, which must match byte for byte.
HEADER = "'use strict'\n"
PY_HEADER = '"""Fixture."""\n'
needs_typescript = unittest.skipUnless(
    TYPESCRIPT or os.environ.get("GITHUB_ACTIONS"),
    "set CI_TYPESCRIPT to the pinned typescript package",
)


class CommentClassifierTests(unittest.TestCase):
    def assert_comment_only(self, path, before, after, expected, header=HEADER):
        self.assertEqual(
            is_comment_only_change(
                path, (header + before).encode(), (header + after).encode()
            ),
            expected,
        )

    @needs_typescript
    def test_script_comment_edits_are_exempt(self):
        for before, after in (
            ("const a = 1.0; // old\n", "const a = 1.0; // new\n"),
            (
                "/** Old. */\nexport function f() {}\n",
                "/** New. */\nexport function f() {}\n",
            ),
            ("f();\n", "// Added.\nf();\n"),
            ("x = a / b; // old\n", "x = a / b; // new\n"),
            ("x = /a[/]b/; // old\n", "x = /a[/]b/; // new\n"),
            (
                "t = `x ${ {a: 1}.a } // y`; /* old */\n",
                "t = `x ${ {a: 1}.a } // y`; /* new */\n",
            ),
            ("// One long\n// comment.\nf();\n", "// One long comment.\nf();\n"),
        ):
            with self.subTest(before=before):
                self.assert_comment_only("tooling/script.cjs", before, after, True)

    @needs_typescript
    def test_literal_and_code_edits_are_code(self):
        for before, after in (
            ("s = '// a';\n", "s = '// b';\n"),
            ("t = `x // a`;\n", "t = `x // b`;\n"),
            ("t = `${ {a: `// a`}.a }`;\n", "t = `${ {a: `// b`}.a }`;\n"),
            ("x = /a\\/\\/b/;\n", "x = /a\\/\\/c/;\n"),
            ("x = 0x1F; // old\n", "x = 0x1f; // new\n"),
            ("x = 'a'; // old\n", "x = 'b'; // new\n"),
            ("x = a + +b;\n", "x = a ++b;\n"),
            # The removed line break changes automatic semicolon insertion.
            ("return /* old\n */ value;\n", "return /* new */ value;\n"),
        ):
            with self.subTest(before=before):
                self.assert_comment_only("tooling/script.mjs", before, after, False)

    @needs_typescript
    def test_review_reproductions_are_code(self):
        for path, before, after in (
            # Node runs line 2 of the HTML-like comment; TypeScript refuses the syntax.
            (
                "tooling/script.cjs",
                "<!-- /*\nconsole.log('old')\n// */\n",
                "<!-- /*\nconsole.log('new')\n// */\n",
            ),
            (
                "intake-server/src/a.ts",
                "export type Alias = number\n/[//]/.test('/') && console.log('old')\n",
                "export type Alias = number\n/[//]/.test('/') && console.log('new')\n",
            ),
            # Moving an unchanged pragma changes what the bundler may drop.
            (
                "frontend/src/a.ts",
                "const a = /* @__PURE__ */ f()\nconst b = g()\n",
                "const a = f()\nconst b = /* @__PURE__ */ g()\n",
            ),
        ):
            with self.subTest(path=path):
                self.assert_comment_only(path, before, after, False)

    @needs_typescript
    def test_parse_errors_and_tool_pragmas_are_code(self):
        for before, after in (
            ("x = 1; /* old\n", "x = 1; /* new\n"),
            ("x = 'a; // old\n", "x = 'a; // new\n"),
            (
                "// @vitest-environment node\nx;\n",
                "// @vitest-environment node\n// Added.\nx;\n",
            ),
            (
                "// eslint-disable-next-line\nx;\n",
                "// eslint-disable-next-line -- why\nx;\n",
            ),
        ):
            with self.subTest(before=before):
                self.assert_comment_only("frontend/src/a.test.ts", before, after, False)

    def test_first_line_bytes_and_terminator_must_match(self):
        for path, before, after in (
            (
                "tooling/a.cjs",
                "#!/usr/bin/env node\nrun()\n",
                "#!/usr/bin/env node\r\nrun()\n",
            ),
            ("tooling/a.cjs", "run() // old\n", "run() // new\n"),
            (
                "backend/a.py",
                "#!/usr/bin/env python3\nx = 1\n",
                "#!/usr/bin/python3\nx = 1\n",
            ),
            ("backend/a.py", "x = 1  # old\n", "x = 1  # new\n"),
        ):
            with self.subTest(path=path, before=before):
                self.assertFalse(
                    is_comment_only_change(path, before.encode(), after.encode())
                )

    def test_scripts_are_code_without_the_pinned_compiler(self):
        with unittest.mock.patch.dict(os.environ, {"CI_TYPESCRIPT": ""}):
            self.assert_comment_only(
                "tooling/a.cjs", "f() // old\n", "f() // new\n", False
            )
        missing = {
            "CI_TYPESCRIPT": "/nonexistent/typescript",
            "PATH": os.environ["PATH"],
        }
        with (
            unittest.mock.patch.dict(os.environ, missing),
            redirect_stdout(io.StringIO()),
        ):
            self.assert_comment_only(
                "tooling/a.cjs", "f() // old\n", "f() // new\n", False
            )

    @needs_typescript
    def test_only_understood_suffixes_and_roots_are_exempt(self):
        for path in (
            "frontend/src/App.tsx",
            "frontend/src/legacy.jsx",
            "frontend/src/styles.css",
            ".github/scripts/ci_paths.py",
            "intake-server/migrations/0001_foundation.ts",
            "contracts/src/index.ts",
            "tooling/openapi-generator/index.cjs",
        ):
            with self.subTest(path=path):
                self.assert_comment_only(path, "x; // old\n", "x; // new\n", False)
        for suffix in (".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"):
            with self.subTest(suffix=suffix):
                self.assert_comment_only(
                    f"intake-server/src/a{suffix}", "x; // old\n", "x; // new\n", True
                )

    def test_python_comments_are_exempt_and_code_is_not(self):
        self.assert_comment_only(
            "backend/src/a.py",
            "x = 1  # old\n\ndef f():\n    # old\n    return x\n",
            "x = 1  # new\n# added\ndef f():\n    # new\n    return x\n",
            True,
            header=PY_HEADER,
        )
        for before, after in (
            ('def f():\n    """Old."""\n', 'def f():\n    """New."""\n'),
            ("# coding: utf-8\nx = 1\n", "# coding: latin-1\nx = 1\n"),
            ("x = (  # old\n", "x = (  # new\n"),
            ("x = f()  # noqa: E1\n", "x = f()  # noqa: E2\n"),
            ("x = 1  # old\n", "x = 2  # new\n"),
            # The debug text is part of the output: `x=1` against `x = 1`.
            ('print(f"{x=}")  # old\n', 'print(f"{x = }")  # new\n'),
        ):
            with self.subTest(before=before):
                self.assert_comment_only(
                    "backend/src/a.py", before, after, False, header=PY_HEADER
                )

    def test_identical_or_binary_contents_are_not_comment_only(self):
        self.assert_comment_only("backend/src/a.py", "x = 1\n", "x = 1\n", False)
        self.assertFalse(
            is_comment_only_change("frontend/src/a.ts", b"x;\n\0// a", b"x;\n\0// b")
        )


class CommentOnlySelectionTests(unittest.TestCase):
    def selected(self, paths, comment_only=()):
        return {
            name
            for name, wanted in select_checks(paths, frozenset(comment_only)).items()
            if wanted
        }

    def test_comment_only_app_code_selects_static_checks_instead_of_tests(self):
        path = "intake-server/src/api/server.ts"
        self.assertEqual(self.selected([path], [path]), {"intake_static", "formatting"})
        path = "frontend/src/main.ts"
        self.assertEqual(
            self.selected([path], [path]), {"frontend_static", "formatting"}
        )
        path = "eslint.config.mjs"
        self.assertEqual(
            self.selected([path], [path]),
            {"frontend_static", "intake_static", "formatting"},
        )

    def test_comment_only_python_keeps_lint_and_mirror_checks(self):
        path = "backend/src/invimport/cli.py"
        self.assertEqual(self.selected([path], [path]), {"backend_lint"})
        path = ".claude/skills/company-logos/scripts/scan_logo.py"
        self.assertEqual(
            self.selected([path], [path]), {"backend_lint", "workflow_sync"}
        )

    def test_a_code_change_elsewhere_still_runs_its_tests(self):
        comment = "intake-server/src/api/server.ts"
        code = "frontend/src/main.ts"
        self.assertEqual(
            self.selected([comment, code], [comment]),
            {"intake_static", "frontend", "formatting"},
        )
        code = "intake-server/src/config.ts"
        self.assertEqual(
            self.selected([comment, code], [comment]),
            {"intake", "intake_static", "formatting"},
        )

    def test_ci_definitions_and_migrations_are_never_exempt(self):
        for path in (".github/scripts/ci_paths.py", ".github/workflows/ci.yml"):
            with self.subTest(path=path):
                self.assertEqual(self.selected([path], [path]), set(CHECKS))
        path = "intake-server/migrations/0002_backfill.ts"
        self.assertEqual(self.selected([path], [path]), {"intake", "formatting"})


WORKFLOWS = Path(__file__).resolve().parents[1] / "workflows"
ROOT = Path(__file__).resolve().parents[2]
# Each static flag, the reusable workflow input it feeds, and the commands that input must run.
STATIC_ROUTES = {
    "intake_static": (
        "lint.yml",
        "intake-static",
        {
            "typecheck": [
                "pnpm --filter @invimport/contracts check:generated",
                "pnpm --filter @invimport/contracts typecheck",
                "pnpm --filter @invimport/media-decoder typecheck",
                "pnpm --filter @invimport/intake-server typecheck",
                "tests/event-kinds.test.ts",
                "tests/session-failures.test.ts",
                "tests/capture-boundaries.test.ts",
            ],
            "frontend": ["pnpm lint:readability", "pnpm lint:tooling"],
        },
    ),
    "frontend_static": (
        "lint.yml",
        "frontend-static",
        {
            "typecheck": ["pnpm --filter @invimport/frontend typecheck"],
            "frontend": [
                "pnpm lint:readability",
                "pnpm --filter @invimport/frontend lint",
            ],
        },
    ),
    "formatting": ("lint.yml", "formatting", {"formatting": ["pnpm format:check"]}),
    "backend_lint": ("lint.yml", "backend", {"backend": ["ruff check"]}),
    "workflow_sync": (
        "test.yml",
        "workflow-sync",
        {"workflow-sync": ["tests/test_project_workflow_sync.py"]},
    ),
}


def workflow_jobs(name: str) -> dict[str, str]:
    """Each job's text in a reusable workflow, keyed by job id."""
    text = (WORKFLOWS / name).read_text(encoding="utf-8")
    jobs = text.split("\njobs:\n", 1)[1]
    parts = re.split(r"^  ([a-z][\w-]*):\n", jobs, flags=re.MULTILINE)
    return dict(zip(parts[1::2], parts[2::2], strict=True))


def step_guards(job: str, command: str) -> str:
    """The job `if` plus the `if` of the step that runs the command."""
    job_guard = re.search(r"^    if: (.*)$", job, flags=re.MULTILINE)
    steps = job.split("\n      - ")
    step = next(step for step in steps if command in step)
    step_guard = re.search(r"^\s+if: (.*)$", step, flags=re.MULTILINE)
    return " ".join(match.group(1) for match in (job_guard, step_guard) if match)


class WorkflowRouteTests(unittest.TestCase):
    def test_comment_only_routes_run_their_static_commands(self):
        path = "intake-server/src/a.ts"
        selected = select_checks([path], frozenset({path}))
        self.assertTrue(selected["intake_static"] and not selected["intake"])
        for flag, (workflow, input_name, jobs) in STATIC_ROUTES.items():
            found = workflow_jobs(workflow)
            for job, commands in jobs.items():
                for command in commands:
                    with self.subTest(flag=flag, job=job, command=command):
                        self.assertIn(
                            f"inputs.{input_name}", step_guards(found[job], command)
                        )

    def test_ci_passes_static_flags_to_lint_but_not_to_tests(self):
        ci = (WORKFLOWS / "ci.yml").read_text(encoding="utf-8")
        for output in ("frontend_static", "intake_static"):
            self.assertIn(f"steps.paths.outputs.{output}", ci)
        lint, test, database = (
            ci.split(f"\n  {job}:\n", 1)[1].split("\n\n", 1)[0]
            for job in ("lint", "test", "intake-database")
        )
        self.assertIn("frontend-static:", lint)
        self.assertIn("intake-static:", lint)
        self.assertNotIn("static", test + database)

    def test_audit_files_exist(self):
        for command in STATIC_ROUTES["intake_static"][2]["typecheck"]:
            if command.startswith("tests/"):
                with self.subTest(command=command):
                    self.assertTrue((ROOT / "intake-server" / command).is_file())

    def test_classifier_compiler_matches_the_server_lockfile_entry(self):
        ci = (WORKFLOWS / "ci.yml").read_text(encoding="utf-8")
        pinned = re.findall(r"typescript@(\S+)", ci)
        lock = (ROOT / "pnpm-lock.yaml").read_text(encoding="utf-8")
        server = lock.split("\n  intake-server:\n", 1)[1].split("\n\n", 1)[0]
        locked = re.search(
            r"\n      typescript:\n        specifier: \S+\n        version: (\S+)",
            server,
        )
        self.assertEqual(pinned, [locked.group(1)])


class GitComparisonTests(unittest.TestCase):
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

    def push_event(self, base, head):
        return {"before": base, "after": head}

    def pr_event(self, base, head):
        return {"pull_request": {"base": {"sha": base}, "head": {"sha": head}}}

    def selection(self, base, head):
        changes = changed_files("push", self.push_event(base, head), self.root)
        paths = [change.path for change in changes]
        comment_only = comment_only_paths(changes, self.root)
        return comment_only, {
            name
            for name, wanted in select_checks(paths, comment_only).items()
            if wanted
        }

    @needs_typescript
    def test_comment_only_and_code_commits_select_different_checks(self):
        server = "intake-server/src/server.ts"
        backend = "backend/src/cli.py"
        self.write(server, "import 'node:fs'\nexport const port = 1; // Old.\n")
        self.write(backend, '"""CLI."""\nPORT = 1  # Old.\n')
        base = self.commit()
        self.write(
            server, "import 'node:fs'\n// Added.\nexport const port = 1; // New.\n"
        )
        self.write(backend, '"""CLI."""\nPORT = 1  # New.\n')
        comments = self.commit()
        self.assertEqual(
            self.selection(base, comments),
            (
                frozenset({server, backend}),
                {"intake_static", "formatting", "backend_lint"},
            ),
        )
        self.write(
            server, "import 'node:fs'\n// Added.\nexport const port = 2; // New.\n"
        )
        code = self.commit()
        self.assertEqual(
            self.selection(comments, code),
            (frozenset(), {"intake", "formatting"}),
        )
        self.assertEqual(
            self.selection(base, code),
            (frozenset({backend}), {"intake", "formatting", "backend_lint"}),
        )

    def test_mode_changes_additions_and_deletions_are_code(self):
        script = "tooling/dev.cjs"
        self.write(script, "'use strict'\nrun(); // Old.\n")
        base = self.commit()
        self.write(script, "'use strict'\nrun(); // New.\n")
        (self.root / script).chmod(0o755)
        self.write("tooling/added.cjs", "// Only a comment.\n")
        head = self.commit()
        self.assertEqual(self.selection(base, head)[0], frozenset())

    def test_shebang_line_ending_of_an_executable_fixture_is_code(self):
        fixture = "intake-server/tests/fixtures/model-catalog-cli.cjs"
        self.write(fixture, "#!/usr/bin/env node\nrun() // Old.\n")
        (self.root / fixture).chmod(0o755)
        base = self.commit()
        (self.root / fixture).write_bytes(b"#!/usr/bin/env node\r\nrun() // Old.\n")
        head = self.commit()
        self.assertEqual(self.git("ls-tree", head, fixture).split()[0], "100755")
        self.assertEqual(
            self.selection(base, head), (frozenset(), {"intake", "formatting"})
        )

    def test_pr_merge_base_excludes_new_base_only_files(self):
        self.git("checkout", "-qb", "fork-head")
        self.write("frontend/src/App.tsx", "fork change\n")
        head = self.commit()
        self.git("checkout", "base")
        self.write("backend/src/base_only.py", "base change\n")
        base = self.commit()
        paths = changed_paths("pull_request", self.pr_event(base, head), self.root)
        self.assertEqual(paths, ["frontend/src/App.tsx"])
        self.assertTrue(select_checks(paths)["frontend"])
        self.assertFalse(select_checks(paths)["backend"])
        # Pushes compare actual endpoints, not the PR merge base.
        self.assertEqual(
            set(changed_paths("push", self.push_event(base, head), self.root)),
            {"backend/src/base_only.py", "frontend/src/App.tsx"},
        )

    def test_push_spans_all_commits_and_detects_deletions(self):
        self.write("backend/config/units.yaml", "units: []\n")
        self.commit()
        (self.root / "README.md").unlink()
        head = self.commit()
        paths = changed_paths("push", self.push_event(self.initial, head), self.root)
        self.assertEqual(set(paths), {"README.md", "backend/config/units.yaml"})
        self.assertTrue(select_checks(paths)["backend"])
        self.assertTrue(select_checks(paths)["markdown"])

    def test_more_than_300_files_are_not_truncated(self):
        for index in range(350):
            self.write(f"docs/file-{index}.md", "documentation\n")
        self.write("frontend/src/App.tsx", "last relevant path\n")
        head = self.commit()
        paths = changed_paths(
            "pull_request", self.pr_event(self.initial, head), self.root
        )
        self.assertEqual(len(paths), 351)
        self.assertTrue(select_checks(paths)["frontend"])
        self.assertFalse(select_checks(paths)["backend"])

    def test_api_spec_deletion_and_rename_retain_backend_ownership(self):
        spec = "docs/InvenTree API.yaml"
        archived = "docs/archived-api.yaml"
        for operation in ("delete", "rename"):
            with self.subTest(operation=operation):
                self.write(spec, "paths: {}\n")
                base = self.commit()
                if operation == "delete":
                    (self.root / spec).unlink()
                else:
                    self.git("mv", spec, archived)
                head = self.commit()
                for event_name, event in (
                    ("push", self.push_event(base, head)),
                    ("pull_request", self.pr_event(base, head)),
                ):
                    paths = changed_paths(event_name, event, self.root)
                    self.assertEqual(
                        set(paths),
                        {spec} if operation == "delete" else {spec, archived},
                    )
                    self.assertEqual(
                        {
                            name
                            for name, selected in select_checks(paths).items()
                            if selected
                        },
                        {"backend"},
                    )

    def test_contract_move_and_server_deletion_select_actual_consumers(self):
        self.write("contracts/src/example.ts", "export const example = 'fixture'\n")
        base = self.commit()
        (self.root / "frontend").mkdir()
        self.git("mv", "contracts/src/example.ts", "frontend/example.ts")
        moved = self.commit()
        paths = changed_paths("pull_request", self.pr_event(base, moved), self.root)
        self.assertEqual(
            {name for name, selected in select_checks(paths).items() if selected},
            {"frontend", "intake", "formatting"},
        )
        self.write("intake-server/migrations/fixture.sql", "SELECT 1;\n")
        base = self.commit()
        (self.root / "intake-server/migrations/fixture.sql").unlink()
        deleted = self.commit()
        paths = changed_paths("push", self.push_event(base, deleted), self.root)
        self.assertEqual(
            {name for name, selected in select_checks(paths).items() if selected},
            {"intake"},
        )

    def test_generator_deletion_and_move_retain_contract_consumers(self):
        generator = "tooling/openapi-generator/index.cjs"
        archived = "tooling/archived-generator.cjs"
        for operation in ("delete", "rename"):
            with self.subTest(operation=operation):
                self.write(generator, "module.exports = 'fixture'\n")
                base = self.commit()
                if operation == "delete":
                    (self.root / generator).unlink()
                else:
                    self.git("mv", generator, archived)
                head = self.commit()
                for event_name, event in (
                    ("push", self.push_event(base, head)),
                    ("pull_request", self.pr_event(base, head)),
                ):
                    paths = changed_paths(event_name, event, self.root)
                    self.assertEqual(
                        set(paths),
                        {generator} if operation == "delete" else {generator, archived},
                    )
                    self.assertEqual(
                        {
                            name
                            for name, selected in select_checks(paths).items()
                            if selected
                        },
                        {"frontend", "intake", "formatting"},
                    )

    def test_rename_uses_old_and_new_paths_with_unusual_names(self):
        old = "backend/config/odd\nname.yaml"
        new = "docs/renamed file.md"
        self.write(old, "retained content\n")
        base = self.commit()
        (self.root / new).parent.mkdir()
        self.git("mv", old, new)
        head = self.commit()
        paths = changed_paths("push", self.push_event(base, head), self.root)
        self.assertEqual(set(paths), {old, new})
        self.assertTrue(select_checks(paths)["backend"])
        self.assertTrue(select_checks(paths)["markdown"])
        # Also test a PR moving a file into an application from unrelated docs.
        (self.root / "frontend").mkdir()
        self.git("mv", new, "frontend/renamed.ts")
        renamed = self.commit()
        paths = changed_paths("pull_request", self.pr_event(head, renamed), self.root)
        self.assertEqual(set(paths), {new, "frontend/renamed.ts"})
        self.assertTrue(select_checks(paths)["frontend"])
        self.assertTrue(select_checks(paths)["markdown"])
        self.assertFalse(select_checks(paths)["backend"])

    def test_no_changes_new_branch_missing_history_and_missing_merge_base(self):
        self.assertEqual(
            changed_paths(
                "push", self.push_event(self.initial, self.initial), self.root
            ),
            [],
        )
        with redirect_stdout(io.StringIO()):
            self.assertIsNone(
                changed_paths(
                    "push", self.push_event("0" * 40, self.initial), self.root
                )
            )
            self.assertIsNone(
                changed_paths(
                    "push", self.push_event("a" * 40, self.initial), self.root
                )
            )
        self.git("checkout", "--orphan", "unrelated")
        self.git("rm", "-rf", ".")
        self.write("other.txt", "unrelated history\n")
        head = self.commit()
        with redirect_stdout(io.StringIO()):
            self.assertIsNone(
                changed_paths(
                    "pull_request", self.pr_event(self.initial, head), self.root
                )
            )

    def test_invalid_event_or_revision_fails_instead_of_skipping(self):
        with self.assertRaises(ValueError):
            changed_paths("pull_request_target", {}, self.root)
        with self.assertRaises(ValueError):
            changed_paths("push", self.push_event("--help", self.initial), self.root)

    def test_event_file_to_github_outputs(self):
        self.write("frontend/src/App.tsx", "change\n")
        head = self.commit()
        event = self.root / "event.json"
        event.write_text(
            json.dumps(self.pr_event(self.initial, head)), encoding="utf-8"
        )
        output = self.root / "outputs"
        subprocess.run(
            ["python3", str(Path(__file__).with_name("ci_paths.py"))],
            cwd=self.root,
            check=True,
            env=os.environ
            | {
                "GITHUB_EVENT_PATH": str(event),
                "GITHUB_EVENT_NAME": "pull_request",
                "GITHUB_OUTPUT": str(output),
            },
            capture_output=True,
        )
        self.assertEqual(
            output.read_text().splitlines(),
            [
                "backend=false",
                "backend_lint=false",
                "frontend=true",
                "markdown=false",
                "workflow_sync=false",
                "intake=false",
                "formatting=true",
                "frontend_static=false",
                "intake_static=false",
            ],
        )


if __name__ == "__main__":
    unittest.main()
