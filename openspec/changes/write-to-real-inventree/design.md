# Design assessment

## Context and grounding

This change widens a deliberately narrow boundary, so it is a substantial design.

The app's supervised executor already has the guarantees a real write needs:

- an immutable approval;
- a host claim and advisory writer connection;
- an external activation gate with witnesses;
- intent before every request;
- single sends with no retry or redirect;
- unknown outcomes kept unknown;
- recovery under the original run.

See `intake-server/src/execution/ARCHITECTURE.md` and spec `apply-execution`. None of that is fake-specific.

What is fake-specific is:

- **the gates**: transport, runner config, database checks, launcher and provisioning (proposal, "Current behavior and evidence");
- **three response assumptions**: the barcode echo, the stock attachment protocol, and one-object stock replies.

The design therefore keeps the executor's structure and changes four things:

- who may be written to;
- how a deployment for such a target is made;
- how stock is attributed;
- how replies are read.

The proposal's reuse assessment stands. The work extends the existing TypeScript transport and executor and adds no dependency. The Python CLI's barcode flow (`backend/src/invimport/inventree/stock.py`, `execution/stock_handlers.py`) is the model for attribution.

## Goals and constraints

- Write approved `/4` plans to the local development InvenTree and to an explicitly designated HTTPS server ([proposal](proposal.md); `inventory-target-protection` "Target writes only to owned or designated targets", "Designating a writable InvenTree").
- Keep every executor guarantee, and keep the web process read-only for every target.
- Leave retained `/1`–`/3` bytes, builds and runs untouched.
- Attribute real stock so that a lost link acknowledgement can be verified and a second round can't double stock (`apply-execution` "Apply real stock attribution").
- Never adopt a lost create, and never search by payload or name.
- Make the writer credential separate from the read credential, and keep it out of the database, logs and the browser.
- Make no live write to an external server without Mitch's go-ahead at the time.

## Decisions and alternatives

### D1. A designated target class beside the owned fake

**Decision:**

- Add the target profile `designated-inventree` and the transport profile kind of the same name.
- A designated profile may write only to the exact origin bound at designation:
  - `http://127.0.0.1:4320` for the local stack;
  - otherwise an HTTPS origin.
- A designated destination must equal the designated origin exactly (scheme, canonical host and port). Any other spelling, such as `localhost`, `[::1]` or `127.0.0.2`, is refused.
- For a designated profile, the protected set is compared by exact origin, not by the loopback grouping in `host()` (`transport.ts`), which maps every loopback address on any port to `127.0.0.1`. Under that grouping, any loopback entry (the app, the fake) would make `127.0.0.1:4320` protected and refuse every write.
- The protected set must be nonempty and must not contain the designated origin. The runner fills it with the app's and the fake's exact origins. When there are none, as on an external server's host, it uses a fixed non-loopback sentinel origin, as `tests/support/manual.ts` does.
- `owned-disposable` keeps its loopback rule unchanged.

**Rationale:**
- A separate kind keeps the owned-fake rules, tests and spec scenarios intact.
- It makes "may this profile write?" a single named decision in `requireOwnedMutationTarget`. That function gains a designated branch and a new name, `requireWritableTarget`.

**Rejected:**
- *Relax `owned-disposable` to allow any origin.* This erases the distinction that protects development and tests from reaching a real server.
- *Allow HTTP to non-loopback hosts.* The writer token would cross the network in clear.

**Accepted trade-offs:**
- A designated origin is trusted through the system's TLS roots, not pinned.
- The local stack's `127.0.0.1:4320` is a loopback address, so it now writes as a designated target rather than as an owned fake. Owned profiles keep the loopback grouping. Designated profiles use exact-origin comparison, so the two rules never mix.

### D2. Designation is an operator command that provisions the deployment

**Decision:**
- Add `pnpm apply:designate` (intake-server `src/operations/designate-main.ts`). It takes the target, origin, writer-token file, reader-token file and label. The reader token is the deployment's existing read credential, needed to show the writer is a different user.
- **Reads:** it makes only identity reads: `GET /api/` for the API version, and `GET /api/user/me/` and `GET /api/user/me/roles/` for the writer.
- **Checks:**
  - the version is in the capability manifest;
  - the writer differs from the read token's user;
  - the roles grant add and change on the InvenTree rulesets that cover parts and parameters (`part`), stock items (`stock`), stock locations (`stock_location`), and companies with their manufacturer and supplier parts (`purchase_order`), plus view on `part_category`. Attachments follow their parent's ruleset. Task 1 confirms these names and the reply shape on the local stack.
