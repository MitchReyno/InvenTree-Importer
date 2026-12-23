# Change proposal

## Problem and intended outcome

Bench Intake can review, prepare and approve a batch, but its supervised executor can only apply the approved plan to the app's own fake inventory. To get stock into a real InvenTree today, the operator has to re-enter it by hand or write a separate import file for the Python CLI. The batch's approval, journal and recovery then don't cover the real write.

This change lets the app apply an approved plan to a real InvenTree server, with the same guarantees the executor gives the fake:

- one committed intent per request;
- at most one send;
- unknown outcomes stay unknown;
- recovery only under the original run.

The local development InvenTree becomes writable first and is the qualification target. A real external server becomes writable only after the operator designates it explicitly, and any live write to it still needs Mitch's go-ahead at the time.

Mitch chose this direction on 2026-12-11. The four decisions were:

1. extend the app's own TypeScript executor rather than hand plans to the Python CLI;
2. qualify on the local InvenTree, then allow a designated real server behind an opt-in;
3. attribute stock with a barcode link and read-back, as the CLI does;
4. leave category creation (BI-043) writing InvenTree only.

## Change identity and linked items

The canonical change name is `bi-042-write-to-real-inventree`. Every delivering branch and every commit or PR subject carries it, as in `feat(bi-042-write-to-real-inventree): link stock barcodes after create`.

This change delivers [BI-042](.openspec.yaml). [BI-043](../../bi-043-import-parity-with-cli/) (`bi-043-import-parity-with-cli`) builds on the plan version and capability manifest introduced here. `.openspec.yaml` owns current priority, size, prerequisites and status.

## Current behavior and evidence

Every layer refuses a real server today:

| Layer              | Refusal                                                                                                                                                                                                                      | Evidence                                                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport          | A mutation needs an `owned-disposable` profile, a nonempty protected set and a literal `127.0.0.1` or `[::1]` HTTP origin, else `mutation_target_refused`.                                                                   | `intake-server/src/inventory/transport.ts` `requireOwnedMutationTarget`; spec `inventory-target-protection` "Target writes only to owned disposable loopback targets" |
| Apply runner       | Any other profile is refused with `owned_fake_manual_runner_required`.                                                                                                                                                       | `intake-server/src/review/runner/runner-config.ts`; `runner-main.ts`                                                                                                  |
| Database           | `executor_deployment.capability` admits only `owned-fake-*`. `target.profile` admits only `protected-read-only` and `owned-disposable`. Migration `0065` refuses any deployment origin that isn't `http://127.0.0.1[:port]`. | `intake-server/migrations/0001_foundation.sql`, `0053_stage_effects.sql`, `0065_effects_cutover.sql`                                                                  |
| Executor authority | `checkDeployment` and the source readers require an `owned-disposable` target.                                                                                                                                               | `intake-server/src/execution/authority.service.ts`, `source.service.ts`, `effects/effects-source.service.ts`                                                          |
| Launcher           | A writable local or external target fails with `inventree_writes_not_supported`, and only the mock starts an apply runner.                                                                                                   | `tooling/dev/settings.cjs`, `tooling/dev/stack.cjs`; spec "Target development profiles"                                                                               |
| Provisioning       | Only the test fixture `intake-server/tests/support/manual.ts` creates a deployment row, gate and activation; `pnpm dev` uses it for the fake. No operator command provisions a writable deployment.                          | `intake-server/src/dev/setup.ts`; `operations/deployment-provision.service.ts` creates none                                                                           |
| Readiness          | Reports the literal `apply: separately-supervised-owned-fake-only`.                                                                                                                                                          | `contracts/src/live.ts`; `operations/readiness.ts`                                                                                                                    |

The executor's confirmation also depends on behaviour only the fake has:

- **The stock barcode echo.** The app sends `barcode: bi1:<source>:<contribution>` in the stock create body. `response.ts` and `effects-evidence.ts` confirm a create only when the reply echoes that barcode and the exact quantity string. InvenTree 1.5.0 (API 530, the version pinned for the local stack) has no writable `barcode` on stock, and returns the create as a one-element list. Every real stock create would therefore stay `unknown`, and `verify_effect` would report it as changed. `intake-server/src/execution/ARCHITECTURE.md` already says the barcode is qualified only against the fake.
- **The stock attachment protocol.** `owned-fake-media/1` posts to `/api/stock/attachment/` with `x-bench-*` headers and looks up lost uploads at `/api/stock/attachment/artifact/<key>/`. Neither exists in API 530, where stock attachments go to `/api/attachment/` with `model_type=stockitem`.
- **The fake's own shape.** `intake-server/tests/fixtures/inventory-fake.ts` answers stock creates with one object, reports API version 300, checks no `Authorization` header, and lists created parameters with `model_type: part` where seeded ones use `part.part`.

The Python CLI shows a real attribution path that works. Its durable `import-run`, like `import-stock`:

