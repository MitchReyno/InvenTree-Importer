import type { ManualAttachmentRead } from './part-attachments.service.ts'
import type { Pool, PoolClient } from 'pg'
import {
  partSpecDraftIds,
  validate,
  type ManualPreviewDto,
  type ManualWorkspaceDto,
  type OperatorReviewDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { partSpecReferences } from '#/capture/part-spec.ts'
import { canonical } from '@invimport/contracts/json'
import { stockSourceHistory } from '#/execution/source.service.ts'
import type { CaptureRead } from '#/capture/routes.ts'
import { deploymentBinding, currentReviews, type ManualConfig } from './authority.service.ts'
import { issue } from './model.ts'
import { redactRuns } from './run-access.service.ts'
import { materializeWithMedia } from './media/media-material.service.ts'
import { manualRunSnapshot, retainedPreparation } from './runs.service.ts'
import {
  accountsForPlan,
  preparationTree,
  type TreeNames,
  type UntickedLot,
} from './preparation/preparation-tree.ts'
import { operatorReview } from '#/operator-review/projection.service.ts'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { ExecutablePlan } from '#/execution/media-plan.ts'
import { approvePreparation } from './approve-preparation.service.ts'
import type { MatchGateDeps } from './match/match-gate.service.ts'
import { markReviewed } from './mark-reviewed.service.ts'
import { MAX_PREVIEW_BYTES, prepareSelection } from './prepare-selection.service.ts'
import { warningIssues } from './selection.service.ts'
import { runCommand } from './run-commands.service.ts'
import { cutPages } from '#/media/projection.ts'
import { batchVersions, labelBatchEvidence } from '#/media/reads.service.ts'
import {
  attachRecordFiles,
  stopRecordFiles,
  type RecordFilesCommand,
} from './record-files.service.ts'
import { selectActivityRuns, selectBatchRuns, selectLatestRoundRun } from './runs.repository.ts'
import { selectUnapprovedPreparationIds } from './preparation/preparations.repository.ts'
import {
  observationLabels,
  templateLabels as captureTemplateLabels,
} from '#/capture/reads.service.ts'

/**
 * The names of a plan's catalogue drafts, and of the records they and its changes to existing Parts
 * name, as the batch has them. A Part an earlier run created names drafts its plan leaves out.
 */
async function draftNames(
  client: PoolClient,
  config: ManualConfig,
  batchId: string,
  plan: ExecutablePlan,
): Promise<TreeNames> {
  const named =
    isEffectsPlan(plan) &&
    (plan.existingPartChanges?.length ||
      plan.parts.some(({ spec }) => partSpecDraftIds(spec).length))
  if (!named) {
    return {}
  }
  const { snapshot } = await captureInTransaction(client, config, batchId)
  return {
    record: (model, pk) =>
      snapshot.observations.findLast((item) => item.model === model && item.pk === pk)?.label,
    draft: (draftId) => {
      const value = snapshot.catalogue_drafts?.find((item) => item.draft_id === draftId)?.value
      return value && 'name' in value ? value.name : undefined
    },
  }
}

/**
 * The names a plan keeps only as keys: the labels of its Parts' files, the pages cut from them, and
 * its parameter fills' and changes' templates as the batch observed them.
 */
async function stageNames(
  client: PoolClient,
  batchId: string,
  plan: ExecutablePlan,
): Promise<TreeNames> {
  if (!isEffectsPlan(plan)) {
    return {}
  }
  const evidenceIds = [
    ...plan.partAttachments.map((transfer) => transfer.version.evidenceId),
    ...(plan.partImages ?? []).map((image) => image.version.evidenceId),
    ...(plan.gapsFills ?? []).flatMap((fill) =>
      fill.kind === 'datasheet' ? [fill.version.evidenceId] : [],
    ),
    ...(plan.manufacturerDatasheets ?? []).map((item) => item.version.evidenceId),
  ]
  const templates = [...(plan.gapsFills ?? []), ...(plan.existingPartChanges ?? [])].flatMap(
    (item) => ('template' in item ? [item.template] : []),
  )
  const evidenceRows = evidenceIds.length
    ? await labelBatchEvidence(client, batchId, [...new Set(evidenceIds)])
    : []
  const cut = plan.evidence.filter(
    ({ kind, mediaType }) => kind === 'derived' && mediaType === 'application/pdf',
  )
  const pages = cut.length
    ? cutPages(
        await batchVersions(client, batchId),
        cut.map(({ versionId }) => versionId),
      )
    : new Map<string, string>()
  const templateRows = templates.length
    ? await captureTemplateLabels(client, batchId, templates)
    : []
  const evidenceLabels = new Map(evidenceRows.map((value) => [value.id, value.label]))
  const templateLabels = new Map(templateRows.map((value) => [value.pk, value.label]))
  return {
    evidence: (evidenceId) => evidenceLabels.get(evidenceId),
    pages: (versionId) => pages.get(versionId),
    template: (pk) => templateLabels.get(pk),
  }
}

/** Why the operator review leaves a lot out of a preparation, as Changes says it. */
function untickedReason(lot: OperatorReviewDto['lots'][number]) {
  if (lot.excluded) {
    return `Excluded: ${lot.excluded.reason}`
  }
  const blocking = lot.issues.find((value) => value.severity === 'blocking')
  if (blocking) {
    return blocking.message
  }
  if (lot.review_state === 'changed_after_review') {
    return 'Changed since review'
  }
  return lot.review_state === 'reviewed' ? 'Not ticked' : 'Needs review'
}

/** Runs and preparations listed at most; one more row is read to tell whether a list is truncated. */
const ACTIVITY_RUNS = 100
const LISTED_PREPARATIONS = 20
/** The size of the largest preview, so the newest preparation is always listed. */
const LISTED_PREPARATION_BYTES = MAX_PREVIEW_BYTES

export function manualService(
  pool: Pool,
  config: ManualConfig,
  read: CaptureRead | undefined,
  attachmentRead: ManualAttachmentRead | undefined,
  match: MatchGateDeps = {},
) {
  return {
    async activity() {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const rows = await selectActivityRuns(client, config, ACTIVITY_RUNS + 1)
        const runs = []
        for (const row of rows.slice(0, ACTIVITY_RUNS)) {
          const run = await manualRunSnapshot(client, config, row.id)
          if (run.state !== 'settled_complete') {
            runs.push({ batch_id: run.batch_id, run_id: run.run_id, state: run.state })
          }
        }
        return { runs, truncated: rows.length > ACTIVITY_RUNS }
      })
    },
    /** The stored plan as a tree; it reads the retained preparation and changes nothing. */
    async tree(preparationId: string) {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const { row, plan, preview } = await retainedPreparation(client, config, preparationId)
        const ids = isEffectsPlan(plan)
          ? plan.parts.flatMap(({ spec }) =>
              partSpecReferences(spec).map((reference) => reference.observation_id),
            )
          : []
        const rows = ids.length ? await observationLabels(client, row.batch_id, ids) : []
        const labels = new Map(rows.map((value) => [value.id, value.label]))
        const review = await operatorReview(client, config, row.batch_id)
        const selected = new Set(preview.selected_lot_ids)
        const unticked = review.lots
          .filter((lot) => !lot.approved && !selected.has(lot.lot_id))
          .map((lot): UntickedLot => ({
            lot_id: lot.lot_id,
            label: lot.label,
            reason: untickedReason(lot),
            part_subject_id: lot.part_subject_id,
          }))
        const names = {
          ...(await stageNames(client, row.batch_id, plan)),
          ...(await draftNames(client, config, row.batch_id, plan)),
        }
        const nodes = preparationTree(plan, preview, (id) => labels.get(id), unticked, names)
        return {
          preparation_id: preparationId,
          plan_version: plan.version,
          nodes,
          complete: accountsForPlan(plan, nodes),
        }
      })
    },
    review: (batchId: string, key: string, input: Parameters<typeof markReviewed>[4]) =>
      markReviewed(pool, config, batchId, key, input),
    prepare: (batchId: string, key: string, input: Parameters<typeof prepareSelection>[5]) =>
      prepareSelection(pool, config, read, batchId, key, input, attachmentRead, match),
    approve: (
      key: string,
      input: Parameters<typeof approvePreparation>[3],
      requireFreshAccess?: () => Promise<void>,
    ) => approvePreparation(pool, config, key, input, match, requireFreshAccess),
    command: (
      runId: string,
      key: string,
      input: Parameters<typeof runCommand>[4],
      action: Parameters<typeof runCommand>[5],
      requireFreshAccess?: () => Promise<void>,
    ) => runCommand(pool, config, runId, key, input, action, requireFreshAccess),
    attachRecordFiles: (command: RecordFilesCommand, requireFreshAccess?: () => Promise<void>) =>
      attachRecordFiles(pool, config, command, requireFreshAccess),
    stopRecordFiles: (command: RecordFilesCommand) => stopRecordFiles(pool, config, command),
    async run(runId: string) {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        return manualRunSnapshot(client, config, runId)
      })
    },
    async workspace(batchId: string): Promise<ManualWorkspaceDto> {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const capture = await captureInTransaction(client, config, batchId)
        const binding = await deploymentBinding(client, config)
        const allMaterial = await materializeWithMedia(
          client,
          config,
          capture.snapshot,
          capture.snapshot.lots.map((value) => value.id),
          false,
        )
        const source = {
          targetId: config.targetId,
          sourceId: capture.sourceId,
          originalSourceKey: capture.originalSourceKey,
        }
        const history = await stockSourceHistory(
          client,
          source,
          allMaterial.effects.map((value) => value.contribution_key),
        )
        const blockingRun = history.runs.find(
          (value) => value.state === 'queued' || value.state === 'recovery_required',
        )
        const blockingRunId = history.activeRunId ?? blockingRun?.runId
        const lots: ManualWorkspaceDto['lots'] = []
        for (const lot of capture.snapshot.lots) {
          const material = await materializeWithMedia(
            client,
            config,
            capture.snapshot,
            [lot.id],
            false,
          )
          const issues = [...material.issues]
          if (!binding) {
            issues.push(
              issue(
                'unsupported_capability',
                'Only a separately configured owned fake can execute stock.',
                lot.id,
              ),
            )
          }
          if (blockingRunId) {
            issues.push(
              issue(
                'source_history_unsettled',
                'Inspect the earlier original run before approving more stock.',
                lot.id,
                blockingRunId,
              ),
            )
          }
          const previous = history.contributions.find(
            (value) => value.contribution_key === lot.contribution_key,
          )
          if (previous) {
            issues.push(
              issue(
                'original_contribution_already_approved',
                'This contribution already has an approval; inspect its original run.',
                lot.id,
                previous.run_id,
              ),
            )
          }
          const reviews = await currentReviews(client, batchId, material)
          lots.push({
            lot_id: lot.id,
            reviewed: reviews.length === material.subjects.length && !material.issues.length,
            // An earlier run is named only when the operator may read it; the issue still blocks.
            issues: await redactRuns(client, config, issues),
          })
        }
        const runsResult = await selectBatchRuns(client, batchId)
        const runs: ManualWorkspaceDto['runs'] = []
        for (const row of runsResult) {
          runs.push(await manualRunSnapshot(client, config, row.id))
        }
        const preparationsResult = await selectUnapprovedPreparationIds(
          client,
          config,
          batchId,
          LISTED_PREPARATIONS + 1,
        )
        const preparations: ManualPreviewDto[] = []
        let listedBytes = 0
        let truncated = preparationsResult.length > LISTED_PREPARATIONS
        for (const row of preparationsResult.slice(0, LISTED_PREPARATIONS)) {
          const retained = await retainedPreparation(client, config, row.id)
          const material = await materializeWithMedia(
            client,
            config,
            capture.snapshot,
            retained.preview.selected_lot_ids,
            false,
          )
          const reviews = await currentReviews(client, batchId, material)
          const previouslyApproved = material.effects.some((value) =>
            history.contributions.some(
              (previous) => previous.contribution_key === value.contribution_key,
            ),
          )
          if (
            binding &&
            !blockingRunId &&
            !previouslyApproved &&
            !material.issues.length &&
            !warningIssues(material).length &&
            binding.targetRevision === retained.preview.target_revision &&
            material.bytes.equals(retained.row.dependency_bytes) &&
            canonical(reviews) === retained.row.review_bytes.toString('utf8')
          ) {
            listedBytes += Buffer.byteLength(canonical(retained.preview))
            if (listedBytes > LISTED_PREPARATION_BYTES) {
              truncated = true
              break
            }
            preparations.push(retained.preview)
          }
        }
        const result: ManualWorkspaceDto = {
          batch_id: batchId,
          revision: capture.snapshot.revision,
          supported: Boolean(binding),
          capability: binding?.capability ?? null,
          lots,
          runs,
          preparations,
          preparations_truncated: truncated,
          cursor: capture.snapshot.cursor,
        }
        // Runs are never left out or refused for size: a batch holds at most 100 subjects, and each
        // lot is approved once.
        validate('ManualWorkspace', result)
        return result
      })
    },
  }
}

/** Latest original round for an already scoped batch; retained outcome, never replay authority. */
export async function latestInboxRound(client: PoolClient, config: ManualConfig, batchId: string) {
  const rows = await selectLatestRoundRun(client, config, batchId)
  if (!rows[0]) {
    return null
  }
  const run = await manualRunSnapshot(client, config, rows[0].id)
  return {
    run_id: run.run_id,
    round_number: run.round_number,
    state: run.state,
    confirmed_stock: run.confirmed_stock_ids.length,
  }
}
