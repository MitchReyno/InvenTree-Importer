# bi-036-prepared-vm-guests

Keep one prepared VM guest per tool route, so a turn takes a guest that is already started, connected and idle instead of waiting for its containers and Node to start. Every turn still gets containers of its own. This is BI-036. It was option 2 of [`bi-038-faster-vm-agent-turns`](../archive/2026-12-10-bi-038-faster-vm-agent-turns/), and was moved out on 2026-12-08 so prebuilt guest code could ship first.

Not planned yet. Plan it in full when it is picked up, starting from the timings `bi-038-faster-vm-agent-turns` measured on the real VM: the bundles in [PR-1 (#549)](https://github.com/MitchReyno/InvenTree-Importer/pull/549) and the import split in [PR-2 (#555)](https://github.com/MitchReyno/InvenTree-Importer/pull/555), each in its description's Evidence section. After both, a guest greets 0.4–1.2 s after `go` on plain routes and 0.8–2.1 s on tool routes, and a turn waits 2.8–5.8 s from acquiring a connection to admission. A prepared guest targets the first interval; how much of the second it saves has to be measured.

## Starting point

- [draft-design.md](draft-design.md): the design as it stood after five plan review rounds, with its state table, failure table, verification rows and draft tasks. Mitch chose its owner (option A): the coordinator owns the prepared guest as an idle connection. The idle guest holds its pairing session for up to 10 minutes, but no credential or turn policy.
- [draft-spec.md](draft-spec.md): the draft delta for `shared-vm-execution` ("Relays carry concurrent turns", "Relays start guests only on demand").
- [`bi-038-faster-vm-agent-turns/notes.md`](../archive/2026-12-10-bi-038-faster-vm-agent-turns/notes.md): the findings and fixes of plan review rounds 1–5.

## Open findings the plan must resolve

From plan review round 5 (GPT-6.2 Sol). None has been reviewed again since.

1. **Probes at relay capacity 1.** The prepared guest holds the only lane, and a recovery probe skips it, so the probe can't get a guest. Give recovery probes priority, or reserve a lane for them.
2. **Refresh races on the generation check.**
   - A claim can land between `vm:setup` replacing the image or profile and writing the new stamp.
   - A refresh can also land after the claim-time check, before the command is dispatched.
   - Eligibility isn't capped at the pairing certificate's expiry.
3. **Dead containers while idle.** `tool-turn.sh` checks the worker socket once and doesn't watch the worker or egress. If either dies while the supervisor waits, the next turn is dispatched to a broken set.
4. **Removal not confirmed.** The draining wait bounds the relay's removal attempt, not confirmed removal, and a coordinator restart forgets it. This is the same class every review round found. Use positive removal confirmation, such as the existing removal-receipt path, before reusing the reserve, or prepare nothing while cleanup is uncertain.

Also still to settle:

- **Sync order.** `bi-034-catch-version-skew-early` modifies "Relays start guests only on demand" too, so the two changes' sync order must be agreed.
- **Validator compile.** Whether to compile validators while idle or to generate Ajv standalone code.
- **Credential version at start.** If `bi-040-save-agent-settings-together` lands first, each turn mounts the credential version named in its lane start line, `go <version_id>`, which isn't known until the turn starts. A prepared guest must mount that version after `go`, or stay bound to the version in use when it started and be discarded when that changes.
