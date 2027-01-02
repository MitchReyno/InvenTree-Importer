import { isDeepStrictEqual } from 'node:util'
import type { Pool, PoolClient } from 'pg'
import { saidNotMade } from '#/execution/claims.service.ts'
import {
  validate,
  type BulkEditDto,
  type BulkEditResultDto,
  type CaptureSnapshotDto,
  type InstructionEditDto,
  type IssueDispositionDto,
  type OperatorOutcomeDto,
  type OperatorReviewDto,
  type RestructureDto,
  type RestructureResultDto,
} from '@invimport/contracts'
import { answeredByRead } from '#/db/answered-by-read.ts'
import { transaction } from '#/db/database.ts'
import { readTransaction } from '#/db/read-transaction.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { idempotent, type CommandScope } from '#/db/authority.ts'
import {
  lockCaptureForOperatorCommand,
  type OperatorCommandScope,
} from '#/capture/capture.service.ts'
import { fail } from '#/capture/model.ts'
import { loadReviewContext } from '#/capture/review-context.service.ts'
import {
  applyBulkEdit,
  applyRestructure,
  recordDisposition,
  recordInstruction,
  type StructuralOutcome,
} from '#/capture/operator-commands.service.ts'
import { matchFollowsReview } from '#/processing/match/match.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { batchMaterials } from '#/review/media/media-material.service.ts'
import { unresolvedWarnings, WARNING_CODES, type ReviewWarningCode } from '#/review/model.ts'
import {
  operatorImpact,
  pendingPreparations,
  previewedImpact,
  type PendingPreparation,
} from './impact.service.ts'
import { operatorReview, sourceHistory } from './projection.service.ts'
import { batchDependencies, retainedReviews } from './review-state.service.ts'

type OperatorOutcome = BulkEditResultDto | RestructureResultDto

const PREVIEW_SAVEPOINT = 'operator_preview'

function commandScope(
  config: ManualConfig,
  action: string,
  batchId: string,
  key: string,
): CommandScope {
  return {
    actorId: config.actorId,
    action,
    resourceKey: `${config.targetId}:${config.targetContextId}:${batchId}`,
    key,
  }
}

/** Preparation → whether its exact selection bytes match the given facts. */
async function preparationCurrency(
  client: PoolClient,
  config: ManualConfig,
  snapshot: CaptureSnapshotDto,
  preparations: PendingPreparation[],
) {
  const materialOf = batchMaterials(client, config, snapshot)
  const currency = new Map<string, boolean>()
  for (const preparation of preparations) {
    const material = await materialOf(preparation.lotIds)
    const current =
      !material.issues.length &&
      !unresolvedWarnings(material).length &&
      material.bytes.equals(preparation.dependencyBytes)
    currency.set(preparation.id, current)
  }
  return currency
}

/** Facts needed to measure exactly what a command changes. */
// TODO(#1821): agent settings are read unlocked, so a save between two measures counts as a change.
async function dependencyState(
  client: PoolClient,
  config: ManualConfig,
  snapshot: CaptureSnapshotDto,
) {
  const context = await loadReviewContext(client, snapshot.id)
  return batchDependencies(client, config, snapshot, context)
}

/**
 * A lot a run claims can't be restructured. One an operator said made nothing can't be split or
 * merged either: its new lots would lose the link to what was sent, which may still turn up.
 */
async function requireUnapproved(
  client: PoolClient,
  config: ManualConfig,
  scope: OperatorCommandScope,
  { change }: RestructureDto,
) {
  const lotIds = change.kind === 'split_lot' ? [change.lot_id] : change.lot_ids
  const keys = scope.snapshot.lots
    .filter((lot) => lotIds.includes(lot.id))
    .map((lot) => lot.contribution_key)
  const history = await sourceHistory(
    client,
    config,
    { sourceId: scope.sourceId, originalSourceKey: scope.sourceId },
    keys,
  )
  const claims = [...history.claims.values()]
  if (claims.some((chain) => chain.live)) {
    fail('lot_already_approved', 409)
  }
  if (change.kind !== 'move_lots' && claims.some((chain) => saidNotMade(chain).length)) {
    fail('lot_said_not_made', 409)
  }
}

/** Without previewOnly the change is applied; a preview runs it in a savepoint and rolls back. */
async function measuredCommand(
  client: PoolClient,
  config: ManualConfig,
  batchId: string,
  input: BulkEditDto | RestructureDto,
  apply: (scope: OperatorCommandScope) => Promise<StructuralOutcome>,
): Promise<OperatorOutcome> {
  const scope = await lockCaptureForOperatorCommand(
    client,
    config,
    batchId,
    input.expected_revision,
  )
  const before = await dependencyState(client, config, scope.snapshot)
  const reviews = await retainedReviews(client, batchId)
  const preparations = await pendingPreparations(client, batchId, config.actorId)
  const preparationsBefore = await preparationCurrency(client, config, scope.snapshot, preparations)
  if (input.preview) {
    await client.query(`SAVEPOINT ${PREVIEW_SAVEPOINT}`)
  }

  const outcome = await apply(scope)
  const afterSnapshot = await scope.commit(input, { publish: false })
  // Takes Match and job locks, so it comes before the event takes the stream head.
  await matchFollowsReview(client, afterSnapshot)
  await scope.publish()
  const after = await dependencyState(client, config, afterSnapshot)
  const preparationsAfter = await preparationCurrency(client, config, afterSnapshot, preparations)
  const impact = operatorImpact({
    before,
    after,
    reviews,
    preparationsBefore,
    preparationsAfter,
    retiredLotIds: outcome.retiredLotIds,
    createdLots: outcome.createdLots,
    createdPart: outcome.createdPart,
  })

  if (!input.preview) {
    // A review or preparation made since the preview leaves the revision, so it is measured again.
    if (!isDeepStrictEqual(previewedImpact(impact), input.previewed)) {
      fail('impact_changed', 409)
    }
    const applied: OperatorOutcomeDto = {
      status: 'applied',
      revision: afterSnapshot.revision,
      impact,
    }
    validate('RestructureResult', applied)
    return applied
  }
  await client.query(`ROLLBACK TO SAVEPOINT ${PREVIEW_SAVEPOINT}`)
  const previewed: OperatorOutcomeDto = {
    status: 'previewed',
    revision: input.expected_revision,
    impact: previewedImpact(impact),
  }
  validate('RestructureResult', previewed)
  return previewed
}

