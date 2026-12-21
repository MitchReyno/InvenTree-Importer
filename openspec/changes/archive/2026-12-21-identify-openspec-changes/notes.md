# Review notes

## Planning review

- **2026-12-21T12:44+11:00** Pre-review impact check covered the schema, planning skills, backlog and CI readers. This proposal uses the current unnumbered format and changes no readers.
  Checking the cutover against a stale branch exposed an ordering dependency. A must install the verifier so B can use trusted code before accepting new metadata.

- **2026-12-21T12:47+11:00** Round 1 identified ambiguous follow-up ownership and a verifier invocation that a candidate might replace. Keep each number on its original directory and follow transfers through priorChange. Require a trusted main workflow run.
  Pre-review impact covered the archive guide, historical lookup, dependency satisfaction and merge instructions. Added transfer and invocation failure cases to A and the instruction switch to B.

## Open items

No open items. The verifier repair closed #1125. The cutover retains optional BI identifiers and leaves four-digit migration out of scope.

## Implementation decisions

- **2026-12-21T13:29+11:00** PR A, tasks 1 and 2. The existing CI job installed the pinned CLI after tooling tests. Install it before those tests to exercise native creation and archiving. Simulated runs cannot establish GitHub dispatch access or numbering. Task 3.1 owns that qualification.
- **2026-12-21T13:29+11:00** Task 2.2. The estimates for automatic qualification cleanup and prepared VM guests include prerequisites about open findings. Retain the original estimates as comments and copy these constraints into conditions.
- **2026-12-21T13:34+11:00** PR A pre-review impact. Checked CLI and workflow readers, Git history, lockfile, sidecars and tests. Simulated interruption and stale merges. The transition executes from the trusted parent and B must replace it with the ongoing ownership check at the same path.
- **2026-12-21T13:38+11:00** PR A round 1. Publication could expose an empty destination if the process died. Use a single exclusive rename via the host library. Node rename alone can replace an empty directory. The transition also needed to reject lost artifacts even with correct metadata.
  Pre-review impact covered Python availability, interrupted staging, competing empty directories, Git modes and per-owner artifact paths. Added regression cases for both findings.
- **2026-12-21T14:52+11:00** PR B, tasks 3.1–3.4. The two qualification requests consumed BI-075 and BI-076. Keep both gaps. The trusted parent treated the archive placeholder as an owner. Removed the empty placeholder and repaired the inherited BI-012 anchor to point to BI-074.
  Preserved the source text of the historical inventory recordings and its matching assertion. The test comment and current planning references use the canonical name. Keep migrated comments and historical narrative verbatim for the trusted import comparison.
- **2026-12-21T14:52+11:00** PR B pre-review impact. Compared archived and active paths, inventory and Git modes with the trusted transition. Checked creation against main, prior owners, stale branches and repair after a deleted identity. The PR lists old branch names for reconciliation.
- **2026-12-21T15:04+11:00** PR B round 1. Review found that a damaged first import, modified verifier dependencies, a deleted unnumbered archive or an unchecked earlier claim could become trusted. Bound the import to its inventory, protected all local verifier imports and tested archive retention.
  Reopened 3.5 because preserving offline historical checks while independently proving earlier introductions needs a decision. Pre-review impact included damaged histories, mode changes and unnumbered lifecycles.
- **2026-12-21T15:04+11:00** PR B, task 3.7. The automatic event failed at startup. Manual verification on main could not see a merge SHA in the PR response. The candidate checks the live Git merge ref instead. It cannot change the code verifying its own transition. See #1125.
- **2026-12-21T15:25+11:00** PR B, task 3.5. Reproduced acceptance of a counterfeit allocation inherited from a failed push. Replay introductions with GitHub proof and cache only matching receipts for this invocation. Missing evidence blocks even deletion. A proven mismatch can be removed.
  Checkpoint review remains a human gate. Check the first parent, exact change tree, standalone diff and merged PR association. Pre-review impact covered expiry, missing evidence, rollback and candidate-supplied checkpoints. Restored 175 Markdown files to their pre-formatter migration text.

## Verifier repair

- **2026-12-21T15:16+11:00** PR R. Automatic target runs failed at startup. The manual verifier rejected matching parents because the pinned PR response omitted the merge SHA. Use the Git merge ref and trusted main after PR CI. Keep repository permissions unchanged.
  The approved cutover now verifies introductions since a reviewed checkpoint, including earlier failed pushes. Local reads remain offline.
- **2026-12-21T15:19+11:00** PR R pre-review impact. Checked the CI trigger, manual and push routes, checkout, permissions, parents and both ref reads. The recorded #1124 objects pass at their original base and fail against newer main. Refresh after R merges.
- **2026-12-21T15:57+11:00** PR B round 2 pre-review impact. Merged R’s head and live ref checks into the ongoing verifier. The visual reference retirement added four assets under old numbered paths. Moved them byte-for-byte, removed empty directories and regenerated the import fingerprint.
  Compared the trusted parent’s full migration plan with the original map. Checked archive links, conflict resolutions, workflow readers, ordered parents, historical proof and checkpoint rollback. Reopened 3.1 for the fresh trusted run.
- **2026-12-21T16:06+11:00** PR B round 2. The reviewer found that an import could supply its own matching fingerprint and a merged checkpoint could lack a trusted verification. Reopened 3.5 pending independent evidence. Invalid historical checkpoints also prevented exact restoration.
  Retain the last verified boundary and test exact restoration across rollover, deletion and malformed data. Pre-review impact covered first-parent comparisons, three updated planning records from the BI-072 merge, its four active spec readers and the new unnumbered brief.
- **2026-12-21T16:09+11:00** PR B round 2 resolution. Use the verifier’s successful main push for the exact import or checkpoint commit. No tags. The Actions API returned the repository, workflow ID, revision and successful verification step on a real main push.
  Pre-review impact covered expired evidence, the newest verified checkpoint replacing the previous interval, skipped steps, missing PR association and malformed history. An unavailable baseline requires reviewed recovery.
- **2026-12-21T16:25+11:00** PR B round 3. A successful named step could come from a modified workflow on the import commit. Bind the workflow blob and mode to the pre-import parent. The reviewer withdrew a checkpoint ordering concern after checking the separate history walks.
  Pre-review impact covered the transition workflow, history verifier and Git fixtures. Tested a changed initial invocation with matching run data and consecutive checkpoints with the older evidence expired.
- **2026-12-21T16:40+11:00** PR Z pre-review impact. Checked the archive move against every backlog record, relative links, CLI lifecycle fixture, prior names and comments. Keep this change unnumbered. The lifecycle test reads the archived example so future runs can still exercise the CLI.
