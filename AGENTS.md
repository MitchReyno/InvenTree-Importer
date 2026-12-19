# Project guidance

## Read the code guidelines first

Before writing, changing or reviewing code (including tests and scripts) or documentation, read the applicable files below in this session. Read them before the first edit or finding. Reread changed files. A summary or earlier session cannot substitute.
Name them in delegated briefs and require the same reading. Cite the rule behind each review finding.

## Required reading

Follow every applicable row. Combine paths for work across areas and read each file once unless it changes.

- **Always** [Shared guidelines](CODE_GUIDELINES.md), [ownership](ARCHITECTURE.md) and [testing strategy](TESTING.md).
- **Documentation** [Writing and reviewing guides](DOCUMENTATION.md).
- **Backend** [Guidelines](backend/CODE_GUIDELINES.md), [README](backend/README.md) and [architecture](backend/ARCHITECTURE.md).
- **Frontend** [Guidelines](frontend/CODE_GUIDELINES.md), [README](frontend/README.md) and [architecture](frontend/ARCHITECTURE.md).
- **Frontend tests** [Test guide](frontend/TESTING.md).
- **Intake-server** [Guidelines](intake-server/CODE_GUIDELINES.md), [README](intake-server/README.md) and [architecture](intake-server/ARCHITECTURE.md).
- **Intake-server tests** [Test guide](intake-server/TESTING.md).
- **Contracts tests** [Test guide](contracts/TESTING.md).
- **Media-decoder tests** [Test guide](media-decoder/TESTING.md).
- **Test-kit tests** [Test guide](test-kit/TESTING.md).

For code and tests read existing READMEs from each package root through the affected directories. Include siblings when their responsibilities change. Follow package guidelines named there and every affected package’s TESTING.md for test work.

## Project map

