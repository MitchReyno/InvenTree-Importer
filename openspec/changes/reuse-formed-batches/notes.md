# Notes

## 2026-12-18

A resumed lead reads `synthetic-lead.json` from its session directory, which is not in the database. The seal keeps that file and each clone starts with a copy. Without it, the legacy regroup case leaves the research attempt `queued`.

The sealed database is renamed and left with no sessions. Each copy creates its own roles. Sharing the source's roles would put several live copies on a role whose connection limit is 5, and one continuation case holds several copies. The source's roles stay until the sealed database is dropped. `DROP OWNED` on them removes objects the lead created, and the copies then resume a lead that does not regroup.

The protected-host peer wait and the no-receipt reap budget are task 2. Splitting `lot-groups` and `stage-briefs` is task 3, and duration-balanced shards are task 4. A split does not remove the repeated lead. The clone does that. The 64-version preparation, the large question-figure previews and the 16 fresh-batch-start orders stay as they are.
