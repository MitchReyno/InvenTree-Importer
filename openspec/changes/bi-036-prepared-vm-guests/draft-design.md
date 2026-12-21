# Draft design (not reviewed)

Moved unchanged from `bi-038-faster-vm-agent-turns` on 2026-12-08, as it stood after that plan's fifth review round. It is a starting point, not an agreed plan. See [README.md](README.md) for the open findings it must resolve.

## The coordinator keeps one prepared connection per tool route

Mitch chose this owner on 2026-12-08, after three plan review rounds on a relay-owned design kept finding cases where the relay's view of a prepared guest disagreed with the VM's or the coordinator's. Here the coordinator, which already owns lane offers, idle connections, claims, deadlines and capacity, owns the prepared guest too. The relay and the guest launcher don't change.

**Shape.**

- **Asking for a guest ahead of demand.** For each tool route (`claude:tools`, `codex:tools`), the coordinator asks one of the route's lane offers for a guest without a waiter, when all of these hold:
  - the route has an open offer;
  - the route has no prepared connection, starting or idle;
  - nothing holds the route back: the failed-start hold, a prepare backoff, the teardown wait after a prepared connection closed, or the bridge closing;
  - the VM's reported memory fits ("Capacity and memory").
- **What happens next.** The relay starts the guest as it does today and opens its next offer. The guest connects, greets and is admitted into the idle pool, marked *prepared*.
- **Nothing changes for turns.** A turn takes an idle connection exactly as today (`idlePeer`), so a prepared one serves the next turn of its route. Once taken it is an ordinary turn connection, inside the turn's session slot.
- **Probes don't take it.** A terminal probe skips the prepared connection and gets a guest as today. A probe's memory is outside the session slots today; leaving prepared connections out of probes keeps that unchanged, instead of letting a probe consume a reserved set while the route prepares another.
- **Replenishing.** When the prepared connection is taken or closes, the coordinator prepares again on the next poll, subject to the same conditions.
- **Plain routes** (`none:plain`, subscription-only plain relays) are never prepared.

**What changes in the coordinator.**