- **Before any write** it also refuses a target that is owned, already deployed or without a context; an origin another target uses; a gate that exists and holds anything but an empty `witnesses/`; and a gate path another target has claimed. A refused designation creates nothing, gate included.
- **Writes:** then it:
  1. in one transaction, marks the target designated and inserts the `executor_deployment` row, the `deployment_designation` row and the gate's real path as its claim location;
  2. creates the private gate directory and `witnesses/`, which grant nothing alone;
  3. publishes `activation.json` last, synced in a temporary file and hard-linked into place, so it is whole or absent.
- **Order:** a crash before `activation.json` leaves a deployment that can't write (the gate refuses a missing activation). Rerunning designation with the same origin, label, writer and gate finishes it; anything else is refused.
- **Launcher:** `pnpm dev` with the local stack writable calls the same module for `127.0.0.1:4320`.
- **External origins:** require `--confirm-origin` with the origin retyped.

**Rationale:**
- Provisioning exists only in test support today (`execution/ARCHITECTURE.md`, "Runtime never creates/enables deployment activation").
- A real target needs a reviewed operator path that checks the server before granting authority.

**Rejected:**
- *Reuse the test fixture from production code.* It skips server checks and lives under `tests/`.
- *Let the API create deployments on request.* The web process must never gain write authority.

### D3. `bench-effects-plan/4` with two capabilities on one build

**Decision:**
- Add plan `bench-effects-plan/4` and build `bench-effects/4`, with two capabilities and a manifest for each:
  - `owned-fake-effects/4` for the owned fake;
  - `inventree-effects/1` for designated servers.
- The `/4` scope is `/3`'s, plus three things:
  - stock creates send no `barcode`, and a `link_stock_barcode` operation follows each create (D4);
  - stock attachments are a `stock_attachment` effect through `/api/attachment/` (D6);
  - every create is decoded with the real reply rules (D5).
- `owned-fake-stock/1` and `owned-fake-media/1` are not extended. `remove-unused-legacy-code` may retire them.

**Rationale:**
- `decodeEffectsPlan` checks stock keys exactly (`effects-plan.ts`), so removing `barcode` from the create body and adding a step needs a new version.
- One build for both capabilities means the fake runs the same executor code a real server does. The manifest's `qualification` (`owned_fake_only` or `designated_server`) and the profile kind are what differ.

**Rejected:**
- *A separate `/4` per target class.* That means two codepaths, and fake tests would prove nothing about the real one.
- *Edit `/3` in place.* Retained `/3` approvals must keep their bytes.

### D4. Barcode attribution by scan, create, link and read-back

**Decision.** For each `/4` stock line, the executor runs these steps, each with its own committed intent and the existing witness for mutations:

| Step | Request | Confirmed when | Otherwise |
| --- | --- | --- | --- |
| 1. Pre-scan | `POST /api/barcode/ {barcode: key}` (a read: it changes no inventory record, and task 1 recorded no scan-history row) | HTTP 400 whose body has exactly `error` "No match found for barcode data", `plugin` "None", `barcode_data` and `barcode_hash`, and no model key | A 200 from `plugin` "InvenTreeBarcode" naming exactly one `stockitem` → `attribution_key_taken` (no create). Anything else, including any other plugin, another model key or a 5xx → `attribution_unreadable`, wait for recovery. |
| 2. Create | `POST /api/stock/` without `barcode` | One-element list whose sent fields match (D5) | Unknown, keeping trustworthy PKs. Blocks as today. |
| 3. Link | Read `GET /api/stock/<pk>/` and compare its `barcode_hash` with the MD5 of the run's key. Empty → `POST /api/barcode/link/ {barcode: key, stockitem: pk}`. Equal to the key's hash after this run sent a link → send nothing, go to step 4 (a lost link committed late). | Never by its reply | Any other hash with no link sent → `attribution_conflict`; the key's own hash with no link sent → `attribution_key_unlinked`; no link sent either way. Another hash after a sent link → stop with the link unknown: the earlier link may still commit and replace that barcode, so the next read-back decides (see "Link recovery"). Lost or error → go to step 4 anyway |
| 4. Read-back | Scan as step 1 | Names exactly `stockitem` = pk | No owner → link has no effect yet; offer the next step of "Link recovery" below. Another owner → `attribution_conflict`, no further write. Unreadable → link unknown, offer `verify_effect`. |

The key stays `bi1:<originalSourceKey>:<contributionKey>` (`plan.ts` `contributionBarcode`). It is unique per contribution, so a later round's line has its own key. Retrying the same operation after a proven-not-sent create finds its key still unowned.

