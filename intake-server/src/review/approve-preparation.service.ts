import { claimsReader } from '#/execution/claims.service.ts'
import { transaction } from '#/db/database.ts'
import {
  insertManualApproval,
  insertManualRun,
  selectApprovalRun,
  selectApprovalCount,
  selectPreparationApproval,
} from './runs.repository.ts'
import { selectedPartTransfers } from './part-attachments.service.ts'
import { preparationArchive } from './evidence-archive.service.ts'
import { namingFiles, preparationBasis } from './record-basis.service.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { EffectsDeployment } from '#/execution/effects/effects-source.service.ts'
import { planDrafts } from '#/execution/effects/catalogue-plan.ts'
import {
  knownCompanies,
  knownPartBindings,
  knownRecordBindings,
  plannedOperations,
  supportedPlan,
} from './effects-plan.service.ts'
import { planOrder } from './purchase-order/order-planner.ts'
import {
  askedRound,
  keptOrderReading,
  sameRound,
} from './purchase-order/order-preparation.service.ts'
import { approvedCatalogueBindings } from './catalogue-bindings.service.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { canonical } from '@invimport/contracts/json'
import { idempotent, appendEvent } from '#/db/authority.ts'
import { fail, failDamaged } from '#/capture/model.ts'
import { valueNotices } from '#/processing/value-notices.service.ts'
import { loadRun, reserveApprovedStock } from '#/execution/authority.service.ts'
import { encodeExecutablePlan, type ExecutablePlan } from '#/execution/media-plan.ts'
import { lockMediaRevision } from '#/media/batches.service.ts'
import { removedVersionIds } from '#/media/removal/removal.service.ts'
import { preparedPlan } from './media/media-plan.ts'
import {
  lockedCapture,
  deploymentBinding,
  historyIssues,
  currentReviews,
  requireReviews,
  type ManualConfig,
  isEffectsBinding,
} from './authority.service.ts'
import { materializeWithMedia } from './media/media-material.service.ts'
import { retainedPreparation } from './runs.service.ts'
import { commandScope, warningIssues } from './selection.service.ts'
import {
  requireMatchValidations,
  requireTargetsAgree,
  type MatchGateDeps,
} from './match/match-gate.service.ts'
import { madeByEarlierRounds } from './earlier-rounds.service.ts'
import { datasheetSubjects, stageScope } from './stage-plan.service.ts'
import {
  datasheetPlacementAdmitted,
  existingPartChangesAdmitted,
  stageEffectsAdmitted,
} from '#/execution/effects/effects-capability.ts'

/**
 * Removed evidence can't be approved, whether the plan sends it, its provenance files name it or its
 * order's archive holds it (`kept`). Checked before the plan is materialized again, which would
 * otherwise report only a stale preparation.
 */
export async function requirePresentPreparationEvidence(
  client: PoolClient,
  batchId: string,
  plan: ExecutablePlan,
  kept: readonly string[],
) {
  if (plan.version === 'bench-stock-plan/1') {
    return
  }
  await lockMediaRevision(client, batchId)
  const cited = [...plan.evidence.map((version) => version.versionId), ...kept]
  if ((await removedVersionIds(client, batchId, cited)).size) {
    fail('approval_evidence_removed', 409)
  }
}

export interface ApprovalInput {
  preparation_id: string
  expected_plan_sha256: string
  expected_review_fingerprint: string
  selected_lot_ids: string[]
  expected_target_revision: string
}

/** Whether approving again only returns the first result. The page makes a new key each time. */
function alreadyApproved(pool: Pool, config: ManualConfig, id: string) {
  return transaction(
    pool,
    async (client) => (await selectPreparationApproval(client, { id }, config)).length > 0,
  )
}