| Piece                                        | Today                                                                                 | With prepared connections                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LaneOffers`                                 | Starts a guest only while a route's waiters outnumber its starting guests.            | New `prepare(route)`: takes an offer for a guest with no waiter, recorded as the route's *prepared start*. A prepared start counts as a starting guest, so a turn arriving while it starts waits for it instead of starting another. A waiter leaving (`wait()`'s release) never stops the prepared start. A prepared start that closes before admission still sets the existing failed-start hold, and also starts a 5-minute prepare backoff for its route, so a broken route can't keep imposing holds. |
| Idle pool                                    | A guest started for a waiter that has gone is closed after 30 s (`closeIfUnclaimed`). | A prepared connection is exempt from that close. Instead it is closed when it has been idle for 10 minutes, after which the route is prepared again.                                                                                                                                                                                                                                                                                                                                                       |
| After a prepared connection closes unclaimed | Nothing.                                                                              | The route is *draining*: it isn't prepared again until the relay's teardown bound (90 s: `GUEST_EXIT_MS` 60 s, then `GUEST_REMOVE_MS` 10 s, plus a margin) has passed. By then the relay has either seen the launcher exit or run its overdue removal, so the old set and a new one never both count against the route's share of the reserve. A turn of that route that finds no offer while it drains is requeued, never failed as `agent_vm_unavailable` (see below).                                   |
| Polling                                      | Waiters call `demand` every 100 ms.                                                   | A 1 s bridge timer, and every new offer, call `prepareRoutes()`.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Connection limits                            | `MAX_TURN_PEERS` (16) bounds turn connections.                                        | Unchanged. A prepared guest uses one of its relay's lanes, so two relays of at most 8 lanes still fit.                                                                                                                                                                                                                                                                                                                                                                                                     |
| Capacity                                     | `turnCapacity()` from the reported memory.                                            | Unchanged formula. `ALWAYS_ON_MIB` grows by a reserve for the prepared connections (below).                                                                                                                                                                                                                                                                                                                                                                                                                |

**Readiness and validators.**

- **Why there is no separate signal.** The greeting is the readiness signal. A guest greets only after its supervisor is up and, on the tool route, after `tool-turn.sh` has seen the worker's socket.
- **Warming first.** The worker calls a new `warmContracts(names)` before it listens, and the supervisor calls it before it greets. So an admitted prepared connection has its validators compiled.
- **On a cold start** the compile moves earlier but costs the same.

**Authority.**

- **What it holds.** A prepared connection is an admitted guest waiting for a command: TLS with the pairing identity, plus its route's mounts.
- **What it doesn't hold.** The Claude token is read after the manifest arrives, Codex takes its lock when the app-server starts, and the turn's web policy is written after the claim. So it holds no credential or policy.
- **Compared with today.** This is the authority a guest started for a waiter already has for up to 30 s while idle. The change is the duration: up to 10 minutes instead of 30 s. Mitch accepted that trade with this option.

**Generation.**

- **The problem.** `pnpm vm:setup` can retag the runner or replace the browser seccomp profile while `pnpm dev`'s relays run. It doesn't restart them; it tells the developer to restart `pnpm dev`. A prepared guest started before the refresh would otherwise carry the old image and profile into a turn taken after it.
- **The stamp.** Whenever `vm:setup` changes the runner or the profile, it writes a new generation stamp: first to a file in the VM, then to a host file under the VM's state directory. Its path reaches the worker as `INTAKE_VM_GENERATION_FILE`, through `tooling/dev/environment.cjs`. Writing the VM first means a guest started after the host stamp changes always has the new image and profile.
- **The check.** When the coordinator asks for a prepared guest, it records the host stamp it read just before. When a turn would take that prepared connection, the coordinator reads the stamp again. If it differs, the coordinator closes the prepared connection (the route then drains) and the turn gets a guest as if none were prepared.
- **Safe in both directions.** A refresh landing between the recorded read and the guest's start makes a new guest look stale. It is closed needlessly, which is safe.
- **No stamp, no preparing.** With no stamp file, the coordinator prepares nothing.
- **Cold guests.** The relay passes the runner tag, so a guest started cold after a retag already gets the new image. That is today's behaviour and is unchanged.

**Capacity and memory.**

- **Two at most.** The coordinator prepares at most one connection per tool route, so two VM-wide, and it counts them itself.
- **The reserve.** The always-on allowance grows by a reserve covering one set per tool route, at that set's measured peak RSS during start-up (its idle RSS is lower), plus a margin. Each route's share covers either its prepared set or, while the route drains, the old set being removed; the draining wait keeps the two from overlapping. A turn's set is inside the turn's slot, and probes are unchanged.
- **Only while on.** The reserve is added only while prepared guests are on. With `INTAKE_VM_PREPARED_GUESTS=0`, `turnCapacity()` uses today's `ALWAYS_ON_MIB`, so rollback restores today's capacity.
- **The memory condition.** A route is prepared only when the reported `MemTotal` covers the grown allowance plus one turn's ceilings. With no report yet (`vmMemory` undefined), nothing is prepared.
- **The 4 GiB target.** It is checked against the `MemTotal` a 4 GiB Lima VM actually reports, not 4096 MiB. If the reserve would drop that VM below 3 turns, PR-3 stops and the plan is amended.

**Off switch.** `INTAKE_VM_PREPARED_GUESTS=0`, read by the session worker that runs the coordinator, makes the coordinator prepare nothing: exactly today's behaviour. `tooling/dev/environment.cjs` passes it to the worker. `pnpm dev` leaves it on.

**Alternatives rejected.**

- **Relay-owned prepared guests (the earlier design in this plan).** The relay held its own state for each guest (preparing, ready, removing), with a VM sweep and a start line. Three review rounds found the relay, launcher and sweep each holding part of a run's state: lanes at capacity 1, the coordinator's real deadline, lost removal acknowledgements, undispatched claims, and memory held by guests being removed. The coordinator already owns each of these.
- **A run ledger in the VM.** It would fix the relay design's root cause, but add a persisted store, and it still can't see the coordinator's deadline.
- **No prepared guests, with parallel container start.** It saves less, because container and Node start stay on the turn's path.
- **Several prepared connections per route.** They cost memory with the startup gate starting one turn at a time. Concurrent bursts beyond the first turn start cold, as today.

## State, authority and failure behavior

### Prepared connection state (coordinator process memory, not persisted)

| Field                                  | Meaning                                                                                            | Set by                                                                                                                  | Cleared by                                                                                                                          | Read by                                                                              | Invariant                                                                                                                                  |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `LaneOffers` prepared start, per route | The offer the coordinator asked for a guest with no waiter, until its guest is admitted or closes. | `prepare(route)`                                                                                                        | Admission, when it becomes the prepared connection; close before admission (→ failed-start hold and prepare backoff); bridge close. | `next()` (counts as starting); `wait()` release (never stops it); `prepareRoutes()`. | At most one per route, and only for a tool route.                                                                                          |
| Prepared connection, per route         | The admitted idle connection started by the prepared start.                                        | Admission of the prepared start's peer.                                                                                 | A turn or probe taking it from `idle`; its close; the 10-minute idle close.                                                         | `prepareRoutes()`; the idle close; the coordinator's logs.                           | At most one per route. Starting plus admitted prepared guests number at most one per route. It is never closed by the 30 s unclaimed rule. |
| Prepare backoff until, per route       | No prepared start for the route before this time.                                                  | A prepared start closing before admission (+5 min); a prepared connection closing unclaimed (+90 s, the draining wait). | Time.                                                                                                                               | `prepareRoutes()`; `noConnection`'s classification.                                  | No prepared start during it. While draining, a turn of that route that finds no offer is requeued.                                         |
| Generation stamp, per prepared start   | The host stamp read just before the prepared start was asked for.                                  | `prepare(route)`.                                                                                                       | With the prepared start or connection.                                                                                              | The claim of a prepared connection, which re-reads the host stamp.                   | A prepared connection is used only when its recorded stamp equals a fresh read.                                                            |
| `vmMemory` (existing)                  | The latest reported `MemTotal`.                                                                    | A turn greeting.                                                                                                        | —                                                                                                                                   | `vmTurnCapacity`, `prepareRoutes()`.                                                 | No prepared start without a report, or when the memory condition fails.                                                                    |

Nothing is persisted. A coordinator restart forgets the prepared state; the relays' guests lose their connections and are torn down as any guest is today.

**Authority.** A prepared connection holds the pairing session and its route's mounts. It holds no provider credential and no turn policy, because the Claude token is read after the manifest, Codex takes its lock at app-server start, and egress has no policy until the claim. It runs no provider. It is today's idle started guest, for longer.

**Failures.**

| Event                                                                               | Result                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prepared start closes before greeting                                               | Today's failed-start hold (30 s, all routes). That route then gets a 5-minute prepare backoff. Waiters are unaffected apart from the hold, as today.                                                                                                                 |
| A turn arrives while the prepared guest is still starting                           | It counts that start as its route's starting guest and waits for its greeting, within the turn's existing deadline. If the start fails, the turn's existing handling applies: requeue, or `agent_vm_unavailable` when no guest of the route greeted during its wait. |
| Prepared connection drops while idle                                                | Removed from the pool. The relay tears its guest down as for any closed guest. The route drains for 90 s.                                                                                                                                                            |
| 10 minutes idle                                                                     | The coordinator closes it; the same as above.                                                                                                                                                                                                                        |
| A turn takes it                                                                     | Today's claim path; its slot, removal proof and teardown are today's. The route is prepared again on the next poll.                                                                                                                                                  |
| A turn would take it, but the stamp has changed                                     | The coordinator closes it and the route drains. The turn waits for a guest as if none were prepared.                                                                                                                                                                 |
| A turn finds no offer while its route drains (relay capacity 1, or every lane busy) | The turn is requeued, as for busy connections, never failed as unavailable.                                                                                                                                                                                          |
| Teardown outlasts the relay's bound                                                 | The relay's overdue removal runs, as today for any guest; a removal that still fails is today's abandoned-guest case, not new to prepared guests.                                                                                                                    |
| Relay restarts or dies                                                              | Its connections close, so the prepared connection goes, then the same as above. Today's relay and launcher cleanup applies to its guest.                                                                                                                             |
| Bridge closes                                                                       | No prepared start after `lifetime` aborts; open connections close as today.                                                                                                                                                                                          |
| Memory report shrinks below the condition                                           | No new prepared start. An existing prepared connection stays until taken or closed, and is covered by the reserve.                                                                                                                                                   |

**Sequence test.** A seeded random sequence test drives `LaneOffers` and the prepare logic through these events, between any two:

- offers opening and closing;
- a prepared start greeting or failing;
- waiters arriving and leaving;
- a turn or probe taking an idle connection;
- an idle prepared connection closing;
- the idle timer and the end of a draining wait;
- a generation stamp change;
- a terminal probe looking for a connection;
- memory reports;
- bridge close.

After each event it checks the invariants in the table. It also checks that a waiter never loses the prepared start through `wait()`'s release, that no prepared start happens during a hold, backoff or drain, that a probe never takes a prepared connection, that a turn never takes one whose stamp is stale, and that a turn waiting while its route drains is requeued, not failed. It prints the seed and sequence on failure.

## Verification rows

| Outcome or risk                         | Check                                                                                                                                                                                                                                                                                                                                                                                                     | Boundary it establishes                                   |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Prepared start rules and invariants     | `LaneOffers` unit tests for the spec's scenarios, and the seeded sequence test above                                                                                                                                                                                                                                                                                                                      | Coordinator offer state.                                  |
| Prepared connections through the bridge | Bridge tests in `shared-vm-startup.test.ts` with the existing fake relay: an idle tool route gets one prepared connection, a plain route none, the off switch none. A turn takes the prepared connection and the route is prepared again. The 30 s unclaimed close skips it and the 10-minute close takes it. A failed prepared start causes the hold and the backoff. No memory report means no prepare. | Coordinator behaviour with real TLS framing, fake guests. |
| Capacity                                | `coordinator.turn-capacity.functional.test.ts` cases for the grown allowance at the real `MemTotal` of the 2 GiB and 4 GiB VM settings                                                                                                                                                                                                                                                                    | The allowance and the memory condition.                   |
| Validator warm-up                       | Contracts test that `warmContracts` compiles each name once and a later `validate` reuses it; a guest test that the supervisor greets only after warming                                                                                                                                                                                                                                                  | Cache path and greeting order.                            |
| Credential read after the manifest      | Existing native-turn credential tests, plus one case that changes the store after the worker starts but before its manifest                                                                                                                                                                                                                                                                               | Credential freshness on a long-idle guest.                |
| Memory under load                       | Manual VM evidence for PR-3: idle RSS of a prepared set per route; then the VM at its turn capacity, from its real `MemTotal`, with both routes' prepared connections replenishing and a terminal probe running, at the 2 GiB and 4 GiB settings, with no OOM kill                                                                                                                                        | Real VM.                                                  |
| Cleanup                                 | Manual VM run: a relay restart and a coordinator restart with prepared connections open, then `docker ps -a` showing no leftover turn containers once teardown has run                                                                                                                                                                                                                                    | Real Docker cleanup.                                      |

# Draft tasks (not reviewed)

Moved unchanged from `bi-038-faster-vm-agent-turns` tasks 3 and 4. Task, PR and section references point at that plan.

### 3. Validators warmed before the guest greets

- **PR delivery:** PR-3.

- **Outcome:** a guest compiles the contract validators it uses before it listens or greets, so a prepared connection, and any guest, reaches its turn with them compiled. A long-idle guest still reads its credential only after its manifest.

- **Scope and approach:**
  - Add `warmContracts(names)` to `@invimport/contracts`, using the existing compile-and-cache path.
  - `tool-worker.ts` calls it before it listens on its socket.
  - `guest-main.ts` calls it before it sends its greeting.
  - Each passes the names it validates.

- **Prerequisites:** task 2.

- **Acceptance:** design "The coordinator keeps one prepared connection per tool route" (readiness and validators); spec "Credential changed while prepared".

- **TDD approach.**
  - **RED**, each failing before the change:
    - **`warmContracts`:** compiles each name once, and a later `validate` reuses the validator.
    - **Greeting order:** the supervisor greets only after warming.
  - **Characterization** (passes today, and must keep passing): the credential store changes after the worker starts and before its manifest, and the turn uses the new token.

- **Verification:**
  - `pnpm --filter @invimport/contracts test`
  - `pnpm --filter @invimport/intake-server test`
  - `pnpm typecheck:intake`

- **Risks and decisions:** a warm-up that throws would stop a guest from greeting. `warmContracts` fails only on a faulty schema, which `validate` would also fail on.

- [ ] 3.1 Re-read the code guidelines. Check BI-022's open PRs for `guest-main.ts`, `tool-worker.ts` and `contracts/src/index.ts`, and record the result in `notes.md`.

- [ ] 3.2 RED: add the warm-up and greeting-order tests and record their failures. Add the credential-freshness characterization test and record that it passes.

- [ ] 3.3 GREEN: implement `warmContracts` and its calls.

- [ ] 3.4 Run the contracts and intake tests and typecheck.

### 4. Prepared connections in the coordinator

- **PR delivery:** PR-3.

- **Outcome:** for each tool route, the coordinator keeps one prepared guest connected and idle when the VM's memory allows, and replaces it after a turn takes it. A route whose prepared starts fail backs off. Prepared connections can be turned off with `INTAKE_VM_PREPARED_GUESTS=0`.

- **Scope and approach:**
  - **`lane-offers.ts`.** Add `prepare(route)` and the per-route prepared start, the prepare backoff and the teardown wait, following the design's state table. The existing `next()` and `wait()` keep their behaviour, except that they treat the prepared start as described.
  - **`coordinator.ts`.**
    - `prepareRoutes()` runs on a 1 s timer and on each new offer, for tool routes only.
    - Prepared connections are marked at admission and exempt from `closeIfUnclaimed`. They have a 10-minute idle close, and the 90 s draining wait after they close unclaimed.
    - Probes skip prepared connections in `idlePeer`.
    - The claim of a prepared connection re-reads the generation stamp and closes a stale one.
    - `noConnection` requeues a turn whose route is draining.
    - `turnCapacity()` adds the reserve only while prepared guests are on.
    - A route is prepared only if the memory condition holds.
    - Log the design's PR-3 events.
    - The option is read from `INTAKE_VM_PREPARED_GUESTS`.
  - **Memory reserve.** Raise `ALWAYS_ON_MIB` in `turn-capacity.ts` by the measured reserve.
  - **Settings.** `tooling/dev/environment.cjs` passes `INTAKE_VM_PREPARED_GUESTS` and `INTAKE_VM_GENERATION_FILE` to the worker, and `settings.cjs` validates them.
  - **Generation stamp.** `vm-provision.cjs` writes the stamp, VM file first and then the host file, whenever `ensureBrowserPolicy` changes the profile or the runner is loaded or retagged. `pnpm test:dev` covers the write order.
  - **Docs.** Update the agents architecture's lane and capacity paragraphs and the deployment README.

- **Prerequisites:** task 3.

- **Acceptance:** every scenario in the spec delta; the design's state table, failure table, and capacity and memory rules.

- **TDD approach.**
  - **RED.** Confirm each new case fails before the change:
    - **`LaneOffers` unit tests** for the spec's scenarios: prepared start; no second start while it starts; a leaving waiter doesn't stop it; backoff after a failed start; the draining wait after an unclaimed close.
    - **A seeded random sequence test** over the design's event list. After each event it checks the state table's invariants, and it prints the seed and sequence on failure.
    - **Bridge tests in `shared-vm-startup.test.ts`** with the existing fake relay, for the cases in the verification table.
    - **`coordinator.turn-capacity.functional.test.ts`** cases at the real `MemTotal` of the 2 GiB and 4 GiB settings, with prepared guests on and off.
    - **Bridge cases** for a probe skipping the prepared connection, a stale stamp closing it, and a capacity-1 relay's turn requeued while its route drains.
  - **GREEN.** The coordinator, offer and constant changes make them pass.
  - **Regressions.** Every bug the sequence test finds gets a hand-written regression.

- **Verification:**
  - `pnpm --filter @invimport/intake-server test`
  - `pnpm typecheck:intake`
  - `pnpm lint:readability`
  - `pnpm test:dev`
  - `guest-bundle-smoke.sh` on a rebuilt runner.
  - A live run through `pnpm dev` with prepared connections on and off, on both routes. The fake-Lima process tests (`concurrent-relay-turns.functional.test.ts`) run as regressions only.
  - **Manual VM evidence on the PR:**
    - peak RSS during start-up and idle RSS of a prepared set per route;
    - the VM at its turn capacity from its real `MemTotal`, with both routes replenishing and a terminal probe running, at 2 GiB and 4 GiB, with no OOM kill;
    - a relay restart and a coordinator restart with prepared connections open, then `docker ps -a` once teardown has run;
    - time from `vm_turn_acquiring` to `vm_turn_admitted` by turn ID, for several turns per route, before and after, prepared and cold;
    - a `vm:setup` profile refresh and a runner retag with a prepared connection idle, then a turn that runs on a fresh guest.

- **Risks and decisions:**
  - If the reserve would drop a 4 GiB VM below 3 turns at its reported `MemTotal`, stop before the coordinator work and amend the plan.
  - BI-022 PR-G2 also changes `coordinator.ts`; check its state before starting.

- [ ] 4.1 Re-read the code guidelines. Check BI-022's open PRs for `coordinator.ts`, `lane-offers.ts`, `turn-capacity.ts` and the agents architecture, and record the result in `notes.md`.

- [ ] 4.2 Measure the start-up peak and idle RSS of one prepared set per route in the VM, and the `MemTotal` of the 2 GiB and 4 GiB settings. Record them and the reserve in `notes.md`, and stop and amend the plan if the 4 GiB VM would fall below 3 turns.

- [ ] 4.3 RED: add the `LaneOffers` cases, the seeded sequence test, the bridge cases and the capacity cases, and record their failures.

- [ ] 4.4 GREEN: implement the prepared start, the prepare loop, the idle-close exemption and 10-minute close, the backoff and teardown wait, the memory condition, the events, the off switch and the allowance.
  - [ ] 4.4.1 Add a hand-written regression for each failure the sequence test found.

- [ ] 4.5 Pass the setting through `tooling/dev`, and update the agents architecture and deployment README.

- [ ] 4.6 Rebuild the runner. Run the smoke script, and do live runs through `pnpm dev` with prepared connections on and off; record the results.

- [ ] 4.7 Gather the manual VM evidence (memory under load, cleanup after relay and coordinator restarts, latency) and attach it to the PR.

- [ ] 4.8 Review PR-3 at its exact head until a round finds nothing blocking, then publish it.

- [ ] 4.9 CI green and PR-3 merged.
