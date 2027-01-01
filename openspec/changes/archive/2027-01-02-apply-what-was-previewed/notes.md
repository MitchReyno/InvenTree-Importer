# Implementation notes

PR-A delivers #1769. PR-Z archives the change.

## Changes to the plan

None.

## Unexpected challenges

- Review round 1 found that a preview and its apply could differ with nothing changed between them, because new lots had random IDs and lot order matters. DR-2 says how that was settled.

## Decisions made during implementation

- **Task 1, scope and bar:** the scope is the apply of a bulk edit, split, merge or move, with reviews, preparations, edits, lost replies and retries landing around it. A finding blocks when an operator can reach it in normal use and a change does something its preview didn't say, is applied twice, or can't be applied once nothing else changes.

- **Task 1, tests' applies:** many server tests applied without a preview. They now go through `intake-server/tests/support/previewed-commands.ts`, which previews first, as the page does.

- **Task 1, before review, impact and adversarial pass:**
  - **Senders** of the two writes (search: `bulk-edits`, `restructures`, `bulkEdit(` and `restructure(` over the repository): Review's bulk edit and its split, merge and move dialog, both through `usePreviewedCommand`. No agent tool or CLI command sends them.
  - **What can change an impact and leave the revision:** a review, a preparation and an approval. Each takes the batch's lock (`lockedCapture`), as the apply does. Each one that changes what the operator was told is refused, and one that doesn't is not.
  - **Order:** the seeded test marks a lot reviewed between steps and before any call, and checks that what was applied is what was shown.
  - **Retries:** a retry that reached the server the first time answers from its record. One that didn't is measured, and refused if a review came first.

- **Task 1, after review round 1:**
  - **Other random values** (search: `randomUUID()` in `intake-server/src/capture/`, and each `ORDER BY` there): the rest belong to rows read by version, time or subject, so none changes what a Part or lot is made of.
  - **Callers** of `lockCaptureForOperatorCommand` that make lots or Parts: these commands and Match's answers. Each commits a revision or rolls back, so an ID is never made twice.
  - **Simulated servers:** both now refuse a key sent again with another payload, and the page's refuses a review the server would.

- **Task 1, review round 2, not taken as blocking:** a batch with more than 20 unapproved preparations can have one made stale that its preview doesn't name. The window predates this change and is the one Review lists, and approving that preparation is still refused. Measuring all of them needs a contract change of its own.

- **Task 1, after CI's Test speed job failed:** the page test of previewed changes was over its budget. Moving cases down to the hook kept losing what the real forms prove, found in four reviews running, so that was dropped. The split, merge and move dialogs' cases have their own file instead, and every case is as it was.

## Open items

- Introduced: [#1821](https://github.com/MitchReyno/InvenTree-Importer/issues/1821) (Low). Agent settings saved while a change is measured can refuse it once. The next preview puts it right, and a lock there needs the lock order worked out first.
- Pre-existing: [#1820](https://github.com/MitchReyno/InvenTree-Importer/issues/1820) (Low). A preview can miss a stale preparation when a batch has more than 20.

## Archive review

- **2027-01-02T03:18+11:00, archive round 1 (`5f8c01077`, Codex `gpt-6.3-astra`), one blocking, Introduced and fixed:** the requirement promised 409 `impact_changed` for any changed impact, but a stale batch revision is refused first with 412 `revision_conflict`. The spec and the delta now say so. **Impact check:** read `measuredCommand` and `lockCaptureForOperatorCommand` for the order of refusals. **Tried:** a changed impact at the same revision and at another one, and an exact retry after a later edit.
- **2027-01-02T03:18+11:00, archive round 2 (`6319b8374`, same reviewer):** nothing blocking. It asked for this record.
