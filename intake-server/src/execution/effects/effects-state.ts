import { and, asc, eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { partTransferKey } from '#/execution/attachments/part-attachment-plan.ts'
import { verifyBytes } from '#/db/authority.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { EffectsPlan } from './effects-plan.ts'
import {
  supportedAssessments,
  supportedConflicts,
  supportedEffects,
  supportedIntents,
  supportedResults,
  type SupportedConflictReason,
} from '#/execution/schema.ts'
import { linkFactsFor } from './link-facts.ts'
import type { LinkFacts } from './link-recovery.ts'
import { gapsFillKey, partImageKey } from './stage-effects-scope.ts'
import { stockAttachmentKey } from './fourth-effects-scope.ts'
import { classifyScan, conflictOwner, scanSpecification, type ScanOutcome } from './stock-scan.ts'

export interface SupportedState {
  operationKey: string
  kind: string
  certainty: 'none' | 'unknown' | 'confirmed'
  remotePks: string[]
  createIntentId: string | null
  verification: 'matches' | 'missing_or_changed' | 'unavailable' | null
  /** The latest create got a validation error (400) and no record is attributed to it. */
  rejected: boolean
  /**
   * A `/3` existing-Part write refused because its re-read found the field filled; never sent.
   * Under `/4`, a stock line whose key another item owned before its create, a link whose item
   * or key another barcode holds, or an unknown attachment whose stock item or Part is deleted.
   */
  conflict: SupportedConflictReason | null
  /** The item a `/4` conflict names, read from the conflict's own retained reply. */
  keyOwner: string | null
  /** A `/4` stock line with no create whose latest key scan answered nothing provable. */
  attributionUnreadable: boolean
  /** A `/4` link's recovery facts; null for every other kind. */
  linkFacts: LinkFacts | null
  /**
   * A `/4` link or stock attachment whose line or link is not confirmed, or was inspected as
   * missing, changed or unreadable, so resuming it sends nothing.
   */
  dependencyUnconfirmed: boolean
}

/** A file effect (attachment, datasheet, Part image) is confirmed only by a verified download from its expected Part. */
function fileExpectation(plan: EffectsPlan, operation: { operationKey: string; kind: string }) {
  if (operation.kind === 'part_attachment') {
    const transfer = plan.partAttachments.find(
      (item) => partTransferKey(item) === operation.operationKey,
    )
    return transfer
      ? {
          part: transfer.part,
          partOperationKey: transfer.partOperationKey,
          blobDigest: transfer.version.blobDigest,
        }
      : undefined
  }
  if (operation.kind === 'part_image') {
    const binding = plan.partImages?.find((item) => partImageKey(item) === operation.operationKey)
    return binding
      ? {
          part: binding.part,
          partOperationKey: binding.partOperationKey,
          blobDigest: binding.version.blobDigest,
        }
      : undefined
  }
  if (operation.kind === 'stock_attachment') {
    const attachment = plan.attachments.find(
      (item) => stockAttachmentKey(item.artifactKey) === operation.operationKey,
    )
    // The expected item is the one the stock line's own create was confirmed as.
    return attachment
      ? {
          part: null,
          partOperationKey: attachment.stockOperationKey,
          blobDigest: attachment.blobDigest,
        }
      : undefined
  }
  if (operation.kind === 'datasheet_fill') {
    const fill = plan.gapsFills?.find((item) => gapsFillKey(item) === operation.operationKey)
    return fill?.kind === 'datasheet'
      ? { part: fill.part, partOperationKey: null, blobDigest: fill.version.blobDigest }
      : undefined
  }
  return undefined
}

/** Verification never deletes attribution or makes a historical create repeatable. */
export async function supportedStates(
  client: Pool | PoolClient,
  runId: string,
  plan: EffectsPlan,
): Promise<SupportedState[]> {
  const db = queryDatabase(client)
  const attempts = await executeDatabaseQuery(
    db
      .select({
        id: supportedIntents.id,
        operationKey: supportedIntents.operationKey,
        certainty: supportedEffects.certainty,
        remotePks: supportedEffects.remotePks,
        outcome: supportedResults.outcome,
        status: supportedResults.status,
        responseBytes: supportedResults.responseBytes,
        responseDigest: supportedResults.responseDigest,
      })
      .from(supportedIntents)
      .leftJoin(supportedEffects, eq(supportedEffects.intentId, supportedIntents.id))
      .leftJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .where(and(eq(supportedIntents.runId, runId), eq(supportedIntents.kind, 'create')))
      .orderBy(asc(supportedIntents.createdAt), asc(supportedIntents.id)),
  )
  for (const row of attempts) {
    if (row.outcome === 'response') {
      if (!row.responseBytes || !row.responseDigest) {
        throw new Error('supported_result_authority_missing')
      }
      verifyBytes(row.responseBytes, row.responseDigest)
    }
  }
  const conflicts = await executeDatabaseQuery(
    db
      .select({
        operationKey: supportedConflicts.operationKey,
        reason: supportedConflicts.reason,
        responseBytes: supportedResults.responseBytes,
        intentKind: supportedIntents.kind,
      })
      .from(supportedConflicts)
      .leftJoin(supportedResults, eq(supportedResults.intentId, supportedConflicts.intentId))
      .leftJoin(supportedIntents, eq(supportedIntents.id, supportedConflicts.intentId))
      .where(eq(supportedConflicts.runId, runId)),
  )
  const linkFacts = await linkFactsFor(client, runId, plan)
  const scans =
    plan.version === 'bench-effects-plan/4'
      ? await latestScans(client, runId)
      : new Map<string, ScanOutcome>()
  const assessments = await executeDatabaseQuery(
    db
      .select()
      .from(supportedAssessments)
      .where(eq(supportedAssessments.runId, runId))
      .orderBy(asc(supportedAssessments.createdAt), asc(supportedAssessments.id)),
  )
  const states: SupportedState[] = [
    ...plan.effects.map((effect) => ({ operationKey: effect.operationKey, kind: effect.kind })),
    ...plan.operations.map((operation) => ({
      operationKey: operation.operationKey,
      kind: 'create_stock',
    })),
  ].map((operation) => {
    const rows = attempts.filter((row) => row.operationKey === operation.operationKey)
    const receipts = assessments.filter((row) => row.operationKey === operation.operationKey)
    const transfer = fileExpectation(plan, operation)
    let expectedPart = transfer?.part ?? null
    if (transfer && expectedPart === null) {
      const creates = attempts.filter((row) => row.operationKey === transfer.partOperationKey)
      const known = creates.find(
        (row) =>
          row.certainty === 'confirmed' ||
          (row.remotePks?.length === 1 &&
            assessments.some(
              (receipt) =>
                receipt.createIntentId === row.id &&
                receipt.remotePk === row.remotePks?.[0] &&
                receipt.outcome === 'matches',
            )),
      )
      expectedPart = known?.remotePks?.length === 1 ? known.remotePks[0] : null
    }

    // One key names one item, so a read-back naming the item confirms every send of its link.
    const link = operation.kind === 'link_stock_barcode'

    const positiveReceipt = (row: (typeof rows)[number]) =>
      row.remotePks?.length === 1 &&
      receipts.some((receipt) => {
        if (
          (!link && receipt.createIntentId !== row.id) ||
          receipt.remotePk !== row.remotePks?.[0] ||
          receipt.outcome !== 'matches'
        ) {
          return false
        }
        if (!transfer) {
          return true
        }
        return (
          expectedPart !== null &&
          receipt.observedModelId === expectedPart &&
          receipt.metadataIntentId !== null &&
          receipt.verifiedDigest?.toString('hex') === transfer.blobDigest
        )
      })

    const recorded = conflicts.find((item) => item.operationKey === operation.operationKey)
    const sentLink = rows.some((row) => row.certainty !== 'none')
    // A link's conflict settles it when no link of this run could still key the item (a read-back
    // found another owner, or no link was ever sent), or when the operator settled it unlinked.
    const settledLink =
      recorded?.reason === 'link_not_attributed' || recorded?.intentKind === 'verify' || !sentLink
    const conflict = link && !settledLink ? undefined : recorded
    // An attachment can't exist on a deleted record, so its upload settles as never attached.
    const parentMissing = conflict?.reason === 'attachment_parent_missing'
    const settled = (link && conflict !== undefined) || parentMissing
    const unresolved =
      !settled &&
      rows.some(
        (row) =>
          row.certainty !== 'none' &&
          !(row.certainty === 'confirmed' && !transfer) &&
          !positiveReceipt(row),
      )
    const confirmed = rows.find(
      (row) => (row.certainty === 'confirmed' && !transfer) || positiveReceipt(row),
    )
    const remotePks = [...new Set<string>(rows.flatMap((row) => row.remotePks ?? []))]
    const certainty = unresolved ? 'unknown' : confirmed ? 'confirmed' : 'none'
    const latest = rows.at(-1)
    const rejected =
      certainty !== 'confirmed' &&
      remotePks.length === 0 &&
      latest?.outcome === 'response' &&
      // Only a validation error refuses the value; 401, 403, 404 or 429 say nothing about it.
      latest.status === 400
    const scan = scans.get(operation.operationKey)
    return {
      rejected,
      conflict: conflict?.reason ?? null,
      keyOwner:
        conflict?.responseBytes && conflict.reason.startsWith('attribution_')
          ? conflictOwner(conflict.responseBytes)
          : null,
      attributionUnreadable:
        operation.kind === 'create_stock' && rows.length === 0 && !conflict
          ? scan?.kind === 'unreadable'
          : false,
      ...operation,
      certainty,
      remotePks,
      createIntentId: rows.find((row) => row.certainty !== 'none')?.id ?? null,
      verification: receipts.at(-1)?.outcome ?? null,
      linkFacts: link ? (linkFacts.get(operation.operationKey) ?? null) : null,
      dependencyUnconfirmed: false,
    }
  })
  return withUnconfirmedDependencies(plan, withLinkedItems(plan, states))
}

/**
 * A `/4` link needs its line's create, and a stock attachment its line's create and link. Until
 * `dependencyMet` holds for each, the step is never sent, so resuming it would do nothing.
 */
function withUnconfirmedDependencies(plan: EffectsPlan, states: SupportedState[]) {
  if (plan.version !== 'bench-effects-plan/4') {
    return states
  }
  return states.map((state) => {
    if (state.kind !== 'link_stock_barcode' && state.kind !== 'stock_attachment') {
      return state
    }
    const effect = plan.effects.find((item) => item.operationKey === state.operationKey)
    const unconfirmed = (effect?.dependencies ?? []).some(
      (key) =>
        !dependencyMet(
          state.kind,
          states.find((item) => item.operationKey === key),
        ),
    )
    return unconfirmed ? { ...state, dependencyUnconfirmed: true } : state
  })
}

/**
 * Whether a `/4` step of this kind may be sent on this dependency. Apply's gates, `linkRecovery`
 * and `dependencyUnconfirmed` all ask it, so an offered resume or resend always sends. A link's
 * own item read sees what the item holds now, so it needs only an attributed line; a stock
 * attachment also waits for a matching inspection.
 */
export function dependencyMet(
  kind: string,
  dependency: Pick<SupportedState, 'certainty' | 'remotePks' | 'verification'> | undefined,
) {
  if (kind === 'link_stock_barcode') {
    return dependencyAttributed(dependency)
  }
  return dependencyReady(dependency)
}

/** Confirmed with one PK and not inspected as missing, changed or unreadable. */
function dependencyReady(
  dependency: Pick<SupportedState, 'certainty' | 'remotePks' | 'verification'> | undefined,
) {
  const inspectedBad =
    dependency?.verification === 'missing_or_changed' || dependency?.verification === 'unavailable'
  return dependencyAttributed(dependency) && !inspectedBad
}

/** Confirmed as one record, whatever an inspection found since. */
function dependencyAttributed(
  dependency: Pick<SupportedState, 'certainty' | 'remotePks'> | undefined,
) {
  return dependency?.certainty === 'confirmed' && dependency.remotePks.length === 1
}

/**
 * A link can only have keyed the item it names, so one interrupted before its result is still
 * attributed to its line's created item and can be read back.
 */
function withLinkedItems(plan: EffectsPlan, states: SupportedState[]) {
  return states.map((state) => {
    if (state.kind !== 'link_stock_barcode' || state.remotePks.length || !state.createIntentId) {
      return state
    }
    const line = plan.effects.find((effect) => effect.operationKey === state.operationKey)
    const stock = states.find((item) => item.operationKey === line?.dependencies[0])
    return stock?.certainty === 'confirmed' && stock.remotePks.length === 1
      ? { ...state, remotePks: stock.remotePks }
      : state
  })
}

/** Each `/4` stock line's latest pre-create key scan reply, or null when none was received. */
async function latestScans(client: Pool | PoolClient, runId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        operationKey: supportedIntents.operationKey,
        requestBytes: supportedIntents.requestBytes,
        status: supportedResults.status,
        responseBytes: supportedResults.responseBytes,
        outcome: supportedResults.outcome,
      })
      .from(supportedIntents)
      .innerJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .where(and(eq(supportedIntents.runId, runId), eq(supportedIntents.kind, 'read')))
      .orderBy(asc(supportedIntents.sequence)),
  )
  const scans = new Map<string, ScanOutcome>()
  for (const row of rows) {
    const spec = scanSpecification(row.requestBytes)
    if (spec?.step === 'before_create') {
      // A lost reply proves nothing either.
      scans.set(
        row.operationKey,
        row.outcome === 'response'
          ? classifyScan(row.status, row.responseBytes, spec.barcode)
          : { kind: 'unreadable' },
      )
    }
  }
  return scans
}