export async function approvePreparation(
  pool: Pool,
  config: ManualConfig,
  key: string,
  input: ApprovalInput,
  match: MatchGateDeps = {},
  /** Refuses unless the operator's access was just checked. It asks InvenTree, so it runs first. */
  requireFreshAccess?: () => Promise<void>,
) {
  const payload = { ...input, selected_lot_ids: [...input.selected_lot_ids].sort() }
  if (requireFreshAccess && !(await alreadyApproved(pool, config, input.preparation_id))) {
    await requireFreshAccess()
  }
  return transaction(pool, (client) =>
    idempotent(
      client,
      commandScope(config, 'manual_approve', input.preparation_id, key),
      payload,
      async () => {
        const preparation = await retainedPreparation(client, config, input.preparation_id)
        const preview = preparation.preview
        if (
          input.expected_plan_sha256 !== preview.plan_sha256 ||
          input.expected_review_fingerprint !== preview.review_fingerprint ||
          input.expected_target_revision !== preview.target_revision ||
          canonical(payload.selected_lot_ids) !== canonical(preview.selected_lot_ids)
        ) {
          fail('approval_binding_mismatch', 409)
        }
        const capture = await lockedCapture(client, config, preview.batch_id)
        const previous = await selectPreparationApproval(client, preview, config)
        if (previous[0]) {
          const runResult = await selectApprovalRun(client, previous[0].id)
          if (!runResult[0]) {
            failDamaged('run_authority_missing')
          }
          const original = await loadRun(client, runResult[0].id)
          await reserveApprovedStock(client, {
            approvalId: original.approvalId,
            preparationId: preview.id,
            runId: original.runId,
            commandId: original.commandId,
            actorId: config.actorId,
            bytes: preparation.row.plan_bytes,
            digest: preparation.row.plan_digest,
          })
          return {
            run_id: original.runId,
            approval_id: original.approvalId,
            preparation_id: preview.id,
          }
        }
        await valueNotices(client, config, {
          capture: capture.snapshot,
          lotIds: preview.selected_lot_ids,
        })
        // Reservation reads the claims again before it writes.
        const claims = claimsReader(client)
        // A batch's lots need this preparation's successful pass 3, still current.
        const stageFacts = await requireMatchValidations(
          client,
          match,
          preview.batch_id,
          preparation.row.prepare_command_id,
          preview.selected_lot_ids,
        )
        if (stageFacts.size && preparation.row.match_validation_digest === null) {
          fail('match_validation_required', 409)
        }
        const basis = await preparationBasis(client, preview.id, preparation.plan)
        const archive = await preparationArchive(client, preview.id, preparation.plan)
        const named = archive ? [...archive.files, ...archive.left_out] : []
        await requirePresentPreparationEvidence(
          client,
          preview.batch_id,
          preparation.plan,
          [...(basis?.files ?? []), ...named].map((file) => file.version_id),
        )
        const material = await materializeWithMedia(
          client,
          config,
          capture.snapshot,
          preview.selected_lot_ids,
        )
        const binding = await deploymentBinding(client, config)
        const reviews = await currentReviews(client, preview.batch_id, material)
        const problems = [
          ...material.issues,
          ...warningIssues(material),
          ...(await historyIssues(
            client,
            config,
            capture.source,
            material,
            capture.guard.activeRunId,
            claims,
          )),
        ]
        if (problems.length) {
          fail(problems[0].code, 409)
        }
        if (
          !binding ||
          binding.targetRevision !== preview.target_revision ||
          !material.bytes.equals(preparation.row.dependency_bytes) ||
          canonical(reviews) !== preparation.row.review_bytes.toString('utf8')
        ) {
          fail('stale_preparation', 409)
        }
        requireReviews(material, reviews)
        const parts = await knownPartBindings(client, capture.source, material, claims)
        requireTargetsAgree(stageFacts, material, parts)
        const catalogue = isEffectsBinding(binding)
          ? await approvedCatalogueBindings(client, capture.source, material, parts, claims)
          : []
        const { companies } = await knownCompanies(client, capture.source, material, parts, claims)
        const order = await askedRound(client, claims, {
          source: capture.source,
          snapshot: capture.snapshot,
          material,
          parts,
          companies,
          capability: binding.capability,
        })
        if (order?.issues.length) {
          fail(order.issues[0]!.code, 409)
        }
        const prepared = await keptOrderReading(client, preparation.row.prepare_command_id)
        if (!sameRound(order, prepared)) {
          fail('stale_preparation', 409)
        }
        const stage = await stageScope(
          client,
          config,
          capture.snapshot,
          material,
          parts,
          stageFacts,
          stageEffectsAdmitted(binding.capability),
          {
            confirmedFills: match.confirmedFills,
            changesExistingParts: existingPartChangesAdmitted(binding.capability),
            placesDatasheets: datasheetPlacementAdmitted(binding.capability),
            drafts: planDrafts({ catalogue, companies }),
            madeBefore: await madeByEarlierRounds(
              client,
              config.targetId,
              preview.batch_id,
              material,
              claims,
            ),
            order: order ?? undefined,
          },
        )
        const datasheets = datasheetSubjects(
          capture.snapshot,
          material,
          new Map([...stageFacts].map(([lotId, facts]) => [lotId, facts.decision])),
        )
        if (stage.issues.length) {
          fail(stage.issues[0].code, 409)
        }
        const selected = isEffectsBinding(binding)
          ? await selectedPartTransfers(
              client,
              capture.source,
              material,
              parts,
              stageEffectsAdmitted(binding.capability),
              datasheetPlacementAdmitted(binding.capability),
              claims,
            )
          : { transfers: [], issue: null }
        if (selected.issue) {
          fail(selected.issue.code, 409)
        }
        const { recordFiles } = preparation.plan as Partial<EffectsPlan>

        const planAgain = async (effectsBinding: EffectsDeployment) => {
          const records = {
            ...(await knownRecordBindings(client, capture.source, material, parts, claims)),
            catalogue,
          }
          const { capability } = effectsBinding
          const ordered =
            order && prepared
              ? planOrder({
                  ...prepared,
                  otherLots: order.otherLots,
                  operations: plannedOperations(capability, material, parts, records),
                  parts,
                  changes: stage.existingPartChanges,
                  companies: records.companies,
                })
              : undefined
          if (ordered?.issues.length) {
            fail(ordered.issues[0]!.code, 409)
          }
          const again = supportedPlan(
            effectsBinding,
            capture.sourceId,
            capture.originalSourceKey,
            material,
            parts,
            selected.transfers.filter(
              (transfer) => !datasheets.has(transfer.partSubjectId) || transfer.prior,
            ),
            records,
            stage,
            ordered,
          )
          return recordFiles ? namingFiles(again, recordFiles) : again
        }

        const currentPlan = encodeExecutablePlan(
          isEffectsBinding(binding)
            ? await planAgain(binding)
            : preparedPlan(binding, capture.sourceId, capture.originalSourceKey, material),
        )
        if (!currentPlan.bytes.equals(preparation.row.plan_bytes)) {
          fail('stale_preparation', 409)
        }
        const approved = await reserveApprovedStock(client, {
          approvalId: randomUUID(),
          preparationId: preview.id,
          runId: randomUUID(),
          commandId: randomUUID(),
          actorId: config.actorId,
          bytes: preparation.row.plan_bytes,
          digest: preparation.row.plan_digest,
        })
        const approvals = await selectApprovalCount(client, preview)
        const roundNumber = BigInt(approvals[0].count) + 1n
        await insertManualApproval(client, approved, preview, config, roundNumber)
        await insertManualRun(client, approved, preview, config, capture)
        await appendEvent(client, capture.streamId, 'manual_approved', {
          batch_id: preview.batch_id,
          run_id: approved.runId,
          approval_id: approved.approvalId,
        })
        return {
          run_id: approved.runId,
          approval_id: approved.approvalId,
          preparation_id: preview.id,
        }
      },
    ),
  )
}