1. scans the import key with `POST /api/barcode/` before creating;
2. creates the stock;
3. links the key with `POST /api/barcode/link/` as a separate request;
4. reads ownership back with another scan, without trusting the link reply.

A lost create stays uncertain and is never replayed or matched by payload. See `backend/src/invimport/inventree/stock.py` (`_scan`, `link_barcode`) and `backend/src/invimport/execution/stock_handlers.py`. Spec `import-request-observation` "Import barcode lookup classification" counts only HTTP 400 "No match found for barcode data" as absence.

**Unverified:** no recorded run in this repository exercises InvenTree 1.5.0's stock, barcode and attachment endpoints from the app. The facts above come from `docs/InvenTree API.yaml` (version 530), the CLI's code and comments, and upstream InvenTree source (`plugin/base/barcodes/api.py`, `stock/serializers.py`, `common/filters.py`, checked 2026-12-11). Two known disagreements: the yaml says barcode link and unlink return 201, while upstream returns 200; and stock `tags` is a create field only under `?tags=true`. Task 1 confirms them against the local stack before the plan relies on them.

## Scope and non-goals

In scope:

- A writable target class beside the owned fake:

  - the repository's local development InvenTree (`http://127.0.0.1:4320`);
  - an explicitly designated external HTTPS server.

  Each gets its own deployment, activation and writer credential.
- An operator provisioning command that:
  - reads the server's API version and the writer token's roles;
  - refuses an unsuitable server;
  - creates the deployment row, gate and activation that only test support creates today.
- A new effects plan version, `bench-effects-plan/4`, admitted by two capabilities on one build. `owned-fake-effects/4` runs against a fake made to behave like InvenTree 1.5.0; `inventree-effects/1` runs against a real server. The version admits every `/3` effect and changes:
  - stock create without a barcode, followed by a barcode link step and an ownership read-back;
  - confirmation that accepts InvenTree's real reply shapes;
  - stock attachments through `/api/attachment/`.