function isWarningCode(code: string): code is ReviewWarningCode {
  return (WARNING_CODES as readonly string[]).includes(code)
}

/** The dismissal must name a warning that is raised now, against its exact current facts. */
async function requireCurrentWarning(
  client: PoolClient,
  config: ManualConfig,
  scope: OperatorCommandScope,
  input: IssueDispositionDto,
) {
  if (!isWarningCode(input.code)) {
    fail('issue_not_dismissible', 409)
  }
  const dependencies = await dependencyState(client, config, scope.snapshot)
  const warnings = [...dependencies.lots.values()].flatMap((lot) => lot.material.warnings)
  const warning = warnings.find(
    (value) => value.subjectId === input.subject_id && value.code === input.code,
  )
  if (!warning) {
    fail('issue_not_found', 404)
  }
  if (warning.factDigest !== input.dependency_digest) {
    fail('stale_issue', 409)
  }
}

export function operatorReviewService(pool: Pool, config: ManualConfig) {
  function command<T>(
    action: string,
    batchId: string,
    key: string,
    payload: unknown,
    work: (client: PoolClient) => Promise<T>,
  ) {
    return transaction(pool, async (client) => {
      const result = await idempotent(
        client,
        commandScope(config, action, batchId, key),
        payload,
        () => work(client),
      )
      return result as T
    })
  }

  function measured(
    action: string,
    batchId: string,
    key: string,
    input: BulkEditDto | RestructureDto,
    apply: (client: PoolClient, scope: OperatorCommandScope) => Promise<StructuralOutcome>,
  ): Promise<OperatorOutcome> {
    if (input.preview) {
      // Previews commit nothing, so they retain no idempotency record either.
      return transaction(pool, (client) =>
        measuredCommand(client, config, batchId, input, (scope) => apply(client, scope)),
      )
    }
    return command(action, batchId, key, input, (client) =>
      measuredCommand(client, config, batchId, input, (scope) => apply(client, scope)),
    )
  }

  function reviewOf(batchId: string) {
    return async (client: PoolClient) => {
      // Set before the first read: setting it later forgets what was read.
      await prepareMediaTransaction(client)
      return operatorReview(client, config, batchId)
    }
  }

  /** A command answered with the batch's review, which retains only the revision it left. */
  function reviewed(
    action: string,
    batchId: string,
    key: string,
    payload: unknown,
    work: (client: PoolClient) => Promise<CaptureSnapshotDto>,
  ): Promise<OperatorReviewDto> {
    return answeredByRead(pool, reviewOf(batchId), (client, applied) =>
      idempotent(client, commandScope(config, action, batchId, key), payload, async () => {
        const { revision } = await work(client)
        await applied()
        return { revision }
      }),
    )
  }

  return {
    read(batchId: string): Promise<OperatorReviewDto> {
      return readTransaction(pool, reviewOf(batchId))
    },

    dismiss(batchId: string, key: string, input: IssueDispositionDto) {
      return reviewed('operator_dismiss', batchId, key, input, async (client) => {
        const scope = await lockCaptureForOperatorCommand(
          client,
          config,
          batchId,
          input.expected_batch_revision,
        )
        await requireCurrentWarning(client, config, scope, input)
        await recordDisposition(client, scope, {
          subjectId: input.subject_id,
          code: input.code,
          dependencyDigest: input.dependency_digest,
          reason: input.reason,
        })
        return scope.commit(input)
      })
    },

    bulkEdit(batchId: string, key: string, input: BulkEditDto) {
      return measured('operator_bulk_edit', batchId, key, input, (_client, scope) =>
        applyBulkEdit(scope, input),
      )
    },

    restructure(batchId: string, key: string, input: RestructureDto) {
      return measured('operator_restructure', batchId, key, input, async (client, scope) => {
        await requireUnapproved(client, config, scope, input)
        return applyRestructure(client, scope, input)
      })
    },

    instruct(batchId: string, key: string, input: InstructionEditDto) {
      return reviewed('operator_instruct', batchId, key, input, async (client) => {
        const scope = await lockCaptureForOperatorCommand(
          client,
          config,
          batchId,
          input.expected_revision,
        )
        await recordInstruction(client, scope, input)
        return scope.commit(input)
      })
    },
  }
}
