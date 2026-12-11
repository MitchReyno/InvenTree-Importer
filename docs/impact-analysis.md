# Impact analysis before committing

Before a commit, check what the staged change can break: every reader of the code it changes, every sibling that should follow the same rule, and every doc that describes it. The `impact-analysis` commit hook enforces the check. It refuses a commit until an acknowledgement records that the pass was made on exactly the staged content. The `pnpm impact` tools list where to look, so the pass is mostly reading rather than searching.

Status: in place. The hook runs wherever the commit hooks are installed (`pnpm hooks:install`, see the [README](../README.md#commit-hooks-and-ci)). The steps apply to every commit, with or without the hook.

## Steps

1. **Stage the final content.** Stage everything the commit should contain, already formatted. A formatting hook that rewrites a file after you acknowledge it voids that file's acknowledgement, and you repeat steps 2 to 4 for it.
2. **Run `pnpm impact report`.** For each staged file that needs analysis it lists:
   - the files that import it, directly and up to two steps away;
   - uses elsewhere of the names the change touches, and the exports and `export *` re-exports it removes. An export that becomes type-only counts as removed, because the JavaScript no longer has it. These are candidates found by whole-word search, not a complete list: names shorter than three characters and a few very common names are skipped, and the default view shows the first few sites of each (`--full` shows all);
   - code, scripts, configuration and docs that name the file's path;
   - the tests that reach it;
   - the owning guidelines and checks, and path rules such as mirrored skills or immutable migrations.
3. **Work through the checklist** at the end of the report for every file:

   - **Readers:** open each importer, reference and naming site. Check it still gets what it expects: names, arguments, return shapes, errors and timing. Include retry, replay and recovery paths.
   - **Siblings:** search for code that should follow the same rule as the changed code, and decide whether it now does. Search rather than relying on memory.
   - **Order:** for moved or reordered code, check what now runs before or after it.
   - **State:** for any state the change touches, find where it is set and cleared. Check whether either can now happen in a different turn, request or retry.
   - **Tests and docs:** check that the tests listed cover the new behaviour and that the docs listed still describe the code.

   Fix what you find, stage the fix and run the report again.
4. **Record the pass:** `pnpm impact ack --summary "<what you checked, what you found and what you fixed>"`. The summary needs at least 40 characters. Write what was actually checked, not that a check happened.
5. **Commit.** Editing an acknowledged file afterwards voids its acknowledgement.

The acknowledgement is local and is never committed. For an OpenSpec change, the impact check before each review round also goes in the change's `notes.md`, as the [project map](../AGENTS.md#project-map) requires. [AGENTS.md](../AGENTS.md#impact-analysis-before-committing) states the rule for agents.

## Changes that need no analysis

A staged file is exempt when nothing else can depend on it. `pnpm impact status` shows how each staged file is classed and why. Below, *names it* means another tracked file contains the file's path, its path relative to that file, a path built from quoted pieces (`ROOT / "backend" / "README.md"`) or a distinctive file name. A shared name such as `README.md` counts bare only from a file in the same directory or below it. A test is also named by its module name, its file name without the extension, as imports spell it (`tests.execution.test_stock_workflow`, `./cart.test`). Markdown files and OpenSpec plans never count.

| Exempt change                                                                                                                                                     | Unless                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Documentation: Markdown or text files, and images under `docs/`                                                                                                   | Another file names it, such as a test that reads it. Agent instructions and behaviour specs are never exempt: `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.agents/`, `.codex/`, `.github/`, `openspec/specs/` and `openspec/schemas/`. |
| OpenSpec plans and notes under `openspec/changes/`                                                                                                                | Another file names it, or it is a spec delta under `openspec/changes/<change>/specs/` of an active change, which `pnpm openspec:overlap` reads.                                                                                   |
| Test files: `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`                                                                                                      | Another file names it, such as a `package.json` script that lists it. Test support files and `conftest.py` are not exempt.                                                                                                        |
| Formatting-only edits to TypeScript, JavaScript, JSON or CSS: Prettier formats the old and new versions identically, as after a reflow or a change of quote style | Prettier ignores the file (generated output, fixtures, migrations), either version does not parse, or the file is in a language Prettier does not format here, such as Python, YAML, Markdown or HTML.                            |
| In a merge commit, a file whose result is the merged branch's version unchanged                                                                                   | The result differs from both sides, as a resolved conflict does.                                                                                                                                                                  |

A commit with only exempt files passes the hook without an acknowledgement.

A tool can also read files by location instead of by name. Such a location is never exempt when the tool reads its files as data about other files, as the overlap check reads every active change's spec deltas. A tool that only checks a file's own content, such as a linter, a formatter or the test placement check, does not remove the exemption: it runs in the hooks or CI either way. `LOCATION_READERS` in `tooling/impact-analysis/classify.cjs` lists these locations. A search on 2026-12-11 of the tracked code, scripts and configuration found only the overlap check; add a row when a tool starts reading docs, plans or tests this way.

## Commands

Run them from the repository root, or with `pnpm -w impact ...` from inside a package directory such as `frontend/`; plain `pnpm impact` there looks for a package script and fails. Each reads the staged content (the index), not the working tree.

| Command                                 | What it does                                                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm impact status`                    | How each staged file is classed, and whether the acknowledgement covers it                                                                    |
| `pnpm impact report`                    | The report above. `--full` lifts the display caps and walks importers four steps; `--depth N` sets the walk; `--json` prints the data         |
| `pnpm impact report --base origin/main` | The same report for the branch's commits since it left `origin/main`, for reviewing a branch. It is not recorded and does not count for `ack` |
| `pnpm impact ack --summary "..."`       | Record the pass for the staged content. `--summary-file PATH` reads the summary from a file                                                   |
| `pnpm impact importers PATH`            | Every file that imports `PATH`, by distance                                                                                                   |
| `pnpm impact refs NAME`                 | Every whole-word use of `NAME` in tracked files                                                                                               |
| `pnpm impact help`                      | The commands and steps                                                                                                                        |

## How the acknowledgement works

`pnpm impact report` records which staged content it covered, and every staged report replaces the last, even one with nothing to analyse. `pnpm impact ack` refuses unless the last report covers the content staged now. The acknowledgement then lists each file that needs analysis with its exact staged content. The hook passes when every such file staged for the commit is in the acknowledgement with the same content. An acknowledgement may cover more files than one commit stages, so splitting acknowledged work into several commits needs no new pass.

Both records are JSON files in the worktree's own Git directory (`git rev-parse --git-path impact-analysis`). They are never committed, and each worktree has its own.

| Record        | What it holds                                      | Set by                                 | Replaced or voided by                                                                             | Read by                           |
| ------------- | -------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------- |
| `report.json` | Each analysed path with its status and staged blob | `pnpm impact report` on staged changes | The next report                                                                                   | `pnpm impact ack`                 |
| `ack.json`    | The same entries, plus the summary                 | `pnpm impact ack`                      | The next acknowledgement; a file's entry stops covering it once the file's staged content changes | The hook and `pnpm impact status` |

## Bypassing the hook

`SKIP=impact-analysis git commit ...` skips the hook for one commit, and `git commit --no-verify` skips every hook. These are for people. An agent may skip the hook only with explicit permission for that commit, as with any other hook.

## Limits

The tools find candidates; they do not decide what breaks.

- TypeScript and JavaScript imports are read and resolved by the TypeScript compiler against the staged files, with bundler resolution and the `paths` of each folder's nearest `tsconfig.json`. Workspace packages by name resolve through their `package.json`, because the compiler would find them only in untracked `node_modules`. A changed script's exports, `default` and `export *` re-exports included, are read from the compiler's syntax tree. Python imports, parenthesised lists included, and Python exports are read with patterns and resolved under their package roots. Computed specifiers, globs and runtime registration are missed, so `refs` and the path mentions are there to cover them.
- Names are matched as whole words. A common name such as `HELP` also matches unrelated code. Unexported top-level names and function locals are not searched, because no other file can use them.
- The report's searches skip generated files (`**/generated/**`) and OpenSpec plans; `pnpm impact refs` skips only generated files. Regenerate generated output from its source instead.
- The formatting rule trusts Prettier, which formats without changing meaning, with embedded-language formatting off so template literals compare exactly. Prettier does treat extra spaces in JSX text as formatting, although the DOM text differs.
- A merge that Git commits by itself, with no conflict, does not run the commit hook, even where both branches changed the same file. To check such a merge, run `git merge --no-commit`, then report, acknowledge and commit; only files whose result matches neither branch need the pass.
- `git commit --amend` checks only what the amend adds to the current `HEAD`, not the commit being amended. Rebases, cherry-picks and reverts do not run the commit hook, so the commits they made were never checked: before amending or pushing them, make the pass yourself with `pnpm impact report --base <commit>`, where `<commit>` is the last commit before the first rewritten one (`HEAD~1` for one commit, `HEAD~3` for three). The report shows the net change of every commit after it; a change one commit makes and a later one undoes does not appear, so to check a commit on its own, check it out and run `pnpm impact report --base HEAD~1`.
- `pnpm hooks:check` runs every hook, this one included, so it also reports staged changes that are not acknowledged.
- `git commit -a` and `git commit PATH` commit a temporary index that the hook reads, but `pnpm impact report` reads the real one. Stage with `git add` first, then report, acknowledge and commit.