- Capability gating driven by the capability manifest rather than by listing `owned-fake-*` names in each rule, so later effect kinds (BI-043) add a manifest row instead of rewriting the gates.
- `pnpm dev`'s mock provisioned directly on `/4` in a new namespace. A mock namespace on an earlier build fails setup's normal validation; it is not migrated or cut over (design D8, Mitch's decision of 2026-12-21).
- Truthful labels for the write target:
  - readiness;
  - the header's server menu;
  - Settings › InvenTree;
  - the Ready to add approval button and the Added view.
- Bringing the inventory fake to InvenTree 1.5.0's behaviour for every endpoint the `/4` executor uses, citing the API yaml or upstream source per behaviour.
- A recorded qualification run against the local development InvenTree, and the documented procedure for designating an external server.

The first live write to an external server is an operation, not a task in this change. It happens only when Mitch asks for it, and its outcome is recorded in `notes.md`.

Non-goals:

- The record details BI-043 adds:

  - stock batch, tags, packaging, status, notes and price;
  - category and template creation;
  - provenance and the import archive;
  - datasheet mirroring;
  - existing-Part changes.

  The `/4` stock create keeps the `/3` fields.
- Purchase orders (BI-005) and descriptions (BI-015).
- Writing through the Python CLI, or merging the CLI's claim registry with the app's history. The two tools' keys stay in separate namespaces (`invimport:` and `bi1:`); see Open decisions.
- Running `/1`–`/3` plans against a real server. Retained plans keep their own builds and the fake.
- Several writers per target, or distributed failover. The single writer, host claim and external gate stay as they are.
- Changing who may approve. Actor identity and permissions stay deferred (`identity: deferred_T11`).

Compatibility: retained `/1`–`/3` approvals, runs and recovery keep their bytes, builds and fake deployments. The web process stays read-only for every target.

## Reuse and dependency assessment

The repository already holds three relevant pieces:

- the supervised executor with its journal, gate and recovery (`intake-server/src/execution/`);
- the bounded single-send transport (`inventory/transport.ts`);
- the Python CLI's real-server write code, built on the PyPI `inventree` client 0.13.5 (`backend/pyproject.toml`, `uv.lock`) with route overrides for API 530.

| Option and relevant version                                                                                                 | Goal fit and strengths                                                                                                                                                   | Limitations, risks and total adoption cost                                                                                                                                                                                                                                                                                      | Primary evidence and date checked                                                                    | Unknowns / proof of fit                                                                    |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Extend the app's TypeScript executor and transport                                                                          | Keeps one approval and one journal. Recovery stays in the app's UI. Reuses the gate and intent-before-send. Each request is an explicit, reviewed endpoint. | Real-server behaviour must be modelled and qualified per endpoint, and the fake updated to match.                                                                                                                                                                                                                               | `intake-server/src/execution/ARCHITECTURE.md`; `inventory/transport.ts`; Mitch's decision 2026-12-11 | Barcode scan/link shapes and tags handling on 1.5.0; task 1 checks them on the local stack |
| Hand the approved plan to the Python durable `import-run`                                                                   | Its real-server writes exist, with a SQLite journal, claims and barcode attribution.                                                                                     | Two journals and claim stores to reconcile. Recovery would cross languages and leave the app's UI. The plan would need translating into the CLI's schema. The investigation also suspects defects in the CLI against API 530 (dotted attachment `model_type`, read-only `received` on order lines). Mitch rejected this option. | `docs/import-run.md`; `backend/src/invimport/execution/`                                             | Not pursued                                                                                |
| Generate a TypeScript client from `docs/InvenTree API.yaml` (drf-spectacular schema; InvenTree documents client generation) | Typed request and response shapes.                                                                                                                                       | The yaml is known to be wrong on points the executor relies on (barcode link status, optional `tags`). A generated client hides the request policy and doesn't send exactly once. It would add a generator to the toolchain for about a dozen fixed endpoints.                                                                  | <https://docs.inventree.org/en/latest/api/schema/> (2026-12-11)                                      | Rejected: the transport needs fixed paths and single sends, not a general client           |
| Maintained npm InvenTree client                                                                                             | None found. The search returned only UI packages, a read-only MCP server and a 2022 stub (`@inventree/common` 1.0.2).                                                    | –                                                                                                                                                                                                                                                                                                                               | <https://registry.npmjs.org/-/v1/search?text=inventree> (2026-12-11)                                 | –                                                                                          |

**Recommendation:** extend the existing executor and transport. The exactly-once policy, intent journal, protected-target rule and barcode attribution are custom policy that no client owns. The fixed-path transport is already how the app talks to InvenTree. No new runtime dependency is added. The CLI's barcode flow is reused as design evidence, not as code.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `inventory-target-protection`:
  - writable targets become owned fakes or designated InvenTree servers;
  - manifest-driven capability gating;
  - the runner's write credential;
  - the barcode scan read;
  - designation and provisioning;
  - the launcher's writable local profile.
- `apply-execution`:
  - the `/4` capabilities;
  - the own-key barcode lookup exception;
  - real stock attribution;
  - real reply shapes;
  - real stock attachments;
  - recovery may resend a stock barcode link whose own-key scan shows no owner.
- `approval-preparation`: BI-022's parameter fills are admitted by the designated capabilities too.
- `operations-backup-restore`: readiness reports the write target class.
- `header-connection-status`: the server menu says which server approvals write to.
- `app-settings`: Settings › InvenTree shows the writer identity and write target.
- `changes-commit`: approval and Added name the real target and drop the test-target note there.

## Impact and dependencies

- **intake-server:**
  - transport profile and gates;
  - runner config;
  - deployment, authority and source readers;
  - effects plan `/4`, manifests, body, confirmation and verification;
  - a barcode attribution step;
  - stock attachments through `/api/attachment/`;
  - the `pnpm dev` mock on `/4`, where an earlier-build mock namespace fails normal validation;
  - a provisioning command;
  - readiness;
  - a migration widening the target profile, capability and origin checks;
  - fake conformance;
  - executor grants.
- **contracts:** readiness `apply` value, target class fields, plan `/4` and manifests, preparation issue codes.
- **frontend:** header server menu, Settings › InvenTree rows, Ready to add button and Added note.
- **tooling:**
  - `tooling/dev/settings.cjs` and `stack.cjs` gain a writable local profile;
  - `tooling/inventree-dev` exposes the existing `intake-writer` token to the runner;
  - `tooling/deployment` documents designation.
- **Prerequisites:**
  - BI-022 (`bi-022-agent-stage-inputs-outputs`) PR-G2c must activate `owned-fake-effects/3`. `/4` extends `/3`'s plan and executor; no target is cut over from `/3` to `/4` (D8).
  - BI-022's pending deltas modify three requirements this change also modifies:

    - "Apply supported capability scope";
    - "Target semantic read allowlist";
    - "Target effect capability gating".

    This change's deltas start from BI-022's text, and its sync must follow BI-022's archive.
  - BI-033 (`bi-033-provision-grants-once`), if merged first, must classify the new tables and roles.
- **Live evidence:**
  - Local qualification writes only to the repository's own disposable InvenTree.
  - Any write to an external server needs Mitch's explicit go-ahead at the time. This plan grants none.

## Open decisions and assumptions

- **Cross-tool duplicates (assumption).** The CLI and the app may both import the same physical stock into one server. Their keys don't collide, and Match already shows existing stock before approval. No shared claim store is built here; the limit is recorded under the design's risks.
- **IPN, catalogue and record details (assumption).** These stay with BI-043.
- **External server transport (assumption).** HTTPS only, with system trust roots. Certificate pinning is not added; the origin is bound exactly at designation.
- **Upload deadline (assumption).** The five-second request deadline stays. Task 1 measures attachment uploads on the local stack, and the design revisits the deadline only with that evidence.
