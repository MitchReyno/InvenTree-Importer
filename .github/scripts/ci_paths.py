"""Select optional CI jobs using native Git; no API token or path-count limit."""

from dataclasses import dataclass
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess

from comment_changes import (
    FileVersions,
    comment_only_files,
    may_be_comment_only,
    package_is_module,
)


CHECKS = (
    "backend",
    "backend_lint",
    "frontend",
    "markdown",
    "workflow_sync",
    "intake",
    "formatting",
    "frontend_static",
    "intake_static",
    "e2e",
)
# Which tests run at the `deep` profile. Kept apart from CHECKS, since "run every check" does not
# mean "run it ten times over".
DEEP_CHECKS = ("deep", "deep_contracts")
DEEP_INPUTS = {
    # These hold the deep jobs and say when they run.
    ".github/workflows/ci.yml",
    ".github/workflows/intake-tests.yml",
    ".github/workflows/test.yml",
    "intake-server/tests/deep-files.json",
    # This one picks the unit and component files a deep run repeats.
    "tooling/test-placement/deep-unit.cjs",
}
# What the contracts' whole validation comparison can break on. `src/index.ts` is left out: most of
# its changes register a schema, which the sampled comparison covers.
DEEP_CONTRACT_INPUTS = {
    ".github/workflows/ci.yml",
    ".github/workflows/test.yml",
    "contracts/package.json",
    "contracts/src/validation-schemas.ts",
    "contracts/src/validation-equivalence.deep.test.ts",
    "contracts/tests/support/schema-corpus.ts",
}
# Events that test again a commit a push already tested, for its deep runs. Only these search new
# random cases, so a pull request or push gets the same result each time it runs.
RECHECK_EVENTS = ("schedule", "workflow_dispatch")
# A comment-only .ts, .tsx, .js, .mjs or .cjs change keeps lint, typecheck and formatting, and skips tests.
STATIC_INSTEAD_OF_TESTS = {
    "frontend": "frontend_static",
    "intake": "intake_static",
    "backend": None,
    "e2e": None,
}
MARKDOWN_SUFFIXES = {".md", ".markdown", ".mdown", ".mkdn", ".mkd", ".mkdown"}
WORKSPACE_INPUTS = {
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".node-version",
}
CONTRACT_INPUT_ROOTS = ("contracts/", "tooling/openapi-generator/")
# The extensions .prettierignore opts into Prettier.
PRETTIER_SUFFIXES = {
    ".js",
    ".jsx",
    ".cjs",
    ".mjs",
    ".ts",
    ".tsx",
    ".cts",
    ".mts",
    ".json",
    ".jsonc",
    ".css",
}


def prettier_formats(path: str) -> bool:
    """A file Prettier formats by its ending, including dotfiles named only for it, such as `.json`.

    `.prettierignore` is not applied, so an ignored file still selects the check; that only costs a run.
    """
    name = PurePosixPath(path).name.lower()
    suffix = PurePosixPath(name).suffix or name
    return suffix in PRETTIER_SUFFIXES


def configures_prettier(path: str) -> bool:
    """Prettier config at any depth, including package and editor settings it reads and Git's line-ending rules."""
    name = PurePosixPath(path).name
    return name.startswith((".prettierrc", "prettier.config.")) or name in (
        ".prettierignore",
        ".gitignore",
        ".gitattributes",
        ".editorconfig",
        "package.json",
        "package.yaml",
    )


SHARED_WORKFLOWS = (
    ".agents/skills/",
    ".claude/skills/",
    ".claude/agents/",
    ".codex/agents/",
)


def select_checks(
    paths: list[str] | None, comment_only: frozenset[str] = frozenset()
) -> dict[str, bool]:
    """None means an unavailable base: conservatively run every existing check."""
    selected = dict.fromkeys(CHECKS, paths is None)
    for path in paths or []:
        checks = path_checks(path)
        if path in comment_only and may_be_comment_only(path):
            checks = static_checks(checks)
        for name in checks:
            selected[name] = True
    return selected


