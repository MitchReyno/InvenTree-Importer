# Project guidance

**Purpose** — Tell agents what to read and do before editing, reviewing or publishing a change.

**Include** — Mandatory checks, protected data and triggers for following specialist procedures.

**Exclude** — Use [writing guidance](DOCUMENTATION.md) for editorial decisions and [OpenSpec](docs/openspec.md) for planning steps.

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

Update owning architecture and active references when boundaries change. Follow [main specs](openspec/specs/), including [durable execution](openspec/specs/durable-import-execution/spec.md) and sibling import specs.
Plan nontrivial changes in OpenSpec. For persisted state include a design table of each field’s meaning, setters, clearers, readers and invariant.

Record departures, surprises and open items as they arise in the change’s `notes.md`, plus each round’s findings, decisions and pre-review impact check.
Never write handovers, even if older plans request them. Put routine verification, review outcomes and [evidence](CODE_GUIDELINES.md#evidence-goes-on-the-pr) on the PR.

## Portable paths

Use repository-relative paths, project skills, environment variables or runtime discovery everywhere. Never embed local checkout, home or temporary paths. Standard shebangs and web/API paths are fine.

## Shared skills

Mirror all skill changes, including assets, moves and deletions, as identical real files under `.agents/skills/` and `.claude/skills/`. Verify byte parity before finishing.

## Custom agents in Codex

Keep Claude agents and `.codex/agents/` TOML counterparts synchronised, adapting host tools only. Use the same named agent with the specified brief. Load named project skills when Claude instructions invoke the Skill tool.

## Known issues

Follow [known issues](docs/KNOWN_ISSUES.md) for every deferred defect or unhandled case in merged behaviour, and [technical debt](docs/tech-debt.md) for debt you find and leave. Search open and closed issues first. File once with `known-issue`, type, Priority field and Effort when clear. Link related issues and use sub-issues where applicable.
List in PR and change notes, add a site-specific `TODO(#n)` where applicable and check coverage before archive. Set In progress when starting a fix, Backlog if stopped. Only the fix removes TODOs and says `Fixes #n`. Otherwise use `Related: #n` or `Planned fix for #n`.

Fix unmerged findings before merge and record on PR and in change notes. For disproportionate unbuilt work, document the limit, reason and follow-up owner in design risks, PR and owning plan. Delivery fixes it or files the issue. Link outstanding owners at archive.
State each issue's [origin](docs/KNOWN_ISSUES.md#stating-the-origin), `Introduced` if the change causes or worsens it or you cannot tell, otherwise `Pre-existing`, with evidence and the PR that introduced it when easily found. Keep the two apart in issues, PR descriptions, change notes, review findings and final reports.
When the main goal is fixing issues, try not to introduce new ones. If one is unavoidable, justify it in the PR. The [review bar](docs/KNOWN_ISSUES.md#changes-that-fix-issues) is somewhat higher than for features.
Agree scope and blocking severity before review, proportionate to deployment risk. Record out-of-scope findings separately.

## Impact analysis before committing

Before each commit, follow [impact analysis](docs/impact-analysis.md) for the final formatted index, even without the hook. Run `pnpm impact report`, check readers, siblings, order, state, tests and docs, then try to break the change.
Do this yourself unless explicitly authorised to delegate. Fix findings, restage and repeat. Record both passes with `pnpm impact ack --summary "..." --adversarial "..."`. Editing a file voids its acknowledgement.

Use `pnpm impact status` for exemptions. Judgment-only files still need the adversarial pass. Record pre-review impact in change notes. Never bypass the hook without explicit permission for that commit.

## Testing

- Add regressions for behaviour changes. [Ship colocated unit tests with new logic](TESTING.md#what-a-change-ships). Only `pnpm test:obligations --update` may add gaps.

- Run `pnpm test`, plus `pnpm test:scanner` for scanner/TUI changes. Run `pnpm lint:backend` for Python edits and frontend typecheck, lint, tests and build for frontend changes. Report checks and failures.

- Run `pnpm workflow-sync` after skill or agent changes.

- Do not run the full intake PostgreSQL tier or the full intake functional tier locally. Those commands are `pnpm db:intake test`, `pnpm db:intake test:functional`, `pnpm test:intake:integration`, `pnpm test:intake:functional`, and the intake-server scripts `test:pg`, `test:functional`, `test:functional:parallel` and `test:functional:serial` when they include every file.
  GitHub Actions runs the full tiers as the **Intake Tests** integration and functional jobs. Before relying on those jobs, run the fast suite and only the individual PostgreSQL or functional test files that cover the change, to catch most failures from the change.

- Scripted tool servers and fixture replies in `intake-server` tests must return only what the real tools can: keep them within the `@invimport/contracts` limits, and pin evidence and version IDs wherever the code under test sorts by them.
  A simulated batch or session server must also behave as the intake server does: next to each behaviour it models (when a lot's observation-set version changes, which notices Review's actions send, what each contract version checks), cite the `intake-server/src` code it follows.

- Agent session code whose behavior depends on event order (removal, Undo, edits, refused or failed writes, retries across turns) gets a seeded randomised sequence test checking its invariants, in addition to scenario regressions.
  Its generator also injects Review events between the agent's tool calls within a turn, not only between turns.

## Repository layout and local data

Use pinned Node and pnpm from `.node-version` and `package.json`. Run `uv run --project backend invimport` from root.

Root `.env`, `.local_imports`, `.cache`, `.temp` and backups are not moved. Omitted managed data defaults from the backend cwd share root data; explicit relative arguments always retain caller-cwd meaning.
Importer config defaults to `backend/config/`. Platform execution/scanner state and explicit state overrides retain their existing identity.
Do not migrate, delete or reseed real local data as part of layout/tooling work. See `docs/repository-layout.md`.

## Database contents

No batch counts as real until the owner says app data must be kept, even after writes to a real InvenTree. Until real batches exist, name incompatible test rows in the plan and PR. Remove only those before running, preserving configuration and unaffected data. Apply a new migration on the existing database. Never edit applied migrations. Refuse startup on migration mismatch.
Never delete retained data to resolve startup failure. Follow [recovery](docs/development.md).

No backfills, old-shape readers, compatibility rollbacks or old-row tests. Leave existing compatibility until removing its path ([BI-011](openspec/changes/archive/2027-01-02-bi-011-remove-unused-legacy-code/)). Once real batches exist, migrate or preserve compatibility. Do not build that now.
Keep client and server contracts aligned. Remote inventory is outside this rule. Preserve external-effect guarantees for witnesses and idempotency records. Deleting a row never undoes a remote write.

## Integration trunk

Use a conventional feature branch per change targeting `main`. Commit, push and open a draft PR before first review. Mark ready only after a round finds nothing new.
A failed coverage check is advisory. [Judge each case](docs/workspace-checks.md#before-merging) before merging.
