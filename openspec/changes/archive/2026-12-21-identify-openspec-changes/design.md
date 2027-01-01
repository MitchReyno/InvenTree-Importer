# Optional BI identities and change-local metadata

## Context and grounding

[Proposal](proposal.md) covers internal tooling. The hard part is replacing two historical readers without confusing identity, location and acceptance.
At `467fbfaea` there are 35 numbered active directories, 37 numbered archives, 32 unnumbered directories, two register-only cancellations and 37 planning sidecars.
Recount against the actual target before migration. The counts exclude this proposal.

## Goals and constraints

Numbered changes use one immutable uppercase ID and the corresponding lowercase name prefix. OpenSpec 1.16.0 refused `BI-099-some-example-change` and accepted `bi-099-some-example-change` in a scratch project.
Unnumbered changes keep ordinary kebab-case names. They can be proposed, reviewed, looked up, depended on and archived without GitHub access or a BI ID.

## Decisions and alternatives

### Change identity

- Use the full CLI name everywhere a change name is required, including branch segments and conventional commit and PR scopes. Keep the archive date outside the name, e.g. `2026-12-20-bi-074-guide-documentation`.
- For numbered work, require `BI-` plus the positive decimal number padded to a minimum of three places. Validate by exact format round trip. Reject zero, redundant padding, duplicate numeric identities, repeated prefixes, missing names or a prefix and metadata that disagree.
  No renumbering at 999. A wider number prints naturally. Reserve the leading numeric BI namespace. An ordinary slug and even an empty assessment need no ID.
- Keep the slug unique across active and archived names and migration aliases. Resolve full names, old names and uppercase IDs in backlog lookup, following replacements with cycle detection. Show the exact CLI name to pass to native commands. Native OpenSpec does not resolve aliases.
- Use canonical names in stored relationships so unnumbered owners remain addressable. Resolve a supplied BI reference to that exact owner before saving. Preserve historical prerequisite meaning, including cancellation and prior ownership. Reject missing, ambiguous and cyclic references.
- Keep history lookup and structured fields usable. Announce the narrative output change below to CLI and JSON consumers. Derive the legacy ID array for existing consumers from the optional ID. Add priority filtering to the generated backlog and keep stable ordering. Do not maintain an index.

### Unfinished work after cutover

The current archive guide transfers legacy IDs. Replace that rule at cutover. Once imported or issued, a number stays with its directory through archive.
Move the unfinished decision, blocker and prerequisites in the same PR to one active successor with its own name and optional independent allocation. Set its `priorChange` to the immediate predecessor. Preserve earlier links, comments and evidence.
Allow a numbered archive without a terminal decision for transferred work only when this successor exists. Preserve unassessed historical imports as verified at cutover.

Derive continuation from the inverse of `priorChange` for transferred work. Reject forks, cycles and orphaned transfers, including removal of an established link.
Lookup by any previous name or ID shows the exact historical record and the current endpoint. Dependencies on transferred work require verified delivery at the endpoint. Cancellation leaves them unsatisfied even when lookup suggests a replacement.

### Creation with or without a number

Use `pnpm openspec:new some-example-change` for numbered work. Provide `--no-bi` for offline creation. Plain `openspec new change` remains valid for unnumbered work. Agent instructions must respect an unnumbered choice and never allocate on lookup, update or archive.
Reuse matching work before dispatch. Show the proposed slug and whether a number will be requested. Never silently switch modes on failure.

1. Resolve the local OpenSpec root, validate slug, schema and destination, and check local and current main owners. Refuse ambiguity, existing destinations or a foreign allocation repository before dispatch.
   Keep native store and schema selection for unnumbered work. The allocator is scoped to this repository only.
2. Dispatch a dedicated, stable, manual-only workflow on the trusted default branch via `gh api` with [API version 2026-03-10](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event).
   Send the validated slug and a fresh request UUID. Set an exact, bounded `run-name` with both values. No checkout, repository writes, secrets or user-provided shell interpolation. Validate inputs via environment variables. Use minimal permissions.