def select_deep(
    event_name: str, paths: list[str] | None, comment_only: frozenset[str] = frozenset()
) -> dict[str, bool]:
    """A pull request runs deep what its paths can break; a push to main leaves it to the nightly run."""
    if event_name in RECHECK_EVENTS:
        return dict.fromkeys(DEEP_CHECKS, True)
    if event_name != "pull_request":
        return dict.fromkeys(DEEP_CHECKS, False)
    if paths is None:
        return dict.fromkeys(DEEP_CHECKS, True)
    code = [
        path
        for path in paths
        if not (path in comment_only and may_be_comment_only(path))
        and PurePosixPath(path).suffix.lower() not in MARKDOWN_SUFFIXES
    ]
    return {
        "deep": any(
            path in DEEP_INPUTS or path.startswith("test-kit/") for path in code
        ),
        "deep_contracts": any(path in DEEP_CONTRACT_INPUTS for path in code),
    }


def select_new_seeds(event_name: str) -> dict[str, bool]:
    return {"new_seeds": event_name in RECHECK_EVENTS}


def static_checks(checks: set[str]) -> set[str]:
    static = checks.difference(STATIC_INSTEAD_OF_TESTS)
    for tests, replacement in STATIC_INSTEAD_OF_TESTS.items():
        if tests in checks and replacement:
            static.add(replacement)
    return static


