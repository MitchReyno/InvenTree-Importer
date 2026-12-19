# Switching an effects deployment

**Purpose** — Move a retained target to the /3 writer without opening a second write path.

**Include** — Gate ownership, activation order, interrupted publication, development state and read-only verification of earlier runs.

**Exclude** — Follow [target designation](ARCHITECTURE.md#designated-targets) for real servers and [effect rules](effects.md) for plan capabilities.

## Effects cutover and read-only verification

A target keeps one earlier deployment and may gain one `/3` deployment (migration `0065` replaces the per-target and per-origin uniqueness with one of each).
An origin still serves one target: a trigger refuses a deployment of either build on an origin another target's deployment uses (`deployment_origin_bound_to_another_target`), recording each listener's target in `executor_origin_target`, whose primary key also catches a concurrent insert its snapshot can't see.
Owned deployments use one spelling of the loopback, `http://127.0.0.1:<port>`, or `http://127.0.0.1` for port 80, as a URL origin spells it, so `[::1]` or `localhost` can't name the same listener as another origin: the trigger refuses other spellings (`deployment_origin_not_canonical`).
A deployment retained from before `0065` may still spell its origin another way; the trigger compares it by the listener it names (`executor_origin_listener`), without rewriting it, so a new deployment on that listener under another target is refused too.
A retained `[::1]` deployment still drains and verifies on its own runner: the runner configuration and the transport's owned-mutation check accept the literal `127.0.0.1` and `[::1]` loopbacks, and apply and read-only verification send only to the deployment row's exact origin (`requireRunProfile`), so a runner can't reach a canonical deployment through another spelling.
`cutover.service.ts` moves its writes in two trusted steps, neither of which writes the external activation; the rules the writer, approval and recovery share live in `cutover-policy.service.ts`, which doesn't depend on run authority:

1. **Fence** (`fenceEffectsCutover`, under the target lock): records the `/3` deployment as the target's cutover. It refuses a `/3` deployment whose origin names another listener than the target's earlier deployments (`cutover_inventory_mismatch`): a cutover keeps the target's inventory.
   A retained alias such as `[::1]` counts as its port's listener; the activation command below asks the operator to confirm that both spellings reach one inventory.
   From then on reservation refuses an earlier-build plan with `earlier_build_fenced`; an approval that already committed still replays.
   Until the switch, a `/3` plan for a target that also has an earlier deployment is refused at reservation (`cutover_not_switched`, the writer's own rule in `cutoverWriterRefusal`), and Review and preparation configured with that `/3` deployment report `effects_cutover_pending`.
   Earlier runs keep their own runner, so retained commands still settle with their approved bytes and recovery authority.
2. **Switch** (`switchEffectsDeployment`, wrapped by `review/cutover.service.ts`'s `switchManualEffectsDeployment` with the manual dispatch reader): under the target lock it refuses, naming each blocker, while an earlier run is queued, has a running dispatch or a queued one that selects more than verification, still offers a write (`resume_effect`, `repair_attachment` or a stock resume), or is uncertain about an effect with several attributed records or in a way whose verification would then offer a pending write (which the fence would refuse), including an untouched attachment behind a single-record unknown stock create; and while the host writer claim exists in the target's claim directory, which lasts until the supervisor has reaped its child, or the switch can't see that directory as the bound real path holding an activation (`claim_location_unavailable`), since an unmounted gate is not an empty one.
   The claim location is a path, not a physical directory: the earlier runner, the upgrade step and the process running the switch must all see the same gate volume there, which deployment owns (another volume mounted at that path would show no claim while a writer still held one).
   The caller passes no directory. Migration `0065` records the deployments that predate it (`executor_retained_deployment`), refusing to run while two targets share a listener (`retained_listener_shared_by_targets`).
   While a target has a retained deployment, no writer of it binds a claim location by writing, since an older child may hold a claim in a gate nobody recorded: until one is bound it refuses (`claim_location_unbound`), and so does the switch.
   The trusted bind (`review/cutover.service.ts`'s `bindManualClaimLocation`, over `cutover-bind.service.ts`; development setup runs it for its own retained runner) takes the gate from a retained deployment's own runner configuration, or that of a deployment whose target has no retained deployment (which otherwise binds by its first write), refusing any other deployment's runner (`earlier_runner_configuration_mismatch`).
   The gate must hold that deployment's own activation and the witness of each create the earlier writer may have sent, including one with no result yet (`earlier_gate_witness_missing`), so a copied activation elsewhere isn't taken for it.
   Its whole journal must also pass the writer's reconciliation. Nothing in the journal tells a copied gate from the one an earlier child still writes from, even before its next intent, so the first bind needs the operator's confirmation that the earlier writer has exited (`earlier_writer_exit_unconfirmed`), which a writer claim held in the named gate refutes (`earlier_writer_still_claimed`); once bound, binding the same gate again needs no confirmation and any other is refused.
   Development setup confirms only when its own gate holds no claim, with its runner stopped; a packaged installation runs the same step through `operations/retained-apply.service.ts` (the `apply-upgrade` Compose profile), which also refreshes the runner and apply grants.
   The earlier binary itself can't be kept from restarting against another gate, so its runner must keep its retained configuration.
   The bind reads the gate and never writes it. That check is direct, not the projected run state. An earlier run that nothing can settle is retired in `executor_run_retirement`: an unknown with no attributed record (`unattributable_unknown`), with any write behind it, which can never resume, or a stock or media plan's stock create left unknown, which has no verifier (`unverifiable_unknown`).
   Its journal and source history stay and keep blocking the lot. A run that offers only verification doesn't block. The switch reads the target's manual dispatches under a share lock, so it waits for a runner moving one to running and then sees it; a runner of the earlier deployment that reaches a queued verification after the switch runs it read-only in process, as a verify-only runner does.

After the switch, trusted provisioning replaces `activation.json` in the same gate directory with the `/3` deployment's.
The writer then needs both keys: `ExternalGate.check` also calls `requireCutoverWriter`. While a target has deployments of two builds, only one of them writes: the earlier build until the switch is recorded, and the cutover's `/3` deployment only after it, even with a matching activation and with no cutover recorded at all.
A target with a single deployment needs no cutover. Selecting a write recovery for an earlier run is refused once the switch is recorded.

The host claim of both builds lives in one directory per target. `executor_target_claim` (migration `0065`) records the real path of the first gate a writer passes for a target with no retained deployment, once the whole gate validates and before its first request, or the gate the trusted bind names for a retained one; `ExternalGate.check` refuses any later writer, of either build, whose gate is elsewhere (`writer_claim_location_mismatch`), and the switch checks the claim there.
Two independently provisioned gate directories therefore can't hold two claims for one target, and a wrong path can't hide the earlier writer's claim from the switch.

`verification-entry.service.ts`'s `verifyEarlierRun` serves an earlier effects run's `verify_effect` and `verify_attachment`, and a retained media run's `verify_attachment`, after the switch.
A media run's stock is never re-run there; the run settles as the write path settles it. It keeps the run's build, approval and journal and, before any intent or request, refuses a profile whose origin, target or context is not the run's retained deployment's (`apply_profile_mismatch`, the write path's own check).
An effect is checked against the body journalled in its own create intent, whose digest must hold and which must carry the approved plan's values and name the plan's prior record or the one this run's own create was attributed to (`effects-sent-body.service.ts`, else `verification_binding_unavailable`), not against what could be created now; verification never opens the upload store.
It journals each read intent before sending, and holds no host claim, advisory connection or activation. Its transport (`readOnlyTransport`) keeps only an allow-list of reads, including the `/4` own-key scan, and refuses every other method, so a send added to the transport later refuses there too; it has no witness to write, so it cannot dispatch a mutation.
A runner configured with `verifyOnly: true` for the earlier deployment refuses to start until the target has switched (`verification_only_runner_not_switched`, which the entry point also enforces), then runs verification dispatches in process and marks any other dispatch interrupted (`verification_only_runner`).

### Activating the `/3` deployment

`operations/effects-activation.service.ts`'s `activateEffectsDeployment` is the trusted command over these seams, run as `pnpm apply:activate-effects` from the workspace root or the intake server (`effects-activation-main.ts`, with `INTAKE_OP_DATABASE_URL`).
It takes the earlier runner's own configuration, the operator, and optionally a provisioned configuration directory (`--config-dir`; by default the one holding the earlier runner's configuration).
Its design rule: everything that can fail on its own happens before the fence, so the irreversible switch is followed only by the publication it checked.
One invocation runs per target: it holds a session advisory lock keyed on the target from its first database read through publication, so a second refuses (`effects_activation_in_progress`) and a crashed one releases it.
The same session also holds a random key of its own; advisory locks are per database, so the runner's, apply and scheduler URLs' sessions finding that exact key taken proves they reach the database being switched (`effects_runner_database_mismatch` otherwise, as for a restore of the same data elsewhere).
Each login must also hold its purpose's runtime grants: for the runner and apply, everything provisioning grants them, read from the same grant plan (`manualGrantPlan` in `review/grants.ts`, over `executorGrantPlan` and `projectionGrantPlan`, applied by `db/grant-plan.ts`), so a grant added to provisioning is checked too; for the scheduler, CREATE on the database before its first start creates its DBOS schema, and afterwards what DBOS grants a non-owner there (USAGE on the schema, read and write on every table, its sequences and functions), plus CREATE on the schema while DBOS's version table (`dbos_migrations`) is missing, since DBOS then migrates it from the start, so a login copied into another role's field is refused (`effects_runner_role_mismatch`).
Each login must also be a runtime role, named as provisioning names one (`intake_…`), and none may be a superuser, able to create roles or databases, or a member of the owner of the database, the public schema or any public relation; the runner and apply logins must differ (`effects_runner_role_refused`).
A maintenance login copied into a runtime field would otherwise pass every grant check. In order:

1. **Checks.**
   - The runner is an owned fake's `owned-fake-effects/1` or `/2` writer whose configuration describes its deployment row, on the target's current context.
   - The `/3` origin names the earlier deployment's listener (by default its canonical `http://127.0.0.1:<port>` spelling; otherwise `cutover_inventory_mismatch`).
     When the earlier origin spells it another way the operator retypes that origin (`effects_inventory_unconfirmed`), since two processes could answer the two spellings.
   - The gate as configured passes the writer's own rule for its root, a private directory not reached through a final symlink (`requireGateRoot` in `ownership.service.ts`).
   - The target has a bound claim location (`claim_location_unbound` otherwise): the command never binds one, since a binding it made could name a copy while the earlier writer drains elsewhere.
     The trusted bind (above) or the earlier writer's first apply makes it. The gate's real path must be that location.
   - The gate holds the earlier deployment's activation (or the `/3` one, or an interrupted publication's aside, on a rerun) and the witness of every create the earlier writer sent.
     Its whole journal passes the writer's own reconciliation (`reconcileWitnesses` in `ownership.service.ts`, which the writer and the bind share): private files, each naming a create intent this database keeps, with its digests.
     Any of these failing is `effects_gate_volume_mismatch`.
   - The gate and its `witnesses/` are writable and searchable, for publication's rename and link, the writer's claim and each witness written before its send (`effects_gate_not_writable`).
   - The configuration directory exists and lies outside every gate: this runner's, every claim location registered for any target, and any directory holding an `activation.json` or `witnesses` entry, itself or above.
     Comparisons ignore case and Unicode normalisation, since a volume may do either (`effects_runner_configuration_directory_refused`).
     The writer reads any file in `witnesses/` as a witness.
2. **Configurations.** The `/3` writer's and the earlier runner's verify-only configurations are written into that directory as `runner-effects-3-<id>.json` and `runner-verify-<id>.json`, named for the `/3` deployment so two targets never share a file.
   Both exact serialisations first pass the runner's own parse and size limit (`parseRunnerConfig`; `effects_runner_configuration_invalid`), so the runner can read what is written.
   Each is synced in a temporary file and linked into place. A directory the write fails in fails here (`effects_runner_configuration_unwritable`), and the other file is removed.
   A file already there must pass the runner's own reader and hold the same configuration (`effects_runner_configuration_conflict`).
3. **Fence.** The `/3` deployment and the fence are inserted in one transaction. If that fails, the configurations just written are removed, since their deployment now never exists.
4. **Switch.** The switch is given the gate it will publish to. Under the target lock, before recording the switch or any retirement, it refuses if the claim location names another (`claim_location_changed`), and, after its dispatch and host-claim checks, reconciles that gate's journal again (`claim_location_witnesses_refused`), since an earlier writer may have drained since the checks and left a witness the next writer would refuse.
5. **Publication.** `activation.json` is replaced in the same gate directory only if it still holds the exact enabled earlier activation (`effects_gate_activation_changed` otherwise, so an operator's disable stands).
   - There is no gate lock, so publication moves the file aside by rename to a name tied to the `/3` deployment, checks it there, and links the `/3` activation into place.
     The link fails if anything was written at the path meanwhile. The gate is briefly without an activation, which writers refuse.
     A rerun after an interruption there finds that aside and finishes.
   - `publicationStep` lists every state of the activation and that aside with the step taken from it, and publication moves one step at a time. No failure removes the aside: it goes only once the activation in place makes it redundant.
   - It publishes to the gate's real path checked before the switch, and refuses (`effects_gate_volume_mismatch`) if the configured gate no longer resolves there or the claim location names another.

A switch still blocked by earlier work fails with its blockers and leaves the fence and the configurations; the fence keeps earlier approvals out while they drain.
Running the command again continues with the recorded `/3` deployment and finds its configurations. Once everything is in place, a rerun reports `already_active` and changes nothing.
The result names both configuration paths. Restarting the runners from them is the operator's step.

The gate is bound by path, so a complete copy of the gate mounted at the bound path, witnesses included, passes these checks and would receive the `/3` activation while the real gate keeps the earlier one.
Keeping one volume at that path remains the deployment's constraint. The command checks each path once and acts on it later, so another process that replaces a configuration directory's ancestor with a symlink in between can redirect a write; directory-handle-relative publication would close that gap (#679).
Publication needs hard links in the gate's filesystem, which the writability check doesn't prove (#681). The dev migration binds a fresh state's gate before the command's database identity check, so a pool reaching a restored copy of an unbound dev database gets the binding (#680).
The runtime grant checks name `public` relations, so a login whose `search_path` omits `public` passes and the runners then fail (#682).
For a `dbos` schema without its version table, CREATE on the schema is accepted, but DBOS's first migration needs CREATE on the database (#683).

`dev/effects-migration.ts`'s `migrateDevEffects` moves `pnpm dev`'s owned fake from `owned-fake-effects/1` to `/3` through the same command, gated the same way. In order:

1. It refuses unless the dev state's directory is writable, since the state is replaced there after the switch (`development_state_unwritable`).
2. It binds a fresh state's gate through the trusted bind. Setup created that gate, and the migration runs with the runner stopped.
3. It runs the command with the configurations in `retained/`.
4. It writes the dev state in one replacement. The state keeps its own `retained/` spellings, checked to resolve to the files the command wrote, and only a state `dev/state.ts`'s reader accepts (`parseDevState`) replaces it.

Development setup runs the migration after admission on a fake switch launch. Packaged deployments run the activation command after stopping the earlier children. Both then start the stage writer alongside the earlier verify-only runner.

Attachment journal/state/recovery reads and writes use explicit driver mappings, preserving nullable left joins, exact cancellation strings, Buffer receipts and response-size bigints.
A shared cancellation-version reader performs the same one aggregate at each original call site. The two internal attachment readers accept the actual Pool/PoolClient types their existing callers already supply; no public command or transaction authority changes.
Dedicated writer-session ownership and its query-only deployment check are unchanged.
