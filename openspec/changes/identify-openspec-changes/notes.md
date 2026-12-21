# Review notes

## Planning review

- **2026-12-21T12:44+11:00** Pre-review impact check covered the schema, planning skills, backlog and CI readers. This proposal uses the current unnumbered format and changes no readers.
  Checking the cutover against a stale branch exposed an ordering dependency. A must install the verifier so B can use trusted code before accepting new metadata.

- **2026-12-21T12:47+11:00** Round 1 identified ambiguous follow-up ownership and a verifier invocation that a candidate might replace. Keep each number on its original directory and follow transfers through priorChange. Require a trusted main workflow run.
  Pre-review impact covered the archive guide, historical lookup, dependency satisfaction and merge instructions. Added transfer and invocation failure cases to A and the instruction switch to B.

## Open items

None.

## Implementation decisions

- **2026-12-21T13:29+11:00** PR A, tasks 1 and 2. The existing CI job installed the pinned CLI after tooling tests. Install it before those tests to exercise native creation and archiving. Simulated runs cannot establish GitHub dispatch access or numbering. Task 3.1 owns that qualification.
- **2026-12-21T13:29+11:00** Task 2.2. The estimates for automatic qualification cleanup and prepared VM guests include prerequisites about open findings. Retain the original estimates as comments and copy these constraints into conditions.
- **2026-12-21T13:34+11:00** PR A pre-review impact. Checked CLI and workflow readers, Git history, lockfile, sidecars and tests. Simulated interruption and stale merges. The transition executes from the trusted parent and B must replace it with the ongoing ownership check at the same path.
- **2026-12-21T13:38+11:00** PR A round 1. Publication could expose an empty destination if the process died. Use a single exclusive rename via the host library. Node rename alone can replace an empty directory. The transition also needed to reject lost artifacts even with correct metadata.
  Pre-review impact covered Python availability, interrupted staging, competing empty directories, Git modes and per-owner artifact paths. Added regression cases for both findings.