Keep the owning architecture and active references current when boundaries change. Current required behavior is in the [main specs](openspec/specs/); backend import execution follows the [durable import execution spec](openspec/specs/durable-import-execution/spec.md) and its sibling import specs. Plan nontrivial work in named OpenSpec changes (see [docs/openspec.md](docs/openspec.md)) and record departures from the plan, unexpected challenges and open items in that change's `notes.md` as they happen. A change that adds or alters persisted state (checkpoints, session `memory` fields, outbox or retry records) keeps a state table in its `design.md`: each field's meaning, what sets, clears and reads it, and the invariant it keeps. During review loops, record each round's findings, decisions and pre-review impact check in the change's `notes.md`. Do not write handover documents, even where an older plan under `docs/` still asks for one; this rule overrides those clauses. Put routine verification and review outcomes in the PR description, and attach evidence (screenshots, recordings, recorded output) there instead of committing it; see [evidence goes on the PR](CODE_GUIDELINES.md#evidence-goes-on-the-pr).

## Portable paths

Do not add local absolute file path references to repository files, including instructions, examples, scripts, tests, skills, and agent definitions. Use repository-relative paths, named project-level skills, environment variables, or runtime path discovery instead. Do not embed a developer's checkout, home, or temporary-directory paths. Standard interpreter shebangs and web/API paths are unaffected by this rule.

## Shared skills

Project skills are maintained as duplicate copies in `.claude/skills/` and `.agents/skills/`, so Claude Code and Codex can use the same workflows.

Whenever you create or modify a skill in this repository, make the same change in both locations. This includes `SKILL.md` and all supporting scripts, references, and assets. Mirror skill renames and deletions as well.

Before finishing a skill change, verify that the corresponding skill directories contain the same files with identical contents. Keep them as real copies, not symlinks.

## Custom agents in Codex

The Claude custom agents have Codex TOML counterparts in `.codex/agents/`: `component-researcher`, `component-image-cropper`, and `company-logo-finder`. When a shared skill calls for one of these Claude agent types, use the Codex agent with the same name and pass the brief the skill specifies. References to Claude's Skill tool mean loading the corresponding project-level skill by name and following its instructions.

Keep each Claude custom agent and its Codex counterpart synchronized when creating, modifying, renaming, or deleting agents. Preserve the same workflow and description while adapting skill loading and tool references to each host.

## Known issues

Record every defect or unhandled case that a change finds and leaves for follow-up as a GitHub issue labelled `known-issue`, with an issue type and the Priority field set to Critical, High, Medium, or Low. Do not add a `priority:` label; the field is the priority. Search open and closed issues first and do not file a duplicate. Link a related issue, and use a sub-issue when the new one is part of an existing one. When you file an issue, also set its Effort field (XS, S, M, L or XL) if the size is clear from what you already know; leave it unset when sizing would need investigation. Start date and Target date are optional. [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md#estimating-effort) gives the scale. That guide gives the other fields, how to file one, how to set its status, and how to close it. When a change starts whose outcome is fixing an issue, set that issue's status to In progress at the start. If the change stops without a fix, set the status back to Backlog. List the issue in the PR body and, for an OpenSpec change, in its `notes.md` open items, and mark a defect that sits at one code site with `TODO(#n): <what is wrong here>`. A change that fixes an issue removes its TODOs and says `Fixes #n`. Only that change uses a closing keyword, in its PR body or commit messages; a plan, docs or partial change writes `Planned fix for #n` or `Related: #n`. `pnpm test:known-issues` checks the rules on a stand-in list; CI checks them against the live issues. Before archiving a change, check that each of its open items about merged behaviour has an issue. A finding the change fixes before it merges is recorded only in its PR body (and its `notes.md`, for an OpenSpec change), not as a known issue.

The tracker holds defects in merged code. A finding about behaviour a plan or unmerged PR has not built yet is a limit of that change, not a defect: fix it in the plan before implementation whenever you can, so the issue is never introduced. Defer it only when fixing it is out of proportion to the change, and say why in the plan. Record a deferred limit under `design.md`'s "Risks and open decisions" (the PR body, for a change planned there) and in the plan PR's body. When a later change will build the behaviour, name the follow-up plan or backlog item that owns it and add the limit to that item, so its delivery PR sees it. The PR that builds the behaviour fixes the limit or opens its known issue in the same change; if the behaviour stays unbuilt when the change is archived, its final notes link the follow-up plan or backlog item that owns it instead.

Agree a change's scope and the bar for a blocking review finding before the first review round, sized to the code's stakes: fixture agents such as the synthetic lead and other undeployed code warrant a lower bar than deployed paths. Findings outside them are recorded as above, not fixed in the loop.

## Impact analysis before committing

Before each commit, follow [impact analysis](docs/impact-analysis.md) for the final formatted index, even without the hook. Run `pnpm impact report`, check readers, siblings, order, state, tests and docs, then try to break the change.
Do this yourself unless explicitly authorised to delegate. Fix findings, restage and repeat. Record both passes with `pnpm impact ack --summary "..." --adversarial "..."`. Editing a file voids its acknowledgement.

Use `pnpm impact status` for exemptions. Judgment-only files still need the adversarial pass. Record pre-review impact in change notes. Never bypass the hook without explicit permission for that commit.

## Testing

- [TESTING.md](TESTING.md) says which kind of test to write, where it goes and how placement and speed are checked. Each TypeScript package has its own `TESTING.md` for its layout and commands.
- A new source file with logic ships with a unit test beside it; [What a change ships](TESTING.md#what-a-change-ships) says what counts. `pnpm test:obligations` reports it, and `pnpm test:obligations --update` is the only way an entry joins the gap list.
- Run `pnpm test` for the normal suite. It excludes the slow scanner/TUI tests.
- Do not run the full intake PostgreSQL tier or the full intake functional tier locally. Those commands are `pnpm db:intake test`, `pnpm db:intake test:functional`, `pnpm test:intake:pg`, `pnpm test:intake:functional`, and the intake-server scripts `test:pg`, `test:functional`, `test:functional:parallel` and `test:functional:serial` when they include every file. GitHub Actions runs the full tiers as the **Intake Tests** integration and functional jobs. Before relying on those jobs, run the fast suite and only the individual PostgreSQL or functional test files that cover the change, to catch most failures from the change.
- After changing skills or agents, run `pnpm workflow-sync`. These checks compare all skill files and agent counterparts, allowing only the explicitly reviewed Codex adaptations in the test.
- Run `pnpm test:scanner` when changing scanner/TUI behavior; it installs the scanner extra and runs the TUI tests. Use `pnpm test:all` to run both suites.
- Scripted tool servers and fixture replies in `intake-server` tests must return only what the real tools can: keep them within the `@invimport/contracts` limits, and pin evidence and version IDs wherever the code under test sorts by them. A simulated batch or session server must also behave as the intake server does: next to each behaviour it models (when a lot's observation-set version changes, which notices Review's actions send, what each contract version checks), cite the `intake-server/src` code it follows.
- Agent session code whose behavior depends on event order (removal, Undo, edits, refused or failed writes, retries across turns) gets a seeded randomised sequence test checking its invariants, in addition to scenario regressions. Its generator also injects Review events between the agent's tool calls within a turn, not only between turns.
- Run `pnpm lint:backend` (or `uv run --project backend ruff check --config backend/pyproject.toml backend`) on changed Python files. Add or update regression tests for behavior changes, and report the checks run and any failures.

## Repository layout and local data

The Python project is under `backend/` and remains uv-managed. The React/TypeScript intake scaffold is under `frontend/`, managed through the root pnpm workspace. Shared docs, skills and agents stay at repository root. From root use `uv run --project backend invimport ...` or `pnpm backend ...`; root pnpm checks delegate to the correct project. Use the pinned Node LTS in `.node-version` and package manager in root `package.json`. Run frontend typecheck, lint, tests and build after frontend changes.

Root `.env`, `.local_imports`, `.cache`, `.temp` and backups are not moved. Omitted managed data defaults from the backend cwd share root data; explicit relative arguments always retain caller-cwd meaning. Importer config defaults to `backend/config/`. Platform execution/scanner state and explicit state overrides retain their existing identity. Do not migrate, delete or reseed real local data as part of layout/tooling work. See `docs/repository-layout.md`.

## Database contents

Until the app is used for real batches, every running instance holds only test data, and a change need not keep rows written before it readable.

When the new code cannot load some rows written before it, the plan and the pull request name those rows and say they are removed before the app will run. Remove only the affected rows. In most cases that is the batches and related data. Configuration and any other unaffected rows stay. A remote inventory server is outside this rule. Add a migration that creates the new shape, and leave every migration that has already been applied byte-for-byte as it is.

Leave all of this out of the change:

- a backfill, or any other rewrite, that turns old rows into the new shape
- a dual-read, fallback or shim that still accepts the old stored shape
- a rollback whose purpose is to keep those rows readable
- a test whose only purpose is to prove an older stored shape still loads

The rule stands until real batches exist. From then on, existing rows are migrated or the change stays compatible with them. Do not design or build that in the current change. [BI-011](openspec/changes/remove-unused-legacy-code/) is the later sweep of unused compatibility code, and it follows the same boundary.

These stay in force:

- Startup still refuses a database whose applied migrations do not match the build. A new migration is applied to the existing database. Rows the new code cannot read are removed, and the rest of the database stays.
- A row that records a write already sent outside the app, including an inventory witness or an idempotency record, still follows the external-effect rules. Dropping the local row does not undo the remote write.
- A client and server shipped in one change still agree on the contract they share.
- Layout and tooling work still leaves local data in place. That work is not a stored-shape change.
- A startup failure is not a reason to delete retained data. Recovery stays as [development](docs/development.md) describes it.
- Compatibility code that already exists stays until a change is already removing that path. This rule stops new compatibility work.

## Integration trunk

`main` is the integration trunk. Target feature branches and their pull requests at `main`. Keep each change on its own conventional feature branch. Commit it, push it and open a draft pull request before the first review round, and mark that pull request ready only after a review round finds nothing new. `interactive-app` was the trunk until [#32](https://github.com/MitchReyno/InvenTree-Importer/pull/32). [`archive/pre-interactive-app`](https://github.com/MitchReyno/InvenTree-Importer/tree/archive/pre-interactive-app) keeps the tip of `main` from before that cutover.