**Why the item is read before a link.** Task 1 recorded that linking a new key to an item that already has one replaces its key and returns 200 (`sequence_link_replaces_key.json`). A link sent to the wrong item, or a resend after someone else keyed the item, would silently overwrite a barcode. The read before every link and resend refuses that case. InvenTree stores a barcode as the MD5 of its data, which the miss reply also returns, so the executor recognises its own key without another scan.

**Reply bodies.** A 400 for a taken key returns the item's fields as strings (`"pk": "5"`); only `error` is read from it. Scan history is off on the local stack (`BARCODE_STORE_RESULTS` false), so a scan stores nothing there. A server with history on stores one row per scan, which changes no inventory record.

**Rationale.** This is the CLI's proven flow. The scan is limited to the run's own exact key, so it can't become a payload search, and the `apply-execution` exception says so. Link responses are ignored because upstream returns 200 where the yaml says 201, and a plugin match can turn a link into a 400.

**Rejected:**
- *Put the key in `notes` or `batch`.* These aren't unique or indexed, and confirming would need a search. BI-043 also needs `batch` for the date code.
- *No attribution.* A lost link or second run then has no proof; Mitch chose the barcode link.
- *Delete our own stock on a key conflict, as legacy `add_stock` does.* The executor has no delete effect, and adding one is out of scope. A conflict is reported for the operator instead.

**Accepted trade-off:**
- A crash between steps 2 and 3 leaves real stock with no key, but with a retained PK. Recovery resumes the link for that PK; it is never a new create.
- **Resending a sent link.** The base rule allows resume only for requests proven not sent. A link whose reply was lost was sent, and the first request could still commit after the scan. `resend_link` is a narrow exception, added to "Apply original-run recovery", sent at most once per link and only when the item's `barcode_hash` is still empty (its own key's hash means the first link committed, and the step goes to the read-back). When it is offered is part of "Link recovery" below. It is limited to a request whose late commit is harmless:
  - If the first link commits before the resend, InvenTree refuses the resend as "Barcode matches existing item". The step then scans again and confirms when the key names this item.
  - If it commits after, it is refused the same way.
  
  Either way one key names one item. The recovery rule is written generally: a plan version may mark a request resendable only when a late commit of the first send leaves the same state as the resend. `/4` marks only the link; creates are never resendable.
- A lost step-2 response with no PK stays unknown. The stock may exist unattributed, and the Added view tells the operator what to inspect (`changes-commit` "Added").

**Link recovery.** Review rounds found link recoveries that left a link stuck: a resend offered without limit, a link offered only a verification that could never succeed, and a resend offered that apply would skip. The rule they broke is liveness: every unsettled `/4` link always offers a recovery that makes progress, by sending something new or reaching a settled state, and every settle is safe or has a recorded residual risk while an earlier link of this run may still land. The same rule holds for every `/4` effect with an attributed PK: an applied recovery always adds to the journal, and an attachment whose record was deleted settles rather than offering a verification that can't succeed (D6). One function (`effects/link-recovery.ts`, `linkRecovery`) decides the offer for an unknown link with one attributed item, from facts derived from the journal in insert order (the intent `sequence` column, migration 0073):

| Facts | Offered |
| --- | --- |
| A read-back newer than the latest sent link found no owner, no resend has been sent, no item read since that link stopped a resend, the stock line is attributed, and no other effect of the run is unknown | `resend_link` |
| The resend's item read was lost before its reply | `resend_link` stays offered; each try is a new item read, and the link is sent only after one that answers |
| A read-back newer than the latest sent link found no owner, and the one resend has been sent, the stock line is not attributed, or another effect is unknown | `settle_without_link` |
| An item read after the latest sent link stopped a resend, and a newer read-back found no owner | `settle_without_link` |
| Anything else: no read-back since the latest link or the stopping item read, or an unreadable one | `verify_effect` |