def path_checks(path: str) -> set[str]:
    """The checks one changed path needs when its code changed."""
    selected = dict.fromkeys(CHECKS, False)
    suffix = PurePosixPath(path).suffix.lower()
    markdown = suffix in MARKDOWN_SUFFIXES
    contract_input = not markdown and path.startswith(CONTRACT_INPUT_ROOTS)
    if not markdown and path.startswith((".github/workflows/", ".github/scripts/")):
        return set(CHECKS)
    if (
        markdown
        or path in WORKSPACE_INPUTS
        or path.startswith(".remark")
        or path == ".gitignore"
    ):
        selected["markdown"] = True
    if not markdown and path.startswith(("backend/", "spikes/")):
        selected["backend"] = True
        selected["backend_lint"] = True
    # The backend stub and the intake inventory fake read this route contract; it is not prose.
    if path == "docs/InvenTree API.yaml":
        selected["backend"] = True
        selected["intake"] = True
    if (
        contract_input
        or (not markdown and path.startswith("frontend/"))
        or path in WORKSPACE_INPUTS
    ):
        selected["frontend"] = True
    # Shared readability, unused-code and test placement tooling, and the test kit both apps'
    # tests import, serve both apps' jobs.
    if not markdown and (
        path in ("eslint.config.mjs", "knip.json")
        or path.startswith("test-kit/")
        # The placement probes in `test:tooling` run Vitest through this config.
        # It also loads the frontend ESLint config and the DOM setup.
        or path
        in (
            "frontend/vite.config.ts",
            "frontend/eslint.config.js",
            "frontend/src/test-setup.ts",
            # The typed ESLint probes lint a file this config must include.
            "frontend/tsconfig.json",
        )
        or path.startswith(
            (
                "tooling/eslint/",
                "tooling/tests/readability",
                "tooling/unused-code/",
                "tooling/tests/unused-code",
                # Both test runners load the placement guard and feed the budget report.
                "tooling/test-placement/",
                "tooling/test-budgets/",
                "tooling/tests/test-placement",
                "tooling/tests/test-budgets",
                # The coverage settings and runs that both apps' test jobs measure with.
                "tooling/test-coverage/",
                # The source inventory and the test levels, which every coverage config and
                # the coverage runner read.
                "tooling/test-obligations/",
                "tooling/tests/test-obligations",
            )
        )
    ):
        selected["frontend"] = True
        selected["intake"] = True
    # Both browser and server consume contracts; intake-server stays independent of Python.
    if (
        contract_input
        or (not markdown and path.startswith(("intake-server/", "media-decoder/")))
        # A fast test refuses any migrations entry the runner would not apply.
        or path.startswith("intake-server/migrations/")
        or path in WORKSPACE_INPUTS
        or path in ("tooling/dev.cjs", "tooling/codex-login.cjs")
        or path.startswith(
            (
                "tooling/dev/",
                "tooling/tests/dev.",
                "tooling/tests/dev-",
                "tooling/tests/codex-login",
                "tooling/tests/inventree-dev",
            )
        )
        # The intake policy test imports the table-ownership analyser and its types.
        or (not markdown and path.startswith("tooling/data-layer/"))
        # The OpenSpec sync overlap check runs with the other Node tooling tests.
        or path.startswith(("tooling/openspec/", "tooling/tests/openspec-"))
        # Any file under tooling/tests, whatever its name, meets the suite's inventory test.
        or (not markdown and path.startswith("tooling/tests/"))
        # The tooling tests read these for the placement and time-limit rules.
        or path
        in ("e2e/package.json", "e2e/playwright.config.ts", "e2e/scripts/ci.cjs")
        # Guest egress and turn keeper tests run in the intake job.
        or (not markdown and path.startswith("tooling/deployment/"))
        or (not markdown and path.startswith("tooling/inventree-dev/"))
        # The local InvenTree seed fixture is checked against the importer config.
        or (not markdown and path.startswith("backend/config/"))
    ):
        selected["intake"] = True
    # The journeys run the built UI against the intake server, so either app can break them.
    if not markdown and path.startswith("e2e/"):
        selected["e2e"] = True
        # The TypeScript lint job's unused-code check covers this workspace.
        selected["intake_static"] = True
    # The TypeScript lint job also checks tooling scripts for undefined names.
    if not markdown and path.startswith("tooling/") and suffix in (".cjs", ".mjs"):
        selected["intake"] = True
    if suffix == ".py" and path.startswith("tooling/inventree-dev/scripts/"):
        selected["backend_lint"] = True
    if path.startswith(SHARED_WORKFLOWS):
        selected["workflow_sync"] = True
        if suffix == ".py":
            selected["backend_lint"] = True
            # Backend crop/logo tests execute skill scripts; mirror equality alone is insufficient.
            if path.startswith((".agents/skills/", ".claude/skills/")):
                selected["backend"] = True
    # `pnpm test:formatting` copies this file and runs the real hooks.
    if (
        prettier_formats(path)
        or configures_prettier(path)
        or path in WORKSPACE_INPUTS
        or path == ".pre-commit-config.yaml"
        # The hook tests run Ruff from the backend project.
        or path
        in ("backend/pyproject.toml", "backend/uv.lock", "backend/.python-version")
    ):
        selected["formatting"] = True
    # This targeted backend test also validates the root/frontend command surface.
    if path in WORKSPACE_INPUTS or path == "frontend/package.json":
        selected["workflow_sync"] = True
    if selected["frontend"] or selected["intake"]:
        selected["e2e"] = True
    return {name for name, wanted in selected.items() if wanted}


@dataclass(frozen=True)
class Change:
    path: str
    status: str
    old_mode: str
    new_mode: str
    old_blob: str
    new_blob: str


def changed_paths(event_name: str, event: dict, cwd: Path) -> list[str] | None:
    changes = changed_files(event_name, event, cwd)
    return None if changes is None else [change.path for change in changes]


