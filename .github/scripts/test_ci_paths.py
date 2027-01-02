"""Executable CI selection regressions; only Python's standard library and Git."""

from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
from tempfile import TemporaryDirectory
import textwrap
import unittest
import unittest.mock

from ci_paths import (
    CHECKS,
    DEEP_CONTRACT_INPUTS,
    DEEP_INPUTS,
    PRETTIER_SUFFIXES,
    RECHECK_EVENTS,
    changed_files,
    changed_paths,
    comment_only_paths,
    select_checks,
    select_deep,
    select_new_seeds,
)
import comment_changes
from comment_changes import is_comment_only_change


def select_checks_names(paths):
    return {name for name, selected in select_checks(paths).items() if selected}


class DeepSelectionTests(unittest.TestCase):
    def selected(self, paths, event_name="pull_request", comment_only=()):
        flags = select_deep(event_name, paths, frozenset(comment_only))
        return {name for name, wanted in flags.items() if wanted}

    def test_a_pull_request_runs_deep_what_its_paths_can_break(self):
        for path in (
            "test-kit/src/profile.ts",
            "test-kit/package.json",
            "intake-server/tests/deep-files.json",
            "tooling/test-placement/deep-unit.cjs",
            ".github/workflows/intake-tests.yml",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.selected([path]), {"deep"})
        for path in (
            "contracts/package.json",
            "contracts/src/validation-schemas.ts",
            "contracts/src/validation-equivalence.deep.test.ts",
            "contracts/tests/support/schema-corpus.ts",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.selected([path]), {"deep_contracts"})
                self.assertTrue((ROOT / path).is_file())
        for path in (".github/workflows/ci.yml", ".github/workflows/test.yml"):
            with self.subTest(path=path):
                self.assertEqual(self.selected([path]), {"deep", "deep_contracts"})

    def test_every_deep_selection_also_selects_the_suites_that_hold_it(self):
        for path in DEEP_INPUTS | DEEP_CONTRACT_INPUTS | {"test-kit/src/profile.ts"}:
            with self.subTest(path=path):
                self.assertTrue(select_checks([path])["intake"])
        self.assertTrue(select_checks(["test-kit/src/profile.ts"])["frontend"])

    def test_other_changes_run_nothing_deep(self):
        for path in (
            "contracts/src/index.ts",
            "intake-server/src/main.ts",
            "frontend/src/App.tsx",
            "test-kit/README.md",
            ".github/workflows/lint.yml",
            ".github/scripts/ci_paths.py",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.selected([path]), set())
        kit = "test-kit/src/profile.ts"
        self.assertEqual(self.selected([kit], comment_only=[kit]), set())
        self.assertEqual(
            self.selected([kit, "test-kit/src/io.ts"], comment_only=[kit]), {"deep"}
        )

    def test_only_the_nightly_and_manual_runs_go_deep_on_main(self):
        self.assertEqual(self.selected(["test-kit/src/profile.ts"], "push"), set())
        self.assertEqual(self.selected(None, "push"), set())
        # A pull request whose base cannot be read runs everything.
        self.assertEqual(self.selected(None), {"deep", "deep_contracts"})
        for event_name in RECHECK_EVENTS:
            self.assertEqual(
                self.selected(None, event_name), {"deep", "deep_contracts"}
            )

    def test_a_nightly_or_manual_event_runs_every_suite_deep(self):
        with TemporaryDirectory() as tmp:
            event, output = Path(tmp, "event.json"), Path(tmp, "outputs")
            # A scheduled event names no commits to compare.
            event.write_text('{"schedule": "17 15 * * *"}', encoding="utf-8")
            for event_name in RECHECK_EVENTS:
                output.write_text("", encoding="utf-8")
                subprocess.run(
                    ["python3", str(Path(__file__).with_name("ci_paths.py"))],
                    cwd=tmp,
                    check=True,
                    env=os.environ
                    | {
                        "GITHUB_EVENT_PATH": str(event),
                        "GITHUB_EVENT_NAME": event_name,
                        "GITHUB_OUTPUT": str(output),
                    },
                    capture_output=True,
                )
                lines = output.read_text(encoding="utf-8").splitlines()
                self.assertEqual(
                    [line.removesuffix("=true") for line in lines],
                    [*CHECKS, "deep", "deep_contracts", "new_seeds"],
                )

    def test_only_a_nightly_or_manual_run_searches_new_cases(self):
        for event_name in ("pull_request", "push", *RECHECK_EVENTS):
            new = event_name in ("schedule", "workflow_dispatch")
            self.assertEqual(select_new_seeds(event_name), {"new_seeds": new})
        setting = "\nenv:\n  SEQUENCE_NEW_SEEDS: ${{ inputs.new-seeds && '1' || '' }}\n"
        for caller, name in (
            ("test", "test.yml"),
            ("intake-tests", "intake-tests.yml"),
        ):
            for new in (False, True):
                selected = {
                    **select_checks(None),
                    **select_deep("push", None),
                    "new_seeds": new,
                }
                self.assertEqual(workflow_inputs(caller, selected)["new-seeds"], new)
            text = (WORKFLOWS / name).read_text(encoding="utf-8")
            self.assertEqual(text.count(setting), 1, name)
            self.assertFalse(boolean_defaults(name)["new-seeds"], name)