3. Capture the returned run ID. Poll [that run](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run) with bounded backoff. Require the expected repository, pinned numeric workflow ID, path, dispatch event, main branch, exact request title and completed success.
   Check the workflow at its recorded SHA against the approved allocator definition on main. The caller needs Actions write for dispatch and read for verification. Never use the most recent run as a proxy.
4. Compute the ID from the fixed offset plus the [workflow run number](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#github-context). The workflow summarises the run number. The repository owns the offset, fixed to the highest verified pre-cutover ID (currently 74).
   Pin the workflow ID and offset in reviewed tooling configuration after the workflow lands. Leave the command disabled until cutover. Never recompute the offset from the growing backlog.
5. Recheck slug and ID before publishing. Scaffold with the native CLI in isolated staging, preserving project schema, description and options. Install metadata before exposing the directory. Serialize local publication with an exclusive claim, refuse overwrites and clean only owned staging.
   Concurrent worktrees can still choose the same slug. Require fresh target validation before merge and reconcile duplicate intent rather than merging both.

Print the request UUID before dispatch and the run ID when received. A lost response, timeout, cancellation or refusal never creates a guessed change. Offer explicit resume by exact run ID and request UUID, including discovery through the unique title after a lost response.
An identical completed local creation returns its owner. Conflicting results stop. A fresh dispatch may leave a gap. Rerunning the same run never yields another number.

### Metadata ownership

Use the proposal’s YAML document API with a strict schema for the extension. Bound input size, nesting and aliases, reject duplicate keys, unsafe tags, multiple documents and non-regular files.
Preserve unrelated extensions, comments, schema, creation date, flags and other CLI fields. Reject malformed data before rewriting. Compare parsed values and check for concurrent edits before atomic replacement.
The OpenSpec 1.16.0 typed reader omits extensions and its new-file writer drops them. A disposable CLI archive preserved them byte for byte. Keep round-trip tests on upgrades.

```yaml
schema: bench-intake
created: 2026-12-21
x-planning:
  id: BI-099
  # Estimate rationale: includes both CLI integration and workflow checks.
  size: M
  priority: Medium
  decision: Proposed
  prerequisites: [bi-074-guide-documentation]
```

The example illustrates fields, not an allocation receipt. Newly allocated IDs also require the proof below. An unnumbered change may omit the block or retain assessment fields alone.

### Human notes and structured values

Classify by use, including mixed fields. Move free-form estimate rationale beside `size` and historical commentary beside the related field as ordinary YAML comments. Preserve unique wording and source attribution. Do not generate empty comments for “None.”
Keep intent that defines scope, actual conditions, blockers, dependencies, decision evidence and verified delivery machine-readable. Split a mixed field only after identifying each operative constraint. Stop for review on ambiguity. Never infer a permission or decision from a comment.

The current CLI prints `estimate`, `intent`, `conditions` and `evidence`. After migration the backlog omits comment-only content, including the free-form estimate field, from both text and JSON. Document this interface change and update consumers. Readers never scrape comments.
Compare each source value against the destination field or comment during migration. Prefix every line of migrated comments, preserve Unicode and embedded YAML punctuation, and test that edits, formatting, archive and CLI upgrades retain both old and new comments.
Use a YAML document editor for changes to metadata, preserving comments when deleting or replacing adjacent keys. No duplicate prose store.

## State, authority and failure behavior

| State and meaning                                              | Set and cleared by                                                                                       | Readers and invariant                                                                                                                                        |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workflow ID, path and offset                                   | Cutover PR, never reset automatically                                                                    | CLI and CI use one approved sequence. Refuse recreation or drift.                                                                                            |
| Run ID, number, request UUID and slug                          | GitHub and requester at dispatch. Local retry uses the same request until resolved or abandoned.         | Issuer and verifier associate one successful run with one ID and slug. Persist run ID and UUID as strings under `x-planning.allocation` for new allocations. |
| `id` and migration alias `previousName`                        | Import verified owners or allocate on creation. Only migration sets an alias. Neither clears on archive. | CLI, backlog and CI check unique immutable ownership and exact prefix. Unnumbered records need neither.                                                      |
| `type`, `priority`, `size`, `conditions`, `intent`, `evidence` | Migrate operative values and edit on reassessment. Omit unknowns.                                        | Backlog and planning skills preserve existing field validation and narrative evidence.                                                                       |
| YAML comments, including sizing rationale                      | Migration or human editors add and revise them. Remove only deliberately.                                | Human readers only. No workflow state depends on a comment.                                                                                                  |
| `decision`, `blocker`, `delivery`                              | Explicit decisions only. Clear blocker on resumption. Delivery only on verified completion.              | Keep existing lifecycle checks. Archive, a plan merge or a task count cannot confer Done.                                                                    |
| `prerequisites`, `priorChange`, `replacement`                  | Migrate references and update on explicit decisions. Retain prior provenance and cancellation history.   | Resolve across both trees. A cancelled record cannot satisfy a dependency.                                                                                   |

Compare the tested merge tree with its current target parent and a push with its before SHA. Keep local validation offline. For newly claimed IDs, CI independently checks the run using a read-only Actions permission and trusted verifier, with no credentials handed to candidate code.
Verify historical imports once against the trusted migration base. Later PRs cannot self-declare imports. Local lookup remains offline. In CI revalidate each post-cutover allocation at its first introduction since the latest reviewed checkpoint. Cache successful proof only within the run.
Never trust a claim solely because a failed push left it on main. Reject an unverified claim that remains in the candidate. Allow removal or exact restoration from the last verified state.

Use GitHub Actions push records as evidence for the integrated import and checkpoints. Verify the repository, pinned workflow identity, main branch, exact commit, event, conclusion, job and verification step. The push runs the previous verifier.
Search checkpoints newest first. Require a standalone advancement and a merged main PR as well as a successful push. A verified checkpoint covers the earlier interval, so its push evidence replaces older proof. Otherwise require the original verified import.
Restore a damaged checkpoint to the last verified file. Stop for reviewed recovery when no verified boundary remains. Refresh before the earliest required push or allocation evidence expires.

A checkpoint pins an already integrated first-parent revision and its verified ownership state. Store the revision and inventory fingerprint in a dedicated checkpoint file. Git retains the underlying records.
Before evidence expires, propose a checkpoint-only PR naming the current target. The trusted parent verifies the entire interval from the previous checkpoint, including allocation proof, before accepting advancement. Never take the starting point from candidate input.
Require independent review and explicit merge approval. Reject rollback, deletion, mixed changes, unverified history or missing proof. Keep the original import and sequence protected. Stop for reviewed recovery if evidence expires before verification.
Require an intact cumulative ownership history, including removal and reuse across successive commits. Check against first-parent introductions since cutover with the existing full-history checkout. Block shallow or unresolvable baselines and allow exact repair of a damaged tip.
Protect allocator configuration and the workflow against deletion, renaming or reset. If sequence continuity is uncertain, stop issuance pending a reviewed recovery that reserves even abandoned numbers. Never infer a safe restart from merged IDs alone.

### Enforce the switch

At cutover, run the old inventory reader from the trusted parent against that parent only. Compare its expected owners to the generated candidate, including the exact path map and sidecar reconciliation. Keep the transition check reproducible from Git without shipping the old parser.
Bind subsequent comparisons to the verified first-parent transition and require a fresh target before merging. Never execute historical or candidate scripts with a credential. Use a dedicated read-only verification job, separate from candidate tests, that reads candidate blobs as bounded data.
Install its trusted logic in A and switch modes at B. Check path filters even for metadata-only changes. Restore rejected ownership or policy from the last verified state rather than legitimising damage on the next push.

R replaces the blocked automatic event with a [workflow run trigger](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run) after PR CI completes. Check the source head and exact live Git merge ref before and after analysis.
A manual refresh from main covers runs without an unambiguous PR or after the base moves. Never load upstream caches, code or artifacts.
Grant only contents and Actions read access and PR read access. Use the trusted main definition and verifier. Fetch the synthetic merge as Git objects and verify both parents against the current base and head. Never check out or execute the candidate, install its dependencies or use shared caches.
Protect the verifier and its entrypoint under the same drift checks as the allocator. Record the PR, parent SHAs and tree in the result. Support a manual rerun from current main by PR number when the base moves.

Before merge, the maintainer or merging agent must verify the exact trusted workflow run and matching current revisions, including for B. Missing, skipped, stale or changed invocation blocks merge. A same-named status is insufficient.
This is a project merge rule. Do not assume GitHub branch protection enforces it. Push checks are diagnostic only. If the trusted entrypoint itself is damaged on main, halt merges and issuance and verify repairs separately from the last trusted revision before restoring service.

For affected open work, record the old and new branch identities in the cutover PR. Refresh branches and reconcile both sides before continuing any implementation, including new files that Git failed to move.
Keep already merged subjects unchanged. For post-merge cleanup, match both old and new identities to the same owner and retain the longest-name and merged-commit safety checks.

## Verification strategy

Core flows touched: None. The [flow register](../../../../tooling/test-obligations/register.json) covers product execution. This change affects planning and CI tooling.
Use isolated Git histories, disposable CLI projects and scripted GitHub responses. Test simultaneous dispatch, same slug, wrong run, lost responses, failed jobs, reruns, permission errors, stale merges, malformed YAML and recovery after publication interruption.
Compare every pre-cutover relationship and lookup after migration. Run a real dispatch qualification only after the workflow is on main and with authorization. Confirm distinct run numbers and stable reruns without committing sample changes. Consumed gaps are expected.

## Migration, rollout and recovery

R must be reviewed and merged separately because the candidate cannot verify its own replacement. The old push diagnostic protects its own files and can reject the repair itself. Inspect the exact repair diff and qualify the installed verifier against the refreshed cutover before accepting B.

1. Land the allocator workflow and isolated migration tooling first. Keep current readers and the retirement gate active. Verify initial numbering against the frozen register, all sidecars and the separate BI-073 origin. Stop on unknown IDs, duplicate owners or ambiguous evidence.
2. Generate an old-to-new path map from a fresh main tree. Keep BI-010, BI-026 and BI-027 with their current follow-ups. Their unnumbered prior implementations retain their own names. Include BI-073 once.
   Create dated cancellation records for BI-007 and BI-012 using the migration date as archival date. Preserve the original reasons and replacement of BI-012 by BI-074. Never infer delivery for an unassessed archive.
3. Move numbered directories, merge all sidecars into metadata and update references as one reviewable cutover. Leave every unnumbered directory in place. Rewrite links, anchors, path literals, structured relationships, named command examples, live instructions and `@planned` references across active work, archives, specs, tooling and guides.
   Preserve historical quotations, immutable revision URLs and past branch or commit identities. Link the original register at its historical Git revision where needed. Never globally replace product strings matching a slug.
4. Compare before and after inventories, validate archive links explicitly, check old paths for stale callers and reconcile open branches. Switch CI, skills, readers and writers together. Delete sidecars, Markdown register, marker, old parser and freeze gate. Reject their reintroduction.
   Never allow a stale branch to recreate an unprefixed duplicate. Rebuild the migration if main changes. Coordinate a short pause on planning merges during the switch.
5. Before merge discard a failed generated candidate and regenerate from the unchanged base. After merge suspend issuance on mismatch and repair forward from Git and run evidence. Preserve accepted IDs and unmerged allocations. Do not re-enable the register or reset the counter.

## Risks and open decisions

GitHub availability affects numbered creation and trusted CI verification of all claims since the last checkpoint. Run history can expire before an unmerged change lands. Reconcile missing proof explicitly against retained evidence before accepting it.
Old local branches and external bookmarks cannot be rewritten by a repository PR. Publish the mapping in the cutover PR and preserve old-name lookup. No outstanding product decision.