def changed_files(event_name: str, event: dict, cwd: Path) -> list[Change] | None:
    """PRs use merge-base..head; pushes use before..after, including force-pushes.

    Checkout fetches full history, including the PR merge parents (also for forks).
    Missing history/merge-base falls back to all checks, never to an empty diff.
    Disabling rename detection includes both old and new paths as delete/add.
    """
    if event_name == "pull_request":
        base = event["pull_request"]["base"]["sha"]
        head = event["pull_request"]["head"]["sha"]
        merge_base = True
    elif event_name == "push":
        # TODO(#1299): misses the suites of an earlier push whose run this one cancelled.
        base, head = event["before"], event["after"]
        merge_base = False
    else:
        raise ValueError(f"Unsupported CI event: {event_name}")
    if not all(
        isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{40}", sha)
        for sha in (base, head)
    ):
        raise ValueError("CI event must contain full commit SHAs")
    if "0" * 40 in (base, head):
        print("::warning::No previous commit for this event; selecting all checks")
        return None
    revisions = [f"{base}...{head}"] if merge_base else [base, head]
    try:
        result = subprocess.run(
            [
                "git",
                "diff",
                "--raw",
                "--no-abbrev",
                "--no-renames",
                "-z",
                *revisions,
                "--",
            ],
            cwd=cwd,
            check=True,
            capture_output=True,
        )
    except subprocess.CalledProcessError:
        print("::warning::Git comparison unavailable; selecting all checks")
        return None
    return parse_raw_diff(result.stdout)


def parse_raw_diff(output: bytes) -> list[Change]:
    """`git diff --raw -z`: `:old-mode new-mode old-blob new-blob status` NUL path NUL."""
    fields = output.removesuffix(b"\0").split(b"\0") if output else []
    changes = []
    for header, path in zip(fields[0::2], fields[1::2], strict=True):
        old_mode, new_mode, old_blob, new_blob, status = (
            header.decode("ascii").removeprefix(":").split(" ")
        )
        changes.append(
            Change(os.fsdecode(path), status, old_mode, new_mode, old_blob, new_blob)
        )
    return changes


def comment_only_paths(changes: list[Change], cwd: Path) -> frozenset[str]:
    """Modified files whose code is unchanged; an unreadable blob counts as code."""
    candidates = [
        change
        for change in changes
        if change.status == "M"
        and change.old_mode == change.new_mode
        and change.new_mode in ("100644", "100755")
        and may_be_comment_only(change.path)
    ]
    if not candidates:
        return frozenset()
    blobs = read_blobs(
        [blob for change in candidates for blob in (change.old_blob, change.new_blob)],
        cwd,
    )
    if blobs is None:
        print("::warning::Git blobs unavailable; treating every change as code")
        return frozenset()
    return comment_only_files(
        [
            FileVersions(
                change.path,
                blobs[change.old_blob],
                blobs[change.new_blob],
                package_is_module(change.path, cwd),
            )
            for change in candidates
        ]
    )


def read_blobs(names: list[str], cwd: Path) -> dict[str, bytes] | None:
    try:
        result = subprocess.run(
            ["git", "cat-file", "--batch"],
            cwd=cwd,
            input="".join(f"{name}\n" for name in names).encode("ascii"),
            check=True,
            capture_output=True,
        )
    except subprocess.CalledProcessError:
        return None
    blobs = {}
    output = result.stdout
    offset = 0
    for name in names:
        header_end = output.index(b"\n", offset)
        header = output[offset:header_end].split(b" ")
        if len(header) != 3 or header[1] != b"blob":
            return None
        size = int(header[2])
        start = header_end + 1
        blobs[name] = output[start : start + size]
        offset = start + size + 1
    return blobs


def main() -> None:
    event_name = os.environ["GITHUB_EVENT_NAME"]
    recheck = event_name in RECHECK_EVENTS
    event = json.loads(
        Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8")
    )
    changes = None if recheck else changed_files(event_name, event, Path.cwd())
    # A nightly or manual run has no change to read. It runs every suite: a skipped check counts as
    # passed, so on a pull request's commit it would hide that check's failure.
    if changes is None:
        selected = select_checks(None) | select_deep(event_name, None)
    else:
        comment_only = comment_only_paths(changes, Path.cwd())
        for path in sorted(comment_only):
            print(f"Comment-only change, static checks only: {path}")
        paths = [change.path for change in changes]
        selected = select_checks(paths, comment_only) | select_deep(
            event_name, paths, comment_only
        )
    selected |= select_new_seeds(event_name)
    output = "".join(
        f"{name}={str(value).lower()}\n" for name, value in selected.items()
    )
    print(output, end="")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as target:
        target.write(output)


if __name__ == "__main__":
    main()
