# Impact analysis before committing

**Purpose** — Check how staged changes affect readers before committing.

**Include** — How to run and interpret the report, test assumptions about dependencies, record the adversarial pass and resolve hook failures.

**Exclude** — Use the [testing guide](../TESTING.md) to select suites and place regressions.

Before a commit, check what the staged change can break: every reader of the code it changes, every sibling that should follow the same rule, and every doc that describes it.
The `impact-analysis` commit hook enforces the check. It refuses a commit until an acknowledgement records that the pass was made on exactly the staged content.
The `pnpm impact` tools list where to look, so the pass is mostly reading rather than searching.

Status: in place. The hook runs wherever the commit hooks are installed (`pnpm hooks:install`, see the [README](../README.md#commit-hooks-and-ci)). The steps apply to every commit, with or without the hook.

## Steps

1. **Stage the final content.** Stage everything the commit should contain, already formatted. A formatting hook that rewrites a file after you acknowledge it voids that file's acknowledgement, and you repeat steps 2 to 4 for it.
2. **Run `pnpm impact report`.** Check staged guide sizes and required reading against HEAD. Use [the documentation checker](../DOCUMENTATION.md#run-the-checks) for individual paths. For each staged file that needs analysis it lists:
   - the files that import it, directly and up to two steps away;
   - uses elsewhere of the names the change touches, and the exports and `export *` re-exports it removes. An export that becomes type-only counts as removed, because the JavaScript no longer has it.
     These are candidates found by whole-word search, not a complete list: names shorter than three characters and a few very common names are skipped, and the default view shows the first few sites of each (`--full` shows all);
   - code, scripts, configuration and docs that name the file's path;
   - the tests that reach it;
   - the owning guidelines and checks, and path rules such as mirrored skills or immutable migrations.
3. **Work through the checklist** at the end of the report for every file:

   - **Readers:** open each importer, reference and naming site. Check it still gets what it expects: names, arguments, return shapes, errors and timing. Include retry, replay and recovery paths.
   - **Siblings:** search for code that should follow the same rule as the changed code, and decide whether it now does. Search rather than relying on memory.
   - **Order:** for moved or reordered code, check what now runs before or after it.
   - **State:** for any state the change touches, find where it is set and cleared. Check whether either can now happen in a different turn, request or retry.
   - **Tests and docs:** check that the tests listed cover the new behaviour and that the docs listed still describe the code.
   - **Adversarial pass:** try to break the change with the inputs, layouts, syntax and event orders it claims to handle. For code that makes several calls, also try events between those calls.

   Fix what you find, stage the fix and run the report again. A file with no surfaces still gets this judgment; the report says so and lists nothing to open.
4. **Record the pass:** `pnpm impact ack --summary "<what you checked, what you found and what you fixed>" --adversarial "<what you tried to break, and what you found>"`.
   Each needs at least 40 characters. The summary says what was checked. The adversarial text says what was tried in order to break the change, and what that found.
   Do that pass yourself. A subagent may do it only when you have been given permission for that pass.
5. **Commit.** Editing an acknowledged file afterwards voids its acknowledgement.

The acknowledgement is local and is never committed. For an OpenSpec change, the impact check before each review round also goes in the change's `notes.md`, as the [project map](../AGENTS.md#project-map) requires.
[AGENTS.md](../AGENTS.md#impact-analysis-before-committing) states the rule for agents.

## What the check covers

The check has two parts. The surface search lists importers, name uses, path mentions and tests. The judgment is the checklist, including the adversarial pass. `pnpm impact status` shows how each staged file is classed.

A formatting-only edit, and a merge result taken unchanged from the merged branch, skip the whole check.

A doc, an OpenSpec plan or a test that nothing else names skips only the surface search. The judgment still applies, and it is acknowledged without a report.
Below, *names it* means another tracked file contains the file's path, its path relative to that file, a path built from quoted pieces (`ROOT / "backend" / "README.md"`) or a distinctive file name.
A shared name such as `README.md` counts bare only from a file in the same directory or below it. A test is also named by its module name, its file name without the extension, as imports spell it (`tests.execution.test_stock_workflow`, `./cart.test`).
Markdown files and OpenSpec plans never count.

| Change                                                                                                                                                                                                                                                   | Surface search | Judgment |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | -------- |
| Documentation: Markdown or text files, and images under `docs/`, that nothing else names                                                                                                                                                                 | Skipped        | Required |
| The same file when another file names it, such as a test that reads it. Agent instructions and behaviour specs always get the search: `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.agents/`, `.codex/`, `.github/`, `openspec/specs/` and `openspec/schemas/` | Required       | Required |
| OpenSpec plans and notes under `openspec/changes/` that nothing else names                                                                                                                                                                               | Skipped        | Required |
| A spec delta under `openspec/changes/<change>/specs/` of an active change, which `pnpm openspec:overlap` reads, or any plan another file names                                                                                                           | Required       | Required |
| Test files: `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, that nothing else names                                                                                                                                                                    | Skipped        | Required |
| A test another file names, such as a `package.json` script that lists it. Test support files and `conftest.py` are not leaves                                                                                                                            | Required       | Required |
| Formatting-only edits to TypeScript, JavaScript, JSON or CSS: Prettier formats the old and new versions identically                                                                                                                                      | Skipped        | Skipped  |
| In a merge commit, a file whose result is the merged branch's version unchanged                                                                                                                                                                          | Skipped        | Skipped  |
| Any other code, script or configuration                                                                                                                                                                                                                  | Required       | Required |

Formatting-only does not apply when Prettier ignores the file (generated output, fixtures, migrations), either version does not parse, or the file is in a language Prettier does not format here, such as Python, YAML, Markdown or HTML.
A merge result that differs from both sides, as a resolved conflict does, gets the full check.

A commit of only formatting-only edits and unchanged merge results passes the hook without an acknowledgement. Anything else needs one.

A tool can also read files by location instead of by name. Such a location gets the surface search when the tool reads its files as data about other files, as the overlap check reads every active change's spec deltas.
A tool that only checks a file's own content, such as a linter, a formatter or the test placement check, does not: it runs in the hooks or CI either way.
`LOCATION_READERS` in `tooling/impact-analysis/classify.cjs` lists these locations. A search on 2026-12-11 of the tracked code, scripts and configuration found only the overlap check; add a row when a tool starts reading docs, plans or tests this way.

## Commands

Run them from the repository root, or with `pnpm -w impact ...` from inside a package directory such as `frontend/`; plain `pnpm impact` there looks for a package script and fails. Each reads the staged content (the index), not the working tree.

| Command                                               | What it does                                                                                                                                                      |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm impact status`                                  | How each staged file is classed, and whether the acknowledgement covers it                                                                                        |
| `pnpm impact report`                                  | The report above. `--full` lifts the display caps and walks importers four steps; `--depth N` sets the walk; `--json` prints the data                             |
| `pnpm impact report --base origin/main`               | The same report for the branch's commits since it left `origin/main`, for reviewing a branch. It is not recorded and does not count for `ack`                     |
| `pnpm impact ack --summary "..." --adversarial "..."` | Record the judgment for the staged content. `--summary-file PATH` reads the summary from a file. `--adversarial` is required whenever anything needs the judgment |
| `pnpm impact importers PATH`                          | Every file that imports `PATH`, by distance                                                                                                                       |
| `pnpm impact refs NAME`                               | Every whole-word use of `NAME` in tracked files                                                                                                                   |
| `pnpm impact help`                                    | The commands and steps                                                                                                                                            |

## How the acknowledgement works

`pnpm impact report` records which staged files had surfaces, and every staged report replaces the last, even one with nothing to analyse.
`pnpm impact ack` refuses unless that report covers every staged file that has surfaces. A commit whose files all skip the search needs no report.
The acknowledgement then lists every file that needs the judgment, surfaces or not, with its exact staged content, plus the summary and the adversarial account.
The hook passes when every such file staged for the commit is in the acknowledgement with the same content. An acknowledgement may cover more files than one commit stages, so splitting acknowledged work into several commits needs no new pass.

Both records are JSON files in the worktree's own Git directory (`git rev-parse --git-path impact-analysis`). They are never committed, and each worktree has its own.

| Record        | What it holds                                                                                         | Set by                                 | Replaced or voided by                                                                             | Read by                           |
| ------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------- |
| `report.json` | Each analysed path with its status and staged blob                                                    | `pnpm impact report` on staged changes | The next report                                                                                   | `pnpm impact ack`                 |
| `ack.json`    | The same entries for every file that needs the judgment, plus the summary and the adversarial account | `pnpm impact ack`                      | The next acknowledgement; a file's entry stops covering it once the file's staged content changes | The hook and `pnpm impact status` |

## Bypassing the hook

`SKIP=impact-analysis git commit ...` skips the hook for one commit, and `git commit --no-verify` skips every hook. These are for people. An agent may skip the hook only with explicit permission for that commit, as with any other hook.

## Limits

The tools find candidates; they do not decide what breaks.

- TypeScript and JavaScript imports are read and resolved by the TypeScript compiler against the staged files, with bundler resolution and the `paths` of each folder's nearest `tsconfig.json`.
  Workspace packages by name resolve through their `package.json`, because the compiler would find them only in untracked `node_modules`.
  A changed script's exports, `default` and `export *` re-exports included, are read from the compiler's syntax tree. Python imports, parenthesised lists included, and Python exports are read with patterns and resolved under their package roots.
  Computed specifiers, globs and runtime registration are missed, so `refs` and the path mentions are there to cover them.
- Names are matched as whole words. A common name such as `HELP` also matches unrelated code. Unexported top-level names and function locals are not searched, because no other file can use them.
- The report's searches skip generated files (`**/generated/**`) and OpenSpec plans; `pnpm impact refs` skips only generated files. Regenerate generated output from its source instead.
- The formatting rule trusts Prettier, which formats without changing meaning, with embedded-language formatting off so template literals compare exactly. Prettier does treat extra spaces in JSX text as formatting, although the DOM text differs.
- A merge that Git commits by itself, with no conflict, does not run the commit hook, even where both branches changed the same file. To check such a merge, run `git merge --no-commit`, then report, acknowledge and commit; only files whose result matches neither branch need the pass.
- `git commit --amend` checks only what the amend adds to the current `HEAD`, not the commit being amended. Rebases, cherry-picks and reverts do not run the commit hook, so the commits they made were never checked: before amending or pushing them, make the pass yourself with `pnpm impact report --base <commit>`, where `<commit>` is the last commit before the first rewritten one (`HEAD~1` for one commit, `HEAD~3` for three).
  The report shows the net change of every commit after it; a change one commit makes and a later one undoes does not appear, so to check a commit on its own, check it out and run `pnpm impact report --base HEAD~1`.
- `pnpm hooks:check` runs every hook, this one included, so it also reports staged changes that are not acknowledged.
- `git commit -a` and `git commit PATH` commit a temporary index that the hook reads, but `pnpm impact report` reads the real one. Stage with `git add` first, then report, acknowledge and commit.