A resend counts as sent only when its link intent was not `proven_not_sent`; one that provably never reached InvenTree leaves the resend unused. An item read stops a resend when it shows another barcode or answers nothing provable (the item gone, or an unreadable reply); a read lost before its reply stops nothing. The stock line is attributed when it is confirmed with one PK. Every send of a link (first send, resume and resend) needs only that: `dependencyMet` in `effects-state.service.ts` answers it for a link, and `linkRecovery`, apply's link gate and Review's `dependencyUnconfirmed` all call it, so Review, recovery selection, the journal's guard and apply use one predicate and Review never offers a send that apply would skip. An inspection of the stock line doesn't withdraw the resend: someone using the lot changes its quantity (`missing_or_changed`), and an `unavailable` check says nothing about the item, while the resend's own item read already stops it when the item is gone or the read proves nothing. Review still offers the stock line's own verification beside the resend. The same holds for a link never sent: a lot whose quantity changed keeps returning `missing_or_changed`, so waiting on a matching inspection would leave an existing item unlinked for good. The link's own item read stops it instead: a read that says the item is gone (a 404 that isn't the unknown-route one) records `link_item_missing` on a link never sent, which settles it, and any other unprovable read leaves the resume offered, each try a new read. A stock attachment keeps the stricter rule (attributed, and the stock line's and link's latest inspections, if any, are not `missing_or_changed` or `unavailable`), through the same `dependencyMet`: its file describes the item as approved, so a lot found changed never gains a photo unseen. Nothing in the app releases it: once someone has used the lot, every verification of the stock line finds it `missing_or_changed` again, so the photo is never sent and the line settles `settled_incomplete` with the attachment unsent (Risks, "A stock photo held by a changed lot"). The journal admits one unknown effect per run (every create is refused while one exists, except the link's own resend), so "another effect is unknown" is not reachable; it settles rather than verifies, so even then the link cannot wait on a check, and the sequence test asserts at most one unknown. Review's offer, recovery selection, the journal's authorisation of the resend and apply's settle all call the same function on a fresh read.

`settle_without_link` is an operator recovery that sends no write. Apply first runs one fresh read-back scan, then reads the journal again and works `linkRecovery` out from it:

| The settle's scan | Result |
| --- | --- |
| Names the line's item (a lost link landed) | The link is confirmed, as by any read-back |
| Names another item | `attribution_conflict`, as by any read-back |
| Finds no owner, and the fresh read still offers the settle | `link_not_attributed`, recorded against this scan |
| Unreadable, or lost | Nothing is settled; the link stays unknown and offers `verify_effect` |

A settled link counts as settled and not attributed: the stock item stays confirmed with its PK, its stock attachments are never sent, and the run can settle as `settled_incomplete`. A lost link may still land after the settle's scan; see "Risks and open decisions".
### D5. Real reply decoding

**Decision.** Under `/4`:

- **Shape:** a stock create reply must be a one-element array (`POST /api/stock/` returns a list; `docs/InvenTree API.yaml` and the CLI's `api.py` comment).
- **Quantity:** compared as a decimal after canonicalising both sides, since the server returns a number.
- **Fields:** only fields the plan sent are compared; fields the server adds are ignored.
- **Verification:** the confirmation and `verify_effect` share one decoder per kind, so a create and its verification can't disagree.
- **Retained decoders:** `/1`–`/3` keep theirs.

**Rejected:**
- *Loosen the existing decoders for every version.* Retained fake runs would change meaning.

### D6. Stock attachments through the shared attachment endpoint

**Decision:**
- `/4` sends stock images as multipart `POST /api/attachment/` with `model_type=stockitem`, `model_id`, `comment` and the file. Confirmation reuses the Part attachment path: retained PK, metadata, and downloaded bytes against the approved digest (`attachments/part-attachment-*`).
- A lost upload with no PK stays unknown and is shown for inspection. The fake's `artifact/<key>` lookup has no real counterpart, so no lookup is offered.
- **A deleted record settles its upload.** When verifying a `/4` stock or Part attachment left unknown doesn't find it, apply reads the record it belongs to (`GET /api/stock/<pk>/` or `/api/part/<pk>/`, journalled as a verification). A 404 records `attachment_parent_missing`, which settles the upload as never attached: InvenTree deletes a record's attachments before the record (`InvenTreeAttachmentMixin.delete`), so none can remain, and nothing is sent. Any other answer, including an unreadable one, leaves the upload unknown with `verify_effect` still offered, since the server can answer later. Without this, an upload whose record was deleted offered only a verification that could never succeed. `/1`–`/3` are unchanged; `/4` datasheet fills, Part images and parameter fills run the `/3` stage-effects code and are left to #632 (Risks).
- **Server upload limit.** InvenTree 1.5.0 refuses any attachment or image over 10 MiB (10,485,760 bytes) with HTTP 400 "File size exceeds maximum upload limit of 10 MB" (task 1, `attachment_over_upload_limit.json`). The app's own attachment bound is 20 MiB. Under `/4`, preparation blocks any stock attachment, Part attachment, Part image, datasheet or new supplier's logo over 10 MiB with `attachment_exceeds_server_limit`, naming the file, rather than planning a send the server will refuse. A server configured with a larger limit still gets the 10 MiB bound; raising it is a later capability.

**Rejected:**
- *Keep `owned-fake-media/1` for `/4`.* Its endpoint doesn't exist in API 530.

### D7. Manifest-driven capability gating

**Decision:**
- `effectsAllowed` in `transport.ts` and the preparation checks in `review/selection.service.ts` and `stage-plan.service.ts` read the kinds a capability admits from its manifest, rather than listing capability names in each rule.
- A capability also records the profile kind allowed to hold it.
- Spec "Target effect capability gating" states the resulting table.

**Rationale:**
- BI-043 adds kinds. With this, it adds manifest rows and fake behaviour, not a third rewrite of every gate.

### D8. Cutover generalised from `/3` to "the target's next build"

**Decision:**
- `cutover-policy.service.ts` and migration `0065`'s partial unique indexes are keyed on `bench-effects/3`. Generalise them to an ordered build list, so a target holds one earlier deployment and one cutover deployment of the next build.
- **Fake targets:** `/3`→`/4` follows the same fence, switch and verify-only rules.
- **Designated targets:** these start on `/4`, and this change gives them no later build. The generalised cutover takes an ordered build list, so a later change can add one. BI-043 does this for `/5`, with a next-build designation step it owns and tests.
- **Origin checks:** the origin trigger keeps its loopback canonicalisation for owned deployments and adds an HTTPS canonical form for designated ones. One origin serves one target, as today.

### D9. Writer credential and identity

**Decision:**
- The writer token stays in the runner's private configuration file (mode 0600, `review/runner-config.ts`), as the fake's token does today.
- Designation records the writer's username and user ID in `deployment_designation`, never the token.
- Before its first mutation in a run, the runner reads `GET /api/user/me/` and refuses with `writer_identity_changed` on a mismatch.
- The local stack's existing `intake-writer` token (`tooling/inventree-dev/scripts/bootstrap.py`) is exported to the runner's config by the launcher, not to the API.

**Rejected:**
- *Store the writer token in the database credential store.* That store holds the web's read token, and keeping write authority out of the web process's reach is the point.

### D10. The fake follows InvenTree 1.5.0 for `/4`

**Decision:**
- `tests/fixtures/inventory-fake.ts` and its helpers gain a `/4` behaviour set, enabled when the fake is provisioned for `owned-fake-effects/4`:
  - stock create returns a one-element list with a numeric quantity, ignores `barcode`, and echoes `tags` without storing them;
  - `POST /api/barcode/`, `/link/` and `/unlink/` follow the recorded shapes: 200 on link and unlink; a miss is 400 with `plugin` "None"; a hit is 200 from `InvenTreeBarcode`; a taken key is 400 "Barcode matches existing item" with string-valued item fields; a link to a keyed item replaces its key;
  - `/api/attachment/` accepts `stockitem`, refuses dotted model names, and refuses files over 10 MiB with the recorded 400;
  - the API root reports 530;
  - `Authorization: Token` is required;
  - `GET /api/user/me/` and `/roles/` are served.
- Each behaviour carries a comment citing its task 1 fixture in `intake-server/tests/fixtures/inventree-1.5.0/`, or the yaml line or upstream file, per `AGENTS.md` testing rules.
- The `/1`–`/3` behaviour stays for retained-run tests.
- Fault injection (`fake_control`) gains link-lost, scan-unreadable and key-taken faults.

## State, authority and failure behavior

### Persisted state

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| `target.profile = 'designated-inventree'` | The target may gain a designated deployment | Designation (new value admitted by migration) | Never; a target's profile is immutable once a deployment exists | `checkDeployment`, source readers, readiness, header | The web transport stays `protected-read-only` whatever this says |
| `executor_deployment` row with build `bench-effects/4` and capability `owned-fake-effects/4` or `inventree-effects/1` | One writer authority for a target | Dev setup (fake) or designation | Never (immutable); disabling is by activation | Runner, reservation, cutover | One deployment per (target, build); one origin per target |
| `deployment_designation` (deployment, kind local or external, label, writer username and user ID, API version, designated_at) | Who and what was designated | Designation, same transaction as the deployment | Never (append-only) | Runner identity check, readiness `apply_target`, header sentence, Settings row | Exists exactly for designated deployments; holds no secret |
| `activation.json` with existing fields plus `targetClass` | External gate for the deployment | Designation, published whole and last | Operator disables (`enabled: false`) | `ExternalGate.check`, designation rerun | Must match the deployment row and designation exactly; never partial |
| `executor_target_claim` row for a designated target | The gate path every writer of the target must use | Designation, same transaction as the deployment (owned targets: first writer or trusted bind, unchanged) | Never (immutable) | `ExternalGate.check`, effects switch, designation rerun | One target per claim path (0069 trigger); the path holds no other deployment's activation |
| `executor_supported_operation.kind` gains `link_stock_barcode` and `stock_attachment` (migration 0072) | One `/4` link per stock line and one upload per stock attachment | Reservation, from the `/4` effect index | Never | Apply, recovery, Added view | A link depends on its stock create; an attachment on its create and link. Neither is sent until those are confirmed |
| `executor_supported_conflict.reason` gains `attribution_key_taken` and `attribution_conflict` (0072), `attribution_key_unlinked`, `link_not_attributed`, `attachment_parent_missing` and `link_item_missing` (0073) | The line or link stopped: another item owns the key, the item carries another barcode, the item carries the run's key though no link was sent, or the operator settled a stuck link; or the item of a link never sent, or an unknown `/4` attachment's record, is gone | Apply: `attribution_key_taken` on the stock operation from its pre-scan; `attribution_conflict` on the link from the read-back scan, or from the item read only while this run has sent no link for it; `attribution_key_unlinked` from the item read with no link sent; `link_not_attributed` by a `settle_without_link` recovery, against its own fresh read-back that found no owner; `attachment_parent_missing` on a stock or Part attachment left unknown, against the read of its record that answered 404 after a verification that didn't find it (D6); `link_item_missing` on a link never sent, against its item read that said the item is gone (D4) | Never (immutable, one per operation) | `supportedStates`, recovery selection (refuses), Added view | A key-taken line has no create intent. A link with a conflict counts as settled and not written only when no send of this run can still land (the read-back found the key on another item, or no link was ever sent), or when the operator settled it with `link_not_attributed`, whose late landing is the recorded residual risk. An item read that finds another barcode after a sent link records nothing and leaves the link unknown. An attachment with `attachment_parent_missing` counts as settled and not attached, and apply never sends it |
| Dev app state `app.json` v3 `writer` block (runner and apply role URLs, deployment ID, runner config path) | A writable local stack's designated runner | Dev setup on a writable local start, once, after designating the stack. The roles are named by the namespace's database (`localRoleName`), so a start that stopped before saving the block takes the same roles again with a fresh password. Setup does this under a per-namespace advisory lock and reads app.json again inside it, so two setups of one namespace never leave the block and `runner.json` with different passwords | Never by setup; a later read-only start leaves it and starts no runner | `pnpm dev` (`startsApplyRunner`, the API's `INTAKE_DEPLOYMENT_ID`), setup | Holds no token; names the target's one designated deployment, and the config path is `retained/runner.json` in the same state |
| Dev runner config `retained/runner.json` (mode 0600) | The designated local runner's configuration, holding the writer token | Dev setup on every writable local start, rewritten whole with the current token through a temporary `runner.json.<uuid>.tmp` | Dev setup on a read-only local start; it and every writable start also remove temporaries a stopped write left | The apply runner only | The only file outside the stack's own state with the writer token; never in app.json, the API's environment or logs |
| Key owner of a conflict | The item the key or barcode names | Not stored: read from the retained result of the conflict's own read intent | n/a | Added view | Always the PK in that read's retained reply |
| `attribution_unreadable` | The latest pre-scan of a stock line answered nothing provable | Not stored: derived from that line's latest retained scan result while it has no create intent | A later pre-scan that classifies | `supportedStates`, Added view | Only a stock line with no create; it offers `resume_effect` |
| `executor_supported_recovery.kind` gains `resend_link` (0072) and `settle_without_link` (0073) | One selected resend of a sent link, or the operator's settle of a link that can make no other progress | Recovery selection, only when `linkRecovery` offers that kind ("Link recovery") | Never | `supportedStates` (`linkFacts`), Review's offer, recovery selection, the journal's authorisation of the resend and apply's settle, which all call `linkRecovery` on a fresh read | At most one sent resend per link; a settle sends only its read-back scan; both only for a `link_stock_barcode` operation without a conflict; creates are never resendable |
| `executor_supported_intent.sequence` (0073) | Insert order of the run's journal intents | Each intent insert (identity column) | Never | `linkFacts` (latest sent link, latest item read, latest read-back), the receipt's link | Strictly increasing in insert order, so "newer than" never depends on clock time |
| Link facts (`linkFacts`) | Whether the one resend was sent, the latest sent link, an item read since it that stopped a resend (another barcode, or nothing provable), the stock line's key, and the latest read-back | Not stored: derived from intents, results and receipts in `sequence` order | n/a | `linkRecovery` | A resend link intent `proven_not_sent` does not count as sent |
| Dependency unconfirmed | A `/4` link whose stock line is not confirmed with one PK, or a stock attachment whose line or link is not, or whose latest inspection found it missing, changed or unreadable | Not stored: derived from the states of the step's plan dependencies | `dependencyMet` holds for each dependency | `supportedStates`, Review's offer, recovery selection, cutover; apply's link and attachment gates and `linkRecovery` share its rule (`dependencyMet`) | Such a step is never sent, so it offers no `resume_effect` and the cutover does not count it as a pending write. A stock attachment held by a line found `missing_or_changed` stays held, since a lot that was used keeps verifying as changed (D4) |

### Authority

- Only the runner holds a writable transport. The web, designation (identity reads only) and verify-only entry points hold read closures.
- Reservation refuses a plan whose capability the deployment doesn't hold, and refuses pre-`/4` plans for a designated deployment.

### Failure behavior

- **Unknown create:** no PK means unknown, and it blocks siblings and later rounds. A key scan is never offered to adopt it.
- **Link uncertain:** verified by scan. No owner means the link may be resent once under the original run (`resend_link`); a refusal of the resend is followed by a confirming scan. When the resend is spent, or another barcode stopped it, a read-back finding no owner offers `settle_without_link`, which keeps the stock and leaves it unlinked ("Link recovery").
- **Key taken before create:** no create; the line settles with the owner's PK named.
- **Writer identity changed:** refused before any mutation; the run stays queued.
- **Activation missing or disabled:** `apply_disabled`, as today.
- **Designated server unreachable mid-run:** the request in flight is unknown and the run stops, as today.

### Compatibility

- Retained plans and runs are unchanged.
- Readiness changes its `apply` literal to `separately-supervised` and adds `apply_target`. This is a contract change, so the frontend and the readiness contract change in the same PR.

## Verification strategy

| Outcome or risk | Check | Boundary established |
| --- | --- | --- |
| Gates refuse undesignated destinations; designated origin exact | Transport unit tests with protected controlled endpoints (zero forbidden sends), runner-config tests | Transport and runner policy |
| Designation checks and atomic provisioning | PG tests against the fake's identity endpoints: missing role, wrong version, same user, unconfirmed origin, crash before activation | Command and database |
| `/4` plan encode/decode, manifest gating | Contract and decoder tests; `/1`–`/3` byte-stability tests unchanged | Plan bytes |
| Attribution steps, each failure branch | PG tests against the `/4` fake with faults (lost create, lost link, key taken, unreadable scan), plus a seeded sequence test injecting cancel, crash and recovery between the four steps | Executor ordering and recovery |
| Real reply decoding | Decoder tests from recorded 1.5.0 reply shapes, captured in task 1 and committed as fixtures | Decoder |
| Fake matches InvenTree 1.5.0 | Task 1 records each endpoint's behaviour on the local stack; each fake behaviour cites it | Fake fidelity, for the endpoints listed only |
| Cutover `/3`→`/4` | Existing cutover tests parameterised over the build list | Cutover policy |
| Local qualification | A scripted end-to-end run (task 8) on a freshly seeded local stack: create, link, attach, Part image and gaps fill, then a crash between create and link and its recovery. Evidence on the PR. | Real server 1.5.0 behaviour on the paths exercised |
| External first run | Outside this change's tasks. Only with Mitch's go-ahead: one small batch to the designated server, recorded in `notes.md` | That server and token |
| UI labels | Frontend tests on the header menu, Settings row, Ready to add button and Added notes | Rendering |

The fake proves only the behaviours it models. The local run is the evidence for real-server claims, and only for the endpoints and version it exercised.

## Migration, rollout and recovery

**Migrations.** Three forward migrations, each taking the next free number (0069 or later) when its PR lands: task 3 (designation and widened checks), task 5 (`/4` operation kinds and result codes) and task 6 (generalised cutover indexes). The first covers:

- widens `target.profile` and the capability CHECK;
- adds `deployment_designation`;
- widens the `0065` origin trigger for designated HTTPS origins.

None needs a data rewrite.

Until task 6 generalises them, the `0065` partial indexes treat every build other than `bench-effects/3` as "earlier". A `/4` test deployment on a target that already holds a `/1` or `/2` deployment would collide, so task 5's tests provision `/4` on fresh targets. Grants follow `execution/grants.ts`, or BI-033's matrix if that has merged.

**Rollout:**
1. Ship `/4` and the conformant fake with `pnpm dev`'s mock still on `/3`.
2. Cut the mock over to `/4`.
3. Enable the writable local profile and run local qualification.
4. Document external designation.

An external designation happens only when Mitch asks for it.

**Rollback:**
- Disabling a deployment's activation stops its writes.
- Retained runs keep their journal and verification.
- A designation is never deleted. Its deployment can be disabled, and a new target designated instead.

**Retained effects:** real records created by a run are never deleted by the app. Recovery only verifies, resumes a proven-not-sent step, resends a link whose scan shows no owner, or reports a conflict.

## Risks and open decisions

- **Real-server details (recorded in task 1).** The local stack confirmed:
  - the scan reply shapes: a miss is 400 "No match found for barcode data"; a hit is 200 with `stockitem: {pk, api_url, instance}`;
  - the role names: `part`, `part_category`, `stock`, `stock_location`, `purchase_order`;
  - that a stock create echoes `tags` but never stores them, with or without `?tags=true`; a PATCH stores them, and only a read with `?tags=true` shows them. A Part create does store its tags;
  - that link and unlink return 200 where the yaml says 201, and a linked key is refused with 400 "Barcode matches existing item".
  
  Two findings changed the plan: a link replaces an existing key (D4 now reads the item first), and uploads are capped at 10 MiB (D6). `intake-server/tests/inventory/inventree-1.5.0-recordings.test.ts` holds the recorded facts.
- **Cross-tool duplicates.** The CLI (`invimport:` keys) and the app (`bi1:` keys) can both import the same physical stock. Mitigation: Match already shows existing stock for a Part before approval. A shared claim store is out of scope. The limit is listed here and in the plan PR body as a deferred limit, with no follow-up item yet.
- **Unattributed stock after a lost create.** Accepted (D4). The Added view names what to inspect.
- **Attachment downloads on the local stack.** D6 confirms a `/4` attachment by downloading its file and checking the bytes against the approved digest. Before task 7 the local stack ran gunicorn with no media proxy, so a download returned 302 to `/web`. Task 7 adds `inventree-proxy` (Caddy, following InvenTree 1.5.0's `contrib/container/Caddyfile`): it serves `/media/` after InvenTree's `/auth/` accepts the request. Recorded through it, any valid token, writer or reader, gets the uploaded bytes with `Content-Disposition: attachment`; no token or an unknown one gets 401. Adopting the proxy on a running stack recreates `inventree-server`, since the proxy takes over `127.0.0.1:4320`; task 8 qualifies attachment confirmation through it.
- **Upload deadline.** Five seconds held on the local stack: 1 MiB in 39 ms and 5 MiB in 54 ms, and nothing over 10 MiB is accepted. A remote server over a slow link may still need more. The external qualification measures it before any change.
- **CLI defects found in passing.** The dotted attachment `model_type` is confirmed and filed as #592. The `received` concern is dismissed: 1.5.0 declares `received` as a read-only number on order lines, which is how the CLI reads it.
- **A stock photo held by a changed lot.** A stock attachment waits for its stock line and link to pass any inspection (D4). Once someone uses the lot, a verification of the line finds it `missing_or_changed` and every later one does too, so nothing in the app sends the photo: the run settles `settled_incomplete` with the attachment unsent and offers no resume. The operator can add the photo in InvenTree by hand. Deferred limit, owned by task 8: its qualification decides whether an operator release ("attach anyway") is needed before external writes.
- **A `/4` stage effect whose Part was deleted.** A datasheet fill, Part image or parameter fill left unknown runs the merged `/3` stage-effects code, so once its Part is deleted it offers only a verification that can't succeed and the run stays `recovery_required`. It is the same defect as the `/3` Part attachment's, tracked as #632 (Priority Low); the change that fixes it can apply D6's parent read. Related: #632.
- **A barcode applied between the item read and the link.** InvenTree has no conditional link, so a label someone scans onto the created item after D4's item read and before the link arrives is replaced by the run's key, and the read-back then confirms the link. The window lasts from the item read to the link's arrival, like the `/3` re-read before a Part field update. Found by PR-D's sequence test (seed 14 of 80); accepted rather than prevented, and the test checks only that no link follows a read that showed another barcode. The same holds for a lost link that commits late: a barcode put on the item after its read-back found no owner is replaced when it lands. Until the operator settles the link, the run doesn't record it as unwritten. The resend's item read sees the barcode, sends nothing and leaves the link unknown, and verification confirms the link once it lands, so the Added view names the item to inspect. A lost link can also land after the scan that `settle_without_link` runs before recording the settle, so the window narrows to a landing after that scan: the run's key then reaches its own item, possibly replacing a label put on it meanwhile, while the journal says the item was not linked. The Added view says so and asks the operator to check the item's barcode in InvenTree; the sequence test allows the key on the item only after this settle. Deferred limit with no follow-up item: closing it needs a conditional link upstream.
- **External write authority.** Mitch decides when, and to which server.
