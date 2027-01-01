# Workspace checks

**Purpose** — Configure the editor and interpret repository checks before merging.

**Include** — Shared formatting settings, selection of jobs and how to interpret skipped checks.

**Exclude** — Start with [hook installation](../README.md#commit-hooks-and-ci). Use [testing](../TESTING.md) to choose cases and [impact analysis](impact-analysis.md) before committing.

### Formatting in CLI and VS Code

Open the **repository root** in VS Code, install the recommended **Prettier – Code formatter** (`esbenp.prettier-vscode`), **ESLint** (`dbaeumer.vscode-eslint`) and **Ruff** (`charliermarsh.ruff`) extensions (Cursor uses the same ones), trust the workspace, and install dependencies with the commands above.
Workspace settings select the locally pinned tools and enable format-on-save for JavaScript/JSX (including CJS/MJS), TypeScript/TSX (including CTS/MTS), JSON/JSONC, CSS and Python.
Recommendations do not auto-install extensions; missing extensions/dependencies, an untrusted workspace or overriding editor settings can prevent formatting.
Ruff paths cover the normal uv environment on Unix and Windows; custom `UV_PROJECT_ENVIRONMENT` users must point their editor's Ruff path at that environment.
No global user settings are changed.

The ESLint extension uses the repository's own ESLint and the `eslint.config.*` nearest each file, so it shows the ESLint problems that `pnpm lint:frontend` and `pnpm lint:readability` report.
It does not run the frontend's token, contrast and literal-colour checks, which `pnpm lint:frontend` also runs.

```sh
pnpm format                          # write eligible web/code files, not Python/Markdown
pnpm format:check                    # same web/code scope, report only; nonzero on drift
pnpm exec prettier --write frontend/src/App.tsx # individual web/code paths
pnpm format:python backend/src/invimport/example.py       # use actual changed paths
pnpm format:python:check backend/src/invimport/example.py # report only
pnpm format:markdown                 # existing remark workflow, repository-wide
pnpm test:formatting                 # real CLI/hooks in disposable Git fixtures
```

Prettier's root config is shared by CLI, editor and hook: single quotes, no semicolons, 100-column preferred code width, and embedded-template formatting off except for `.ts` and `.tsx` files under `frontend/src`, where it is set to `auto`.
`.prettierignore` allows only the listed web/code extensions and excludes backend/spikes/docs, mirrored workflow assets, generated output, vectors, fixtures, migrations, the vendored guest browser seccomp profile and local/cache/build/worktree artifacts.
This preserves immutable SQL migrations, generated contracts and byte-sensitive evidence.
It deliberately leaves fixture helper code outside Prettier too. Binary/media files are not formatter inputs. Do not use the editor's **Format Document (Forced)** to bypass ignores on preserved artifacts.

Ruff uses `backend/pyproject.toml` in CLI/editor/hook; the Python commands accept paths (without paths they scan the current directory).
Formatter-specific excludes and the hook's `--force-exclude` protect evidence/generated/local-data paths without weakening lint.
Existing Python is not mass-reformatted: format the files you change and inspect their mechanical diffs. This PR baselines eligible web/code sources, not every language in the repository.
New preserved/generated locations must be added to the owning ignore policy before formatting them.

Remark handles Markdown, including GitHub tables and task lists. VS Code soft-wraps without formatting on save. Authors choose [natural line breaks](../DOCUMENTATION.md#write-for-the-next-decision).
Use `pnpm lint:markdown` to check and `pnpm format:markdown` to rewrite. Both honour Git ignores and exclude local worktrees and review artifacts.

HTML, YAML and SQL stay outside code formatting. Syntax hooks check JSON, TOML and YAML. Generated drift checks preserve exact bytes.

GitHub Actions runs path-aware checks on every PR and pushes to `main` / `interactive-app`. **Changed paths** always tests the selector; **Closing references** (`closing-references.yml`) is the only check that reads the PR title and body, so editing them reruns only it (retargeting a PR's base is also an edit, and a rerun reuses the old merge commit, so push a new commit after retargeting); reusable **Test**, **Intake Tests** and **Lint** jobs run only relevant application/tooling checks.
Backend, frontend, packages and each kind of intake test remain separately visible; frontend retains its typecheck/build.
**Formatting** runs `pnpm format:check` whenever a Prettier-covered file, Prettier's configuration (including the editor, ignore and Git line-ending settings it is affected by) or a workspace dependency file changes.
Intake-only code does not select the Python importer or the currently disconnected frontend; docs-only changes select Markdown, not server/backend tests.
Workspace dependencies and CI changes conservatively select their consumers.

A modified `.py`, `.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts` file whose change touches only comments skips its Test and Intake Tests jobs but keeps the static checks its path selects: TypeScript typecheck (**Lint / Typecheck**), lint (**Lint / TypeScript**), Prettier (**Lint / Formatting**) and shared workflow sync.
A comment-only Python file anywhere in the repository also selects `ruff check` (**Lint / Backend**), which lints every Python file.
CI runs no Python formatter or Python typecheck for any change. `.github/scripts/comment_changes.py` decides: scripts must parse cleanly with the TypeScript compiler pinned in `ci.yml` and keep every non-comment token spelled exactly, with the same line breaks before it, and Python must keep the same tokens and AST.

A change to the first line, a tool pragma anywhere in the file in any letter case (such as `@__PURE__`, `eslint-disable`, `@ts-` or `noqa`), any directive the TypeScript compiler parses (pragmas, triple-slash references and `@ts-ignore`/`@ts-expect-error`), `.tsx` and `.jsx` files, CI files, migrations, contract inputs and anything the classifier cannot read with certainty all count as code.
Most tests that read a source file as text are not re-run for a comment-only change; the intake-server audits that scan server source (`event-kinds`, `session-failures` and `capture-boundaries`) run in **Lint / Typecheck** instead.

The intake server's tests are one group, **Intake Tests** (`intake-tests.yml`), with a check for each kind: **Intake Tests / Unit**, **Policy**, **Integration** and **Functional**.
Policy is one job. Unit runs as two shards, **Unit (1/2)** and **(2/2)**, Integration as five shards named **Integration (1/5)** to **(5/5)**, and Functional as three parallel shards plus **Functional (serial)**.
The check named for the kind alone is the rollup: it fails unless every shard passed. Integration's and Functional's also publish the shards' combined report.
Some pull requests also select [deep runs](test-runners.md#deep-runs-in-ci), which add **Integration deep**, **Functional deep** and **Contracts deep** jobs. The required checks fail if one of them does.
**Test / Packages and tooling** is the rollup of **Packages and tooling tests**, which runs the contracts, tooling, test kit and media decoder checks, and of **Contracts deep** when that runs.
**Test speed** compares the timings of all these jobs with the [budgets](test-runners.md#speed-budgets) once they have finished.

Each integration and functional shard starts a fresh disposable PostgreSQL container (`tooling/intake-test-pg/start-ci.sh`) and uses explicit fake/sandbox settings, never Docker development credentials or root `.env`. See [testing tiers](../intake-server/TESTING.md).

## Before merging

Obtain independent review of the exact head and wait for every selected check to pass. This project rule also covers jobs outside GitHub’s required list, except **Test speed** and coverage. A skipped job provides no test evidence.

A failed **Test speed** does not block a merge, but read its report first. If the change made the tests slow, fix them. Otherwise link the [known issue](KNOWN_ISSUES.md) that tracks the slow test on the PR, or file one. Do not rerun the test jobs just to turn it green.

A failed coverage check is advisory. That means the **Coverage** job and the statuses Coveralls posts (`coverage/coveralls` and `Coveralls - <flag>`). It does not block a merge by itself, but read its report and judge the case. If it failed because it could not measure, say so instead of treating it as a pass.

- **Address it** when it shows a real gap, such as new behaviour that no test runs, or a test that was deleted or weakened.
- **Let the merge proceed** when it raises no significant concern, such as a small percentage drop at one level because the new lines are tested at another.

Say on the PR, in a line, which it was and why. New logic still [ships with unit tests](../TESTING.md#what-a-change-ships), and the required checks, the review and who may merge stay the same.

A draft skips heavier jobs. Marking it ready after clean review triggers the full selection. Wait for that run.
A run skips them only when its event says draft and the pull request still is one when the run reads it; a failed read runs them. **Draft check** ends a run that skipped, and fails when the pull request is not known to be a draft.
If it fails, use the newer run or re-run all jobs, because re-running only the failed jobs keeps the skip.
Local pre-commit runs no application tests.

Check [workflow selection](../.github/workflows/ci.yml) and the live branch rules before changing any job name. From a checkout with GitHub CLI access run

```sh
gh api 'repos/{owner}/{repo}/rules/branches/main' --jq '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context'
```

Coordinate required check renames with the ruleset update in the same merge. Refresh open PRs against main so their checks match. Keep failures visible and avoid an aggregate that masks individual results.
See [test obligations](../TESTING.md#what-a-change-ships), [coverage](../TESTING.md#coverage) and [browser journeys](../e2e/README.md) to interpret the reports.