class SelectionTests(unittest.TestCase):
    def assert_checks(self, paths, *expected):
        """Compares the application checks; formatting and e2e selection have their own tests."""
        self.assertEqual(
            {
                name
                for name, selected in select_checks(paths).items()
                if selected and name not in ("formatting", "e2e")
            },
            set(expected) - {"formatting", "e2e"},
        )
        if "formatting" in expected:
            self.assert_formatting(paths, True)

    def assert_formatting(self, paths, expected):
        self.assertEqual(select_checks(paths)["formatting"], expected)

    def test_e2e_runs_with_either_app_job_or_its_own_package(self):
        for path in (
            "frontend/src/App.tsx",
            "intake-server/src/main.ts",
            "intake-server/tests/fixtures/e2e-server.ts",
            "contracts/src/index.ts",
            "test-kit/src/profile.ts",
            "pnpm-lock.yaml",
            "tooling/dev/supervisor.cjs",
            ".github/workflows/test.yml",
        ):
            with self.subTest(path=path):
                self.assertTrue(select_checks([path])["e2e"])
        for path in (
            "backend/src/invimport/cli.py",
            "docs/intake-plan.md",
            "e2e/README.md",
            "frontend/TESTING.md",
            ".claude/skills/example/SKILL.md",
            "LICENSE",
        ):
            with self.subTest(path=path):
                self.assertFalse(select_checks([path])["e2e"])

    def test_e2e_package_selects_its_job_and_the_typescript_lint(self):
        for path in (
            "e2e/journeys/capture.spec.ts",
            "e2e/tests/fixture-teardown.test.ts",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "intake_static", "formatting")
                self.assertTrue(select_checks([path])["e2e"])
        # Tooling tests, which the intake job runs, read these.
        for path in (
            "e2e/playwright.config.ts",
            "e2e/package.json",
            "e2e/scripts/ci.cjs",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "intake", "intake_static", "formatting")
                self.assertTrue(select_checks([path])["e2e"])
        self.assert_checks(["e2e/README.md"], "markdown")

    def test_e2e_follows_the_app_jobs_in_every_selection(self):
        sample = [
            "frontend/src/App.tsx",
            "intake-server/src/main.ts",
            "backend/src/invimport/cli.py",
            "docs/intake-plan.md",
            "tooling/tests/dev.test.cjs",
            "test-kit/src/profile.ts",
            "e2e/journeys/routes.spec.ts",
            "e2e/README.md",
            "frontend/package.json",
            ".agents/skills/example/run.py",
        ]
        for path in sample:
            with self.subTest(path=path):
                checks = select_checks([path])
                own = path.startswith("e2e/") and not path.endswith(".md")
                self.assertEqual(
                    checks["e2e"], checks["frontend"] or checks["intake"] or own
                )

    def test_the_hook_config_alone_selects_the_formatting_tests(self):
        for path in (
            ".pre-commit-config.yaml",
            "backend/pyproject.toml",
            "backend/uv.lock",
            "backend/.python-version",
        ):
            with self.subTest(path=path):
                self.assert_formatting([path], True)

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
            "frontend/index.html",
            "frontend/src/build.ts",
            "frontend/src/main.tsx",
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
            "tooling/deployment/keeper/keeper.mjs",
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

    def test_test_placement_and_budget_tooling_select_both_test_jobs(self):
        # The guard runs inside both apps' test runs and the report reads both apps' reports,
        # so a guard-only or budget-only change must run both test jobs.
        for path in (
            "tooling/test-placement/guard.mjs",
            "tooling/test-placement/vitest-guard.mjs",
            "tooling/tests/test-placement.test.mjs",
            "tooling/test-budgets/report.cjs",
            "tooling/test-budgets/timings.cjs",
            "tooling/tests/test-budgets.test.mjs",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "frontend", "intake", "formatting")
        for path in (
            "tooling/test-budgets/budgets.json",
            "tooling/test-budgets/allow.json",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "frontend", "intake", "formatting")
        self.assert_checks(["tooling/test-placement/README.md"], "markdown")

    def test_the_coverage_runner_selects_both_test_jobs(self):
        # The test jobs of both apps measure through it, and its tests run with the tooling suite.
        self.assert_checks(
            ["tooling/test-coverage/run.cjs"], "frontend", "intake", "formatting"
        )
        self.assert_checks(["tooling/test-coverage/README.md"], "markdown")

    def test_the_obligations_tooling_selects_both_test_jobs(self):
        # Every coverage config reads the inventory, and the coverage runner reads the levels.
        for path in (
            "tooling/test-obligations/inventory.cjs",
            "tooling/test-obligations/levels.cjs",
            "tooling/test-obligations/check.cjs",
            "tooling/test-obligations/triggers.cjs",
            # The Coverage job runs this one over the test jobs' reports.
            "tooling/test-obligations/written-lines.cjs",
            "tooling/tests/test-obligations.test.mjs",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "frontend", "intake", "formatting")
        # A tooling test reads the gap list's format, so the list runs it.
        self.assert_checks(["tooling/test-obligations/gaps.txt"], "frontend", "intake")
        # The checker's tests read the register too.
        self.assert_checks(
            ["tooling/test-obligations/register.json"], "frontend", "intake"
        )
        self.assert_checks(["tooling/test-obligations/README.md"], "markdown")

    def test_the_test_kit_selects_both_test_jobs(self):
        for path in (
            "test-kit/src/profile.ts",
            "test-kit/package.json",
            "test-kit/src/profile.test.ts",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "frontend", "intake", "formatting")
        self.assert_checks(["test-kit/README.md"], "markdown")

    def test_placement_lint_runs_for_guard_budget_and_test_changes(self):
        for path in (
            "tooling/test-placement/check.cjs",
            "tooling/test-placement/allow.cjs",
            "tooling/test-budgets/report.cjs",
            "intake-server/tests/unit/local/a.test.ts",
            "frontend/src/a.test.ts",
        ):
            with self.subTest(path=path):
                self.assertIn(PLACEMENT_LINT, ci_commands([path]))

    def test_any_file_under_tooling_tests_selects_the_suite_inventory(self):
        for path in (
            "tooling/tests/nested/example.test.js",
            "tooling/tests/example.spec.ts",
        ):
            with self.subTest(path=path):
                self.assertIn("intake", select_checks_names([path]))

    def test_frontend_runner_and_config_select_the_tooling_tests_that_probe_them(self):
        # The placement probes in `pnpm test:tooling` run in the Intake job.
        for path in (
            "frontend/vite.config.ts",
            "frontend/eslint.config.js",
            "frontend/src/test-setup.ts",
            "frontend/tsconfig.json",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "frontend", "intake")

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

    def test_api_spec_is_a_test_input_not_ordinary_documentation(self):
        # The intake inventory fake, and so the e2e fixture, reads it at startup.
        self.assert_checks(["docs/InvenTree API.yaml"], "backend", "intake")
        self.assertTrue(select_checks(["docs/InvenTree API.yaml"])["e2e"])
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

    def test_the_table_ownership_analyser_selects_intake(self) -> None:
        for path in (
            "tooling/data-layer/ownership.cjs",
            "tooling/data-layer/ownership.d.cts",
            "intake-server/table-ownership.json",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "intake")

    def test_the_clock_list_and_its_check_select_intake(self) -> None:
        for path in (
            "intake-server/clock-rule.json",
            "tooling/clock/rule-checks.cjs",
        ):
            with self.subTest(path=path):
                self.assert_checks([path], "intake")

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
            # The printer writes both as 1000, but the function's source text differs.
            (
                "console.log((() => 1_000).toString())\n",
                "console.log((() => 1000).toString())\n",
            ),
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

    @needs_typescript
    def test_placement_exceptions_are_code(self):
        # The placement guard reads this comment, so adding or removing one changes a test run.
        allow = "// test-placement-allow: network binds one loopback port\n"
        for path in (
            "intake-server/tests/unit/local/a.test.ts",
            "frontend/src/a.test.ts",
        ):
            for before, after in (
                ("x()\n", allow + "x()\n"),
                (allow + "x()\n", "x()\n"),
            ):
                with self.subTest(path=path, adding=before == "x()\n"):
                    self.assert_comment_only(path, before, after, False)

    @needs_typescript
    def test_compiler_directives_are_code_in_any_case(self):
        directives = (
            "// @TS-NOCHECK\n",
            "/// <REFERENCE path='./types.d.ts' />\n",
            "/// <reference types='node' />\n",
            "/// <reference lib='dom' />\n",
            "// @ts-check\n",
            "/** @jsx h */\n",
        )
        never = re.compile(r"(?!)")
        for directive in directives:
            for text_guard in (True, False):
                with (
                    self.subTest(directive=directive, text_guard=text_guard),
                    unittest.mock.patch.object(
                        comment_changes,
                        "SCRIPT_PRAGMA",
                        comment_changes.SCRIPT_PRAGMA if text_guard else never,
                    ),
                ):
                    # Directives count only in the file's leading comments.
                    self.assert_comment_only(
                        "frontend/src/a.ts",
                        "// Note.\nconst x: number = 1\n",
                        directive + "const x: number = 1\n",
                        False,
                        header="// Header.\n",
                    )
        with unittest.mock.patch.object(comment_changes, "SCRIPT_PRAGMA", never):
            self.assert_comment_only(
                "frontend/src/a.ts",
                "x()\n// Note.\ny()\n",
                "x()\n// @ts-expect-error\ny()\n",
                False,
            )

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
            "frontend/src/legacy.jsx",
            "frontend/src/styles.css",
            "backend/src/a.py",
            "intake-server/src/a.mts",
            "intake-server/src/a.cts",
            ".github/scripts/ci_paths.py",
            "intake-server/migrations/0001_foundation.ts",
            "contracts/src/index.ts",
            "tooling/openapi-generator/index.cjs",
        ):
            with self.subTest(path=path):
                self.assert_comment_only(path, "x; // old\n", "x; // new\n", False)
        for suffix in (".js", ".mjs", ".cjs", ".ts", ".tsx"):
            with self.subTest(suffix=suffix):
                self.assert_comment_only(
                    f"frontend/src/a{suffix}", "x; // old\n", "x; // new\n", True
                )

    @needs_typescript
    def test_tsx_comment_edits_are_exempt_and_jsx_text_is_not(self):
        self.assert_comment_only(
            "frontend/src/App.tsx",
            "export function A() {\n  // old\n  return <b>keep</b>\n}\n",
            "export function A() {\n  // new\n  return <b>keep</b>\n}\n",
            True,
        )
        self.assert_comment_only(
            "frontend/src/App.tsx",
            "export function A() {\n  return <b>// old</b>\n}\n",
            "export function A() {\n  return <b>// new</b>\n}\n",
            False,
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

    def test_python_is_never_comment_only(self):
        for path in (
            "backend/src/invimport/cli.py",
            ".claude/skills/company-logos/scripts/scan_logo.py",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.selected([path], [path]), self.selected([path]))
        self.assertEqual(
            self.selected(["backend/src/invimport/cli.py"]),
            {"backend", "backend_lint"},
        )

    def test_a_code_change_elsewhere_still_runs_its_tests(self):
        comment = "intake-server/src/api/server.ts"
        code = "frontend/src/main.ts"
        self.assertEqual(
            self.selected([comment, code], [comment]),
            {"intake_static", "frontend", "formatting", "e2e"},
        )
        code = "intake-server/src/config.ts"
        self.assertEqual(
            self.selected([comment, code], [comment]),
            {"intake", "intake_static", "formatting", "e2e"},
        )

    def test_ci_definitions_and_migrations_are_never_exempt(self):
        for path in (".github/scripts/ci_paths.py", ".github/workflows/ci.yml"):
            with self.subTest(path=path):
                self.assertEqual(self.selected([path], [path]), set(CHECKS))
        path = "intake-server/migrations/0002_backfill.ts"
        self.assertEqual(self.selected([path], [path]), {"intake", "formatting", "e2e"})


WORKFLOWS = Path(__file__).resolve().parents[1] / "workflows"
ROOT = Path(__file__).resolve().parents[2]
CONDITION_TOKEN = re.compile(
    r"\s*(\(|\)|&&|\|\||!|true\b|false\b|always\(\)|cancelled\(\)|inputs\.[a-z][\w-]*)"
)


def evaluate(expression: str, inputs: dict[str, bool]) -> bool:
    """`inputs.x`, `!`, `&&`, `||`, parentheses, boolean literals, `always()` and `cancelled()`.

    The routes modelled here are runs nobody cancelled, so `cancelled()` is false and `always()`
    is true. Anything else fails.
    """
    tokens = []
    position = 0
    expression = expression.strip()
    while position < len(expression):
        match = CONDITION_TOKEN.match(expression, position)
        if not match:
            raise ValueError(f"unsupported condition: {expression!r}")
        tokens.append(match.group(1))
        position = match.end()

    def either(index):
        value, index = both(index)
        while index < len(tokens) and tokens[index] == "||":
            right, index = both(index + 1)
            value = value or right
        return value, index

    def both(index):
        value, index = unary(index)
        while index < len(tokens) and tokens[index] == "&&":
            right, index = unary(index + 1)
            value = value and right
        return value, index

    def unary(index):
        token = tokens[index]
        if token == "!":
            value, index = unary(index + 1)
            return not value, index
        if token == "(":
            value, index = either(index + 1)
            if tokens[index] != ")":
                raise ValueError(f"unbalanced condition: {expression!r}")
            return value, index + 1
        if token in ("true", "false"):
            return token == "true", index + 1
        if token == "always()":
            return True, index + 1
        if token == "cancelled()":
            return False, index + 1
        if token.startswith("inputs."):
            return inputs[token.removeprefix("inputs.")], index + 1
        raise ValueError(f"unsupported condition: {expression!r}")

    value, end = either(0)
    if end != len(tokens):
        raise ValueError(f"unsupported condition: {expression!r}")
    return value


def unwrap(condition: str) -> str:
    match = re.fullmatch(r"\$\{\{(.*)\}\}", condition.strip())
    return match.group(1) if match else condition


def workflow_jobs(name: str) -> dict[str, str]:
    """Each job's text in a workflow, keyed by job id."""
    text = (WORKFLOWS / name).read_text(encoding="utf-8")
    jobs = text.split("\njobs:\n", 1)[1]
    parts = re.split(r"^  ([a-z][\w-]*):\n", jobs, flags=re.MULTILINE)
    return dict(zip(parts[1::2], parts[2::2], strict=True))


def commands_run(
    name: str, inputs: dict[str, bool], jobs: tuple[str, ...] = (), steps: bool = True
) -> list[str]:
    """The `run` commands of steps whose job and step conditions hold.

    With `steps` false only job conditions are resolved, for shards whose step conditions
    depend on earlier step outcomes.
    """
    commands = []
    for job_id, job in workflow_jobs(name).items():
        if jobs and job_id not in jobs:
            continue
        guard = re.search(r"^    if: (.*)$", job, flags=re.MULTILINE)
        if guard and not evaluate(unwrap(guard.group(1)), inputs):
            continue
        for step in job.split("\n      - ")[1:]:
            step_guard = re.search(r"^\s*if: (.*)$", step, flags=re.MULTILINE)
            if (
                steps
                and step_guard
                and not evaluate(unwrap(step_guard.group(1)), inputs)
            ):
                continue
            run = re.search(r"^\s*run: (.*)$", step, flags=re.MULTILINE)
            if run:
                commands.append(run.group(1))
    return commands


def job_condition(name: str, job: str, inputs: dict[str, bool]) -> bool:
    """Whether a job's own condition holds, for one whose steps are another job's."""
    guard = re.search(r"^    if: (.*)$", workflow_jobs(name)[job], flags=re.MULTILINE)
    assert guard is not None
    return evaluate(unwrap(guard.group(1)), inputs)


def workflow_inputs(caller: str, selected: dict[str, bool]) -> dict[str, bool]:
    """What ci.yml passes the reusable workflow its `caller` job calls."""
    ci = workflow_jobs("ci.yml")
    outputs = dict(
        re.findall(
            r"^      ([\w-]+): \$\{\{ steps\.paths\.outputs\.(\w+) \}\}$",
            ci["changes"],
            flags=re.MULTILINE,
        )
    )
    block = ci[caller].split("    with:\n", 1)[1]
    inputs = {}
    for line in block.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        name, value = line.strip().split(": ", 1)
        flag = re.fullmatch(
            r"\$\{\{ needs\.changes\.outputs\.([\w-]+) == 'true' \}\}", value
        )
        if value == "${{ needs.changes.outputs.draft == 'true' }}":
            # The runs modelled here are pushes and ready pull requests.
            inputs[name] = False
        elif flag:
            inputs[name] = selected[outputs[flag.group(1)]]
        elif value in ("true", "false", "${{ true }}", "${{ false }}"):
            inputs[name] = "true" in value
        elif value == "${{ needs.changes.outputs.coverage-kinds }}":
            # No job's condition reads the kinds: they only say which runs measure coverage.
            continue
        else:
            raise ValueError(f"unsupported input: {line!r}")
    return inputs


def boolean_defaults(name: str) -> dict[str, bool]:
    """The boolean inputs a reusable workflow declares a default for, as a caller that omits them gets."""
    text = (WORKFLOWS / name).read_text(encoding="utf-8").split("\njobs:\n", 1)[0]
    return {
        key: value == "true"
        for key, value in re.findall(
            r"^      ([\w-]+):\n        type: boolean\n(?:        required: false\n)?"
            r"        default: (true|false)$",
            text,
            flags=re.MULTILINE,
        )
    }


def caller_runs(caller: str) -> bool:
    """A ci.yml caller job's own `if`; any form the evaluator does not know fails."""
    guard = re.search(
        r"^    if: (.*)$", workflow_jobs("ci.yml")[caller], flags=re.MULTILINE
    )
    if guard is None:
        return True
    # The runs modelled here are pushes and pull requests, never the nightly run.
    condition = unwrap(guard.group(1)).replace(
        "github.event_name == 'pull_request' || github.event_name == 'push'", "true"
    )
    return evaluate(condition, {})


def ci_commands(paths, comment_only=(), event_name="push") -> list[str]:
    selected = select_checks(paths, frozenset(comment_only)) | select_deep(
        event_name, paths, frozenset(comment_only)
    )
    selected |= select_new_seeds(event_name)
    commands = []
    if caller_runs("test"):
        commands += commands_run("test.yml", workflow_inputs("test", selected))
    if caller_runs("lint"):
        commands += commands_run("lint.yml", workflow_inputs("lint", selected))
    if caller_runs("intake-tests"):
        inputs = {
            **boolean_defaults("intake-tests.yml"),
            **workflow_inputs("intake-tests", selected),
        }
        commands += commands_run("intake-tests.yml", inputs, ("unit", "policy"))
        commands += commands_run(
            "intake-tests.yml", inputs, ("integration", "functional"), steps=False
        )
    return commands


INTAKE_TYPECHECKS = [
    "pnpm --filter @invimport/contracts check:generated",
    "pnpm --filter @invimport/contracts typecheck",
    "pnpm --filter @invimport/media-decoder typecheck",
    "pnpm --filter @invimport/intake-server typecheck",
    "pnpm --filter @invimport/test-kit typecheck",
]
SOURCE_AUDITS = "pnpm --filter @invimport/intake-server test:policy"
# The source audits the static-only typecheck job must keep running.
REQUIRED_AUDITS = {
    "src/live/event-kinds.policy.test.ts",
    "src/agents/session-failures.policy.test.ts",
    "src/capture/capture-boundaries.policy.test.ts",
}


OWNING_PROJECT = """
const { projectOf } = require('./tooling/test-placement/node-projects.cjs')
const [name, ...files] = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
console.log(JSON.stringify(files.map((file) => projectOf(name, file))))
"""


def project_files(projects, package):
    """The test files of a package that the named Vitest projects own, by the ownership list."""
    files = sorted(
        path.relative_to(package).as_posix()
        for root in ("src", "tests")
        for path in (package / root).rglob("*.test.ts")
    )
    owners = subprocess.run(
        ["node", "-e", OWNING_PROJECT],
        input=json.dumps([package.name, *files]),
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return {
        file
        for file, owner in zip(files, json.loads(owners), strict=True)
        if owner in projects
    }


def audit_inventory(script, package=ROOT / "intake-server"):
    """The files a package test script collects: a Vitest script's projects, or a built-in
    runner script's named files and quoted globs, expanded."""
    tokens = shlex.split(script)
    if tokens[:2] == ["vitest", "run"]:
        projects = {
            tokens[index + 1]
            for index, token in enumerate(tokens[:-1])
            if token == "--project"
        }
        return project_files(projects, package)
    files = set()
    for token in tokens:
        if token.startswith("-") or not token.endswith(".ts"):
            continue
        if any(character in token for character in "*?["):
            files.update(
                path.relative_to(package).as_posix()
                for path in package.glob(token)
                if path.is_file()
            )
        elif (package / token).is_file():
            files.add(token)
    return files


def missing_audits(script, package=ROOT / "intake-server"):
    return sorted(REQUIRED_AUDITS - audit_inventory(script, package))


LOGGED = ' 2>&1 | tee "$RUNNER_TEMP/tests.log"'
FRONTEND_TYPECHECK = "pnpm --filter @invimport/frontend typecheck"
FRONTEND_TEST_RUN = (
    "node tooling/test-budgets/vitest-projects.cjs"
    ' "$RUNNER_TEMP/test-reports" "$RUNNER_TEMP/test-reports/vitest-projects.json"'
    ' coverage "$COVERAGE_KINDS"'
)
FRONTEND_OTHER_TESTS = FRONTEND_TEST_RUN + " --except component" + LOGGED
FRONTEND_COMPONENT_TESTS = (
    FRONTEND_TEST_RUN + ' --only component --shard "$SHARD"' + LOGGED
)
FRONTEND_TESTS = (FRONTEND_OTHER_TESTS, FRONTEND_COMPONENT_TESTS)
PLACEMENT_LINT = "pnpm lint:tests"
INTAKE_UNIT = (
    'node tooling/test-budgets/time-runs.cjs "$RUNNER_TEMP/test-reports/elapsed.json" '
    '"intake-server test:unit=pnpm --filter @invimport/intake-server test:unit --shard=$SHARD"'
    + LOGGED
)
TEST_COMMANDS = (
    "uv run pytest",
    *FRONTEND_TESTS,
    INTAKE_UNIT,
    "pnpm --filter @invimport/intake-server test",
    'pnpm --filter @invimport/intake-server run "$TIER_SCRIPT"',
)


class WorkflowRouteTests(unittest.TestCase):
    def test_docs_check_covers_non_markdown_targets_and_checker_changes(self):
        for path in (
            "figure.png",
            "tooling/docs/report.cjs",
            "tooling/docs/policy.json",
            "README.md",
        ):
            with self.subTest(path=path):
                self.assertIn("pnpm docs:check --ci", ci_commands([path]))
                self.assertIn(
                    "node tooling/openspec/backlog.cjs --validate-only",
                    ci_commands([path]),
                )
        self.assertIn("pnpm lint:markdown", ci_commands(["README.md"]))
        self.assertNotIn("pnpm lint:markdown", ci_commands(["figure.png"]))

    def assert_runs(self, commands, expected, absent=()):
        for command in expected:
            with self.subTest(command=command):
                self.assertEqual(commands.count(command), 1, commands)
        for command in absent:
            with self.subTest(absent=command):
                self.assertNotIn(command, commands)

    def test_each_intake_kind_is_its_own_job_with_no_summary_job(self):
        jobs = workflow_jobs("intake-tests.yml")
        selected = {"intake": True, "draft": False, "baseline": False, "deep": False}
        owners = ("unit", "policy")
        for job, command in zip(owners, (INTAKE_UNIT, SOURCE_AUDITS), strict=True):
            self.assertIn(job, jobs)
            self.assertIn(command, commands_run("intake-tests.yml", selected, (job,)))
            self.assertNotIn("needs:", jobs[job])
            # Each unit shard has a runner, and so a speed, of its own.
            shard = "-${{ matrix.shard }}" if job == "unit" else ""
            self.assertIn(
                f"          name: test-speed-intake-{job}{shard}\n", jobs[job]
            )
            self.assertIn("TEST_VITEST_JSON:", jobs[job])
        self.assertEqual(jobs["unit"].count("@invimport/intake-server test:unit"), 1)
        self.assertIn("        shard: [1, 2]\n", jobs["unit"])
        self.assertIn("          SHARD: ${{ matrix.shard }}/2\n", jobs["unit"])
        for inputs in (
            {"intake": False, "draft": False, "baseline": False},
            {"intake": True, "draft": True, "baseline": False},
            {"intake": True, "draft": False, "baseline": True},
        ):
            self.assertEqual(commands_run("intake-tests.yml", inputs, owners), [])
        # ci.yml leaves `baseline` out, so the declared default is what an ordinary run gets.
        self.assertEqual(
            boolean_defaults("intake-tests.yml"),
            {"baseline": False, "deep": False, "new-seeds": False, "draft": False},
        )
        selected = {"intake": True, "deep": False, "new_seeds": False}
        self.assertNotIn("baseline", workflow_inputs("intake-tests", selected))
        # Each kind is required by name, so no job stands in for several.
        suites = workflow_jobs("test.yml")
        self.assertNotIn("intake", suites)
        self.assertNotIn("needs.*.result", "".join(suites.values()))
        self.assertIn("name: Frontend other\n", suites["frontend-other"])
        self.assertIn(
            "name: Frontend component (${{ matrix.shard }}/2)\n",
            suites["frontend-component"],
        )
        self.assertIn("        shard: [1, 2]\n", suites["frontend-component"])
        self.assertIn(
            "          SHARD: ${{ matrix.shard }}/2\n", suites["frontend-component"]
        )
        self.assertIn("name: Frontend\n", suites["frontend"])
        self.assertIn(
            "needs: [frontend-other, frontend-component]\n", suites["frontend"]
        )
        self.assertIn(
            "    if: ${{ always() && inputs.frontend && !inputs.draft }}\n",
            suites["frontend"],
        )
        selected_frontend = {"frontend": True, "draft": False, "deep": False}
        self.assertEqual(
            commands_run("test.yml", selected_frontend, ("frontend-other",)).count(
                FRONTEND_OTHER_TESTS
            ),
            1,
        )
        self.assertEqual(
            commands_run("test.yml", selected_frontend, ("frontend-component",)).count(
                FRONTEND_COMPONENT_TESTS
            ),
            1,
        )
        self.assertEqual(
            commands_run(
                "test.yml",
                {"frontend": True, "draft": True},
                ("frontend-other", "frontend-component", "frontend"),
            ),
            [],
        )
        packages = suites["intake-packages"]
        self.assertIn("name: Packages and tooling tests\n", packages)
        self.assertNotIn("@invimport/intake-server test", packages)
        self.assertEqual(
            commands_run(
                "test.yml", {"intake": True, "draft": True}, ("intake-packages",)
            ),
            [],
        )
        for job, count in (("integration", 5), ("functional", 4)):
            self.assertEqual(jobs[job].count("{ label: '"), count)
        self.assertIn(
            'pnpm --filter @invimport/intake-server run "$TIER_SCRIPT"',
            jobs["integration"],
        )

    def test_a_deep_run_repeats_only_the_seeded_unit_files(self):
        """A flag adds those files at the deep profile, or moves a test out of its usual job."""
        suites = workflow_jobs("test.yml")
        intake = workflow_jobs("intake-tests.yml")
        unit_jobs = {
            "frontend-other": ("test.yml", suites, {"frontend": "vitest"}),
            "frontend-component": ("test.yml", suites, {"frontend": "vitest"}),
            "intake-packages": (
                "test.yml",
                suites,
                {
                    "contracts": "contracts-unit",
                    "media-decoder": "media-decoder-unit",
                    "test-kit": "test-kit-unit",
                },
            ),
            "unit": ("intake-tests.yml", intake, {"intake-server": "intake-unit"}),
        }
        for name, (workflow, jobs, reports) in unit_jobs.items():
            run = "node tooling/test-placement/deep-unit.cjs run" + "".join(
                f' {package} "$RUNNER_TEMP/test-reports/{report}.json"'
                for package, report in reports.items()
            )
            deep_commands = [
                run + ' 2>&1 | tee "$RUNNER_TEMP/deep.log"',
                "node tooling/test-placement/deep-unit.cjs compare"
                ' "$RUNNER_TEMP/tests.log" "$RUNNER_TEMP/deep.log"',
            ]
            # Every file keeps its usual counts, which are what the timings and coverage come from.
            self.assertIn("      TEST_PROFILE: ci\n", jobs[name])
            self.assertEqual(jobs[name].count("TEST_PROFILE:"), 1, name)
            for deep in (False, True):
                inputs = {
                    "frontend": True,
                    "intake": True,
                    "draft": False,
                    "baseline": False,
                    "deep": deep,
                    "deep-contracts": False,
                }
                commands = [
                    command
                    for command in commands_run(workflow, inputs, (name,))
                    if "deep-unit.cjs" in command
                ]
                with self.subTest(job=name, deep=deep):
                    self.assertEqual(commands, deep_commands if deep else [])
        # The shards keep the ci profile, and leave the Deep jobs' files to them.
        self.assertIn("      TEST_PROFILE: ci\n", intake["integration"])
        self.assertIn(
            "INTAKE_TEST_DEEP_ELSEWHERE: ${{ inputs.deep && '1' || '' }}\n",
            intake["integration"],
        )
        listed = json.loads(
            (ROOT / "intake-server/tests/deep-files.json").read_text(encoding="utf-8")
        )
        grouped = []
        for kind in ("integration", "functional"):
            groups = re.findall(
                r"^          - \{ name: '[^']+', files: '([^']+)' \}$",
                intake[kind + "-deep"],
                re.M,
            )
            files = [file for group in groups for file in group.split(" ")]
            self.assertTrue(files)
            # A group holds one kind, since the tiers' rollups each answer for their own.
            for file in files:
                self.assertTrue(file.endswith(f".{kind}.test.ts"), file)
            grouped += files
        self.assertEqual(sorted(grouped), sorted(listed))
        self.assertEqual(len(set(listed)), len(listed))

        comparison = "pnpm --filter @invimport/contracts test:deep"
        for deep_contracts in (False, True):
            inputs = {
                "backend": False,
                "frontend": False,
                "workflow-sync": False,
                "intake": True,
                "e2e": False,
                "draft": False,
                "deep": False,
                "deep-contracts": deep_contracts,
            }
            with self.subTest(deep_contracts=deep_contracts):
                self.assertEqual(commands_run("test.yml", inputs).count(comparison), 1)
                own = commands_run("test.yml", inputs, ("contracts-deep",))
                self.assertEqual(comparison in own, deep_contracts)

    def test_deep_jobs_run_only_when_flagged_and_ready(self):
        for deep, draft, runs in (
            (True, False, True),
            (False, False, False),
            (True, True, False),
        ):
            inputs = {"intake": True, "deep": deep, "draft": draft, "baseline": False}
            with self.subTest(deep=deep, draft=draft):
                for job in ("integration-deep", "functional-deep"):
                    self.assertEqual(
                        job_condition("intake-tests.yml", job, inputs), runs
                    )

    def test_the_unit_check_needs_both_shards(self):
        """The required name belongs to the rollup, which fails for any result but success."""
        rollup = workflow_jobs("intake-tests.yml")["unit-report"]
        self.assertIn("    name: Unit\n    needs: unit\n", rollup)
        first = rollup.split("\n      - ")[1]
        self.assertTrue(first.startswith("name: Require both shards\n"))
        self.assertIn("        if: ${{ always() }}\n", first)
        script = textwrap.dedent(first.split("        run: |\n", 1)[1])
        for result in ("success", "failure", "cancelled", "skipped"):
            with self.subTest(result=result):
                given = script.replace("${{ needs.unit.result }}", result)
                status = subprocess.run(
                    ["bash", "-e", "-c", given], capture_output=True, check=False
                ).returncode
                self.assertEqual(status == 0, result == "success")

    def test_the_required_checks_cover_the_tests_that_moved(self):
        """A required check that left a moved test out would pass while that test fails."""
        intake = workflow_jobs("intake-tests.yml")
        for kind in ("integration", "functional"):
            rollup = intake[kind + "-report"]
            self.assertIn(f"    needs: [{kind}, {kind}-deep]\n", rollup)
            self.assertIn(
                "      - name: Require the deep jobs\n"
                "        if: ${{ always() && inputs.deep }}\n"
                "        run: |\n"
                f"          deep='${{{{ needs.{kind}-deep.result }}}}'\n",
                rollup,
            )
            self.assertIn(
                'if [ "$deep" != success ]; then\n            exit 1\n', rollup
            )
        rollup = workflow_jobs("test.yml")["packages"]
        self.assertIn("    name: Packages and tooling\n", rollup)
        self.assertIn("    needs: [intake-packages, contracts-deep]\n", rollup)
        self.assertIn(
            "    if: ${{ always() && inputs.intake && !inputs.draft }}\n", rollup
        )
        script = textwrap.dedent(rollup.split("        run: |\n", 1)[1])
        for deep_contracts in (False, True):
            for packages in ("success", "failure", "cancelled", "skipped"):
                for comparison in ("success", "failure", "cancelled", "skipped"):
                    values = {
                        "needs.intake-packages.result": packages,
                        "needs.contracts-deep.result": comparison,
                        "inputs.deep-contracts && 'success' || 'skipped'": (
                            "success" if deep_contracts else "skipped"
                        ),
                    }
                    filled = script
                    for name, value in values.items():
                        filled = filled.replace("${{ " + name + " }}", value)
                    self.assertNotIn("${{", filled)
                    run = subprocess.run(
                        ["bash", "-e", "-c", filled], capture_output=True, check=False
                    )
                    wanted = "success" if deep_contracts else "skipped"
                    with self.subTest(packages=packages, comparison=comparison):
                        self.assertEqual(
                            run.returncode == 0,
                            packages == "success" and comparison == wanted,
                        )

    def test_ci_runs_nightly_apart_from_a_push(self):
        ci = (WORKFLOWS / "ci.yml").read_text(encoding="utf-8")
        self.assertIn("  schedule:\n    - cron: ", ci)
        self.assertIn("  workflow_dispatch:\n", ci)
        self.assertIn("  group: ci-${{ github.event_name }}-${{ github.ref }}\n", ci)
        jobs = workflow_jobs("ci.yml")
        # That commit's push already linted it and sent its coverage.
        for name in ("lint", "coverage"):
            self.assertIn(
                "github.event_name == 'pull_request' || github.event_name == 'push'",
                jobs[name],
            )
        # That push was judged too. A pull request's deep run is, by its usual counts.
        self.assertIn("needs.changes.outputs.new-seeds != 'true'", jobs["test-speed"])
        self.assertNotIn("needs.changes.outputs.deep ", jobs["test-speed"])

    def test_comment_only_intake_runs_typecheck_lint_audits_and_formatting(self):
        path = "intake-server/src/agents/child/child.ts"
        self.assert_runs(
            ci_commands([path], [path]),
            [
                *INTAKE_TYPECHECKS,
                SOURCE_AUDITS,
                "pnpm lint:readability",
                "pnpm format:check",
            ],
            [
                *TEST_COMMANDS,
                FRONTEND_TYPECHECK,
                "pnpm --filter @invimport/frontend lint",
            ],
        )

    def test_comment_only_frontend_runs_typecheck_and_lint(self):
        path = "frontend/src/main.ts"
        self.assert_runs(
            ci_commands([path], [path]),
            [
                FRONTEND_TYPECHECK,
                "pnpm --filter @invimport/frontend lint",
                "pnpm format:check",
            ],
            [*TEST_COMMANDS, *INTAKE_TYPECHECKS, SOURCE_AUDITS],
        )

    def test_mixed_and_code_changes_typecheck_once_in_their_test_jobs(self):
        comment = "intake-server/src/agents/child/child.ts"
        code = "intake-server/src/config.ts"
        for paths, comment_only in (([comment, code], [comment]), ([code], [])):
            with self.subTest(paths=paths):
                self.assert_runs(
                    ci_commands(paths, comment_only),
                    [
                        *INTAKE_TYPECHECKS,
                        INTAKE_UNIT,
                        SOURCE_AUDITS,
                    ],
                    ["pnpm --filter @invimport/intake-server test"],
                )
        self.assert_runs(
            ci_commands(["frontend/src/main.ts"]),
            [FRONTEND_TYPECHECK, *FRONTEND_TESTS],
        )

    def test_python_comments_run_the_same_checks_as_code(self):
        lint = "uv run --directory backend ruff check --config pyproject.toml .."
        for path in (
            "backend/src/invimport/cli.py",
            "tooling/deployment/bridge/guest-egress.py",
            "openspec/changes/example/check.py",
            ".claude/skills/company-logos/scripts/scan_logo.py",
        ):
            with self.subTest(path=path):
                self.assertEqual(ci_commands([path], [path]), ci_commands([path]))
        backend = "backend/src/invimport/cli.py"
        self.assert_runs(ci_commands([backend], [backend]), [lint, "uv run pytest"])

    def test_the_evaluator_refuses_forms_it_does_not_know(self):
        self.assertTrue(
            evaluate("inputs.a && !(inputs.b || false)", {"a": True, "b": False})
        )
        self.assertTrue(evaluate("always() && inputs.a", {"a": True}))
        for expression in ("inputs.a == 'true'", "inputs.a &&"):
            with (
                self.subTest(expression=expression),
                self.assertRaises((ValueError, IndexError)),
            ):
                evaluate(expression, {"a": True})

    def test_caller_guards_are_resolved(self):
        for caller in ("test", "lint", "intake-tests"):
            with self.subTest(caller=caller):
                self.assertTrue(caller_runs(caller))

    def test_policy_script_collects_every_source_audit(self):
        scripts = json.loads(
            (ROOT / "intake-server" / "package.json").read_text(encoding="utf-8")
        )
        self.assertEqual(missing_audits(scripts["scripts"]["test:policy"]), [])

    def test_a_policy_script_missing_an_audit_is_caught(self):
        script = "tsx --test 'src/live/*.policy.test.ts' 'src/capture/*.policy.test.ts'"
        self.assertEqual(
            missing_audits(script),
            ["src/agents/session-failures.policy.test.ts"],
        )
        self.assertEqual(
            missing_audits("vitest run --project unit"), sorted(REQUIRED_AUDITS)
        )

    @needs_typescript
    def test_classifier_loads_the_pinned_compiler(self):
        ci = (WORKFLOWS / "ci.yml").read_text(encoding="utf-8")
        pinned = re.findall(r"typescript@(\S+)", ci)
        lock = (ROOT / "pnpm-lock.yaml").read_text(encoding="utf-8")
        server = lock.split("\n  intake-server:\n", 1)[1].split("\n\n", 1)[0]
        locked = re.search(
            r"\n      typescript:\n        specifier: \S+\n        version: (\S+)",
            server,
        )
        loaded = subprocess.run(
            ["node", str(Path(__file__).with_name("strip_comments.cjs")), "--version"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout
        self.assertEqual(pinned, [locked.group(1)])
        self.assertEqual(loaded, locked.group(1))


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
                frozenset({server}),
                {"intake_static", "formatting", "backend", "backend_lint"},
            ),
        )
        self.write(
            server, "import 'node:fs'\n// Added.\nexport const port = 2; // New.\n"
        )
        code = self.commit()
        self.assertEqual(
            self.selection(comments, code),
            (frozenset(), {"intake", "formatting", "e2e"}),
        )
        self.assertEqual(
            self.selection(base, code),
            (
                frozenset(),
                {"intake", "formatting", "backend", "backend_lint", "e2e"},
            ),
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
            self.selection(base, head), (frozenset(), {"intake", "formatting", "e2e"})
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

    def test_api_spec_deletion_and_rename_keep_its_consumers(self):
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
                        {"backend", "intake", "e2e"},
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
            {"frontend", "intake", "formatting", "e2e"},
        )
        self.write("intake-server/migrations/fixture.sql", "SELECT 1;\n")
        base = self.commit()
        (self.root / "intake-server/migrations/fixture.sql").unlink()
        deleted = self.commit()
        paths = changed_paths("push", self.push_event(base, deleted), self.root)
        self.assertEqual(
            {name for name, selected in select_checks(paths).items() if selected},
            {"intake", "e2e"},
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
                        {"frontend", "intake", "formatting", "e2e"},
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
                "e2e=true",
                "deep=false",
                "deep_contracts=false",
                "new_seeds=false",
            ],
        )


if __name__ == "__main__":
    unittest.main()
