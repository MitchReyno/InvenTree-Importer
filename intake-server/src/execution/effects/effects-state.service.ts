import type { Pool, PoolClient } from 'pg'
import { partTransferKey } from '#/execution/attachments/part-attachment-plan.ts'
import { verifyBytes } from '#/db/authority.ts'
import { logicalEffectKey, type EffectsPlan } from './effects-plan.ts'
import { deletedRecords, type DeletedRecords, type TargetRecord } from './deleted-records.ts'
import type { SupportedConflictReason } from '#/execution/schema.ts'
import {
  selectSupportedAssessments,
  selectSupportedConflicts,
} from './supported-assessments.repository.ts'
import {
  selectMissingReplies,
  selectScanReplies,
  selectSupportedCreateAttempts,
} from './supported-journal.repository.ts'
import { linkFactsFor } from './link-facts.service.ts'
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
   * Under `/4`, a stock line whose key another item owned before its create, or a link whose item
   * or key another barcode holds. Also an unknown Part attachment (`/1`–`/4`), Part image or gaps
   * fill (`/3`, `/4`) or stock attachment (`/4`) that InvenTree said is deleted, with its Part or
   * stock item.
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
  /**
   * The one Part or stock item this create made is proven deleted (`deletedRecords`). The create
   * stays confirmed, since it happened, but nothing more may use its record.
   */
  recordDeleted: boolean
  /** Never sent, and the Part or stock item it would be written to is proven deleted. */
  targetDeleted: boolean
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
  const attempts = await selectSupportedCreateAttempts(client, runId)
  for (const row of attempts) {
    if (row.outcome === 'response') {
      if (!row.responseBytes || !row.responseDigest) {
        throw new Error('supported_result_authority_missing')
      }
      verifyBytes(row.responseBytes, row.responseDigest)
    }
  }
  const conflicts = await selectSupportedConflicts(client, runId)
  const linkFacts = await linkFactsFor(client, runId, plan)
  const scans =
    plan.version === 'bench-effects-plan/4'
      ? await latestScans(client, runId)
      : new Map<string, ScanOutcome>()
  const assessments = await selectSupportedAssessments(client, runId)
  const deleted = await provenDeleted(client, runId)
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
    // Recorded only once InvenTree said the effect and its record are both gone (`settleDeletedParent`).
    const parentMissing =
      conflict?.reason === 'attachment_parent_missing' || conflict?.reason === 'part_missing'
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
    // TODO(#1157): an update interrupted before its result is kept has no PK here, so no check.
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
      recordDeleted: deleted.has(createdRecord({ kind: operation.kind, remotePks })),
      targetDeleted: false,
    }
  })
  const linked = withDeletedTargets(plan, withLinkedItems(plan, states), deleted)
  return withUnconfirmedDependencies(plan, linked)
}

/** The Parts and stock items this run's journal proves deleted, from its own retained replies. */
export async function provenDeleted(client: Pool | PoolClient, runId: string) {
  const replies = await selectMissingReplies(client, runId)
  for (const reply of replies) {
    if (!reply.responseBytes || !reply.responseDigest) {
      throw new Error('supported_result_authority_missing')
    }
    verifyBytes(reply.requestBytes, reply.requestDigest)
    verifyBytes(reply.responseBytes, reply.responseDigest)
  }
  return deletedRecords(replies)
}

/** The one Part or stock item a create made, or null for any other effect. */
function createdRecord(state: Pick<SupportedState, 'kind' | 'remotePks'>): TargetRecord | null {
  if (state.remotePks.length !== 1) {
    return null
  }
  const [pk] = state.remotePks
  if (state.kind === 'create_part') {
    return { model: 'Part', pk }
  }
  return state.kind === 'create_stock' ? { model: 'StockItem', pk } : null
}

/**
 * The Part or stock item an effect is written to: the one the plan names, or the one an earlier
 * create of this run made. Null while that isn't known, and for a create that is written to none.
 * A link is left out: its own item read settles it as `link_item_missing`.
 */
function writtenTo(
  plan: EffectsPlan,
  state: SupportedState,
  states: readonly SupportedState[],
): TargetRecord | null {
  const made = (key: string | null | undefined) => {
    const create = states.find((item) => item.operationKey === key)
    return create ? createdRecord(create) : null
  }

  const part = (pk: string | null, key: string | null): TargetRecord | null =>
    pk === null ? made(key) : { model: 'Part', pk }

  if (state.kind === 'create_stock') {
    const line = plan.operations.find((item) => item.operationKey === state.operationKey)
    return line ? part(line.part, line.partOperationKey) : null
  }
  if (state.kind === 'parameter_fill') {
    const fill = plan.gapsFills?.find((item) => gapsFillKey(item) === state.operationKey)
    return fill ? part(fill.part, null) : null
  }
  if (['parameter', 'manufacturer', 'supplier'].includes(state.kind)) {
    const subject = plan.effects.find(
      (item) => item.operationKey === state.operationKey,
    )!.partSubjectId
    const prior = plan.parts.find((item) => item.subjectId === subject)?.prior
    return part(prior?.pk ?? null, logicalEffectKey(subject, 'create_part'))
  }
  const file = fileExpectation(plan, state)
  return file ? part(file.part, file.partOperationKey) : null
}

/** Marks each effect never sent whose Part or stock item is proven deleted. */
function withDeletedTargets(plan: EffectsPlan, states: SupportedState[], deleted: DeletedRecords) {
  return states.map((state) => {
    const waiting = state.certainty === 'none' && !state.conflict
    return waiting && deleted.has(writtenTo(plan, state, states))
      ? { ...state, targetDeleted: true }
      : state
  })
}

/** Whether a step never sent may still be: the rule its offer, its selection and the cutover share. */
export function resumable(
  state: Pick<SupportedState, 'certainty' | 'conflict' | 'dependencyUnconfirmed' | 'targetDeleted'>,
) {
  return (
    state.certainty === 'none' &&
    !state.conflict &&
    !state.dependencyUnconfirmed &&
    !state.targetDeleted
  )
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
 * attachment also needs records still usable (`recordUsable`).
 */
export function dependencyMet(kind: string, dependency: CreatedRecord | undefined) {
  if (kind === 'link_stock_barcode') {
    return dependencyAttributed(dependency)
  }
  return recordUsable(dependency)
}

type CreatedRecord = Pick<
  SupportedState,
  'certainty' | 'remotePks' | 'verification' | 'recordDeleted'
>

/**
 * Whether later work may use the record a create made: confirmed with one PK, not proven deleted,
 * and not inspected as missing, changed or unreadable. Every use of a created Part asks this.
 */
export function recordUsable(create: CreatedRecord | undefined): create is CreatedRecord {
  const inspectedBad =
    create?.verification === 'missing_or_changed' || create?.verification === 'unavailable'
  return dependencyAttributed(create) && !inspectedBad && !create?.recordDeleted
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
  const rows = await selectScanReplies(client, runId)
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
