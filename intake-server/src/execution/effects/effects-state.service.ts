import type { Pool, PoolClient } from 'pg'
import { DecodeError, strictJson } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import { refusedFields } from '#/execution/response.ts'
import type { EffectsPlan } from './effects-plan.ts'
import { answerFacts } from './answer-facts.service.ts'
import type { AnswerFacts } from './create-answers.ts'
import { attributedCreatePks } from './catalogue-body.ts'
import { deletedRecords, type TargetRecord } from './deleted-records.ts'
import { existingRecord, type ExistingRecord } from './existing-record.ts'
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
import { selectSourceLooks } from './source-looks.repository.ts'
import { linkFactsFor } from './link-facts.service.ts'
import type { LinkFacts } from './link-recovery.ts'
import {
  createdRecord,
  fileExpectation,
  withDeletedTargets,
  withUnconfirmedDependencies,
  withUnmadeNeeds,
  type RuledOutBy,
} from './state-rules.ts'
import { orderFactsFor } from './order-facts.service.ts'
import type { OrderFacts } from './order-recovery.ts'
import { isKeyedCreate, isOrderAction, isReceivedLot } from './order-steps.ts'
import { tagsFactsFor } from './tags-facts.service.ts'
import type { TagsFacts } from './tags-recovery.ts'
import { barcodeTaken, writeRefused } from './write-refusals.ts'
import { writeTarget } from './write-target.ts'
import { classifyScan, conflictOwner, scanSpecification, type ScanOutcome } from './stock-scan.ts'

export interface SupportedState {
  operationKey: string
  kind: string
  certainty: 'none' | 'unknown' | 'confirmed'
  remotePks: string[]
  createIntentId: string | null
  /** A read found it done before it was ever sent, so `createIntentId` is that read. */
  foundDone: boolean
  verification: 'matches' | 'missing_or_changed' | 'unavailable' | null
  /**
   * InvenTree refused the write's values and stored nothing (`writeRefused`), so its certainty is
   * `none` and it is never sent again. An update's `remotePks` still name the record it was sent to.
   */
  rejected: boolean
  /** The fields that refusal names, else empty. */
  refusedFields: string[]
  /**
   * An existing-Part write refused because its re-read found the field filled; never sent.
   * Also a stock line whose key another item owned before its create, or a link whose item
   * or key another barcode holds. Under `/5`, tags whose item held others, or a change to an
   * existing Part whose re-read found another state than the reviewed one. Also an unknown Part
   * attachment, Part image, gaps fill or stock attachment
   * that InvenTree said is deleted, with its Part or stock item, and any unknown create, upload or
   * tags update whose own record it said is deleted. Also an unknown effect the operator answered
   * for: it made nothing, or its record is kept as it is. Also stock never sent, because an item may
   * be the one an earlier run of its lot made. Also a step of an order, or stock on one, that the
   * order, its line or InvenTree's settings stopped, sent or not.
   */
  conflict: SupportedConflictReason | null
  /** When that conflict was recorded. */
  conflictAt: Date | null
  /** The item a `/4` conflict names, read from the conflict's own retained reply. */
  keyOwner: string | null
  /**
   * What a refused change to an existing Part found there, or the item that may be an earlier run's,
   * read from the conflict's own reply.
   */
  existingRecord: ExistingRecord | null
  /** A `/4` stock line with no create whose latest key scan answered nothing provable. */
  attributionUnreadable: boolean
  /** A `/4` link's recovery facts; null for every other kind. */
  linkFacts: LinkFacts | null
  /** A `/5` tags step's recovery facts; null for every other kind. */
  tagsFacts: TagsFacts | null
  /** The recovery facts of an order's line, issue, completion or receive; null for every other step. */
  orderFacts: OrderFacts | null
  /**
   * A link, tags step or stock attachment whose line or link is not confirmed, or was inspected as
   * missing, changed or unreadable, so resuming it sends nothing.
   */
  dependencyUnconfirmed: boolean
  /**
   * The one record this create made is proven deleted (`deletedRecords`). A confirmed create stays
   * confirmed, since it happened, but nothing more may use its record.
   */
  recordDeleted: boolean
  /** Never sent, and a record it would be written to or name is proven deleted. */
  targetDeleted: boolean
  /** Never sent, and a create it needs made no record it may use. */
  ruledOutBy: RuledOutBy | null
  /** Confirmed, and the record it was written to is proven deleted since, or a datasheet's Part is. */
  parentDeleted: boolean
  /** With `parentDeleted`, the Part its record was moved to, when that is the one deleted. */
  movedToPart: string | null
  /** What the operator can answer for an unknown effect; null for a link, tags or a settled one. */
  answerFacts: AnswerFacts | null
}

/** Verification never deletes attribution or makes a historical create repeatable. */
export async function supportedStates(
  client: Pool | PoolClient,
  runId: string,
  plan: EffectsPlan,
): Promise<SupportedState[]> {
  const written = (await selectSupportedCreateAttempts(client, runId)).map(withWriteTarget)
  for (const row of written) {
    if (row.outcome === 'response') {
      if (!row.responseBytes || !row.responseDigest) {
        throw new DecodeError('supported_result_authority_missing')
      }
      verifyBytes(row.responseBytes, row.responseDigest)
    }
  }
  const conflicts = await selectSupportedConflicts(client, runId)
  const linkFacts = await linkFactsFor(client, runId, plan)
  const tagsFacts = await tagsFactsFor(client, runId, plan)
  const orderFacts = await orderFactsFor(client, runId, plan)
  const scans = await latestScans(client, runId)
  const assessments = await selectSupportedAssessments(client, runId)
  const attempts = written.map((row) => withAnsweredRecord(row, assessments, conflicts))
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
    // Every send of a tags step sets the same tags, so its read-back confirms them all too.
    const tags = operation.kind === 'stock_tags'
    // The order's status, or the lot's own key, answers for every send of these.
    const received = isReceivedLot(plan, operation.operationKey)
    const once = received || isOrderAction(operation.kind)
    const facts = orderFacts.get(operation.operationKey) ?? null

    const positiveReceipt = (row: (typeof rows)[number]) =>
      row.remotePks?.length === 1 &&
      receipts.some((receipt) => {
        if (
          (!link && !tags && !once && receipt.createIntentId !== row.id) ||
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
    // InvenTree answered 400 to every send of this line, and then didn't list it.
    const lineRefused =
      operation.kind === 'create_order_line' &&
      recorded?.reason === 'create_not_made' &&
      facts?.refused === true
    const conflict = (link && !settledLink) || lineRefused ? undefined : recorded
    // Recorded only once InvenTree said what the effect wrote is gone (`deleted-parent.service.ts`).
    const provenGone =
      conflict?.reason === 'attachment_parent_missing' ||
      conflict?.reason === 'part_missing' ||
      conflict?.reason === 'own_record_missing'
    const answered =
      conflict?.reason === 'create_not_made' || conflict?.reason === 'record_kept_as_found'
    // A tags conflict is recorded only by a read that settles the step, sent or not.
    // Nor does a read stop a step of an order that was sent, unless it proves how that ended.
    const ofOrder = conflict !== undefined && (once || isKeyedCreate(operation.kind))
    const settled =
      ((link || tags) && conflict !== undefined) || provenGone || answered || ofOrder || lineRefused
    const remotePks = [...new Set<string>(rows.flatMap((row) => row.remotePks ?? []))]
    const sent = rows.filter((row) => row.certainty !== 'none')
    // An order's status, or a key in use, can show that a refused send had been made already.
    const mayBeDone = received
      ? sent.some(barcodeTaken)
      : isOrderAction(operation.kind) && !facts?.unchangedBy
    const rejected =
      lineRefused ||
      (!conflict && !rows.some(positiveReceipt) && !mayBeDone && writeRefused(operation.kind, sent))
    const done = once && rows.some((row) => row.certainty === 'confirmed' || positiveReceipt(row))
    const unresolved =
      !settled &&
      !rejected &&
      !done &&
      rows.some(
        (row) =>
          row.certainty !== 'none' &&
          !(row.certainty === 'confirmed' && !transfer) &&
          !positiveReceipt(row),
      )
    const confirmed = rows.find(
      (row) => (row.certainty === 'confirmed' && !transfer) || positiveReceipt(row),
    )
    const certainty = unresolved ? 'unknown' : confirmed ? 'confirmed' : 'none'
    const scan = scans.get(operation.operationKey)
    return {
      rejected,
      // A link's refusal names the reply's own headings, not sent fields.
      refusedFields:
        rejected && operation.kind !== 'link_stock_barcode'
          ? refusedFields(rows.at(-1)!.responseBytes)
          : [],
      conflict: conflict?.reason ?? null,
      conflictAt: conflict?.createdAt ?? null,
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
      createIntentId: sent[0]?.id ?? null,
      foundDone: certainty === 'confirmed' && sent.every((row) => row.kind !== 'create'),
      verification: receipts.at(-1)?.outcome ?? null,
      linkFacts: link ? (linkFacts.get(operation.operationKey) ?? null) : null,
      tagsFacts: tags ? (tagsFacts.get(operation.operationKey) ?? null) : null,
      orderFacts: facts,
      dependencyUnconfirmed: false,
      recordDeleted: deleted.has(createdRecord({ kind: operation.kind, remotePks })),
      existingRecord: null,
      targetDeleted: false,
      ruledOutBy: null,
      parentDeleted: false,
      movedToPart: null,
      answerFacts: null,
    }
  })
  for (const state of states) {
    const sent = attempts.find((row) => row.id === state.createIntentId)
    if (state.certainty === 'unknown' && sent && takesAnswer(state)) {
      state.answerFacts = await answerFacts(client, runId, plan, {
        state,
        request: sent.requestBytes,
        sentAt: sent.createdAt,
        assessment: assessments.findLast((row) => row.operationKey === state.operationKey) ?? null,
      })
    }
  }
  const created = attributedCreatePks(states)
  const named = states.map((state) => ({
    ...state,
    existingRecord: existingRecord(
      plan,
      state.operationKey,
      conflicts.find((item) => item.operationKey === state.operationKey),
      created,
    ),
  }))
  const ruledOut = withUnmadeNeeds(plan, withDeletedTargets(plan, named, deleted))
  return withUnconfirmedDependencies(plan, ruledOut)
}

/**
 * A link, tags step, issue, completion or lost receive settles by its own reads (`stepRecovery`),
 * never by an answer.
 */
function takesAnswer({ kind, remotePks, orderFacts }: SupportedState) {
  const lostReceive = kind === 'create_stock' && orderFacts !== null && !remotePks.length
  return (
    kind !== 'link_stock_barcode' && kind !== 'stock_tags' && !isOrderAction(kind) && !lostReceive
  )
}

type CreateAttempt = Awaited<ReturnType<typeof selectSupportedCreateAttempts>>[number]
type Assessment = Awaited<ReturnType<typeof selectSupportedAssessments>>[number]
type Conflict = Awaited<ReturnType<typeof selectSupportedConflicts>>[number]

/**
 * A create whose reply gave no record takes the one the operator named, once a check of it matched
 * or they kept it as found. Each later rule then reads it as any create's own record.
 */
function withAnsweredRecord(
  row: CreateAttempt,
  assessments: readonly Assessment[],
  conflicts: readonly Conflict[],
): CreateAttempt {
  if (row.certainty === 'none' || row.remotePks?.length) {
    return row
  }
  const kept = conflicts.find(
    (item) => item.operationKey === row.operationKey && item.reason === 'record_kept_as_found',
  )
  const answer = assessments.find(
    (item) =>
      item.createIntentId === row.id &&
      (item.outcome === 'matches' || item.intentId === kept?.intentId),
  )
  return answer ? { ...row, remotePks: [answer.remotePk] } : row
}

/**
 * A write interrupted before its result was kept may have been sent, and only a result carries
 * PKs. An update or link can only have changed the record its saved request names, so it is
 * attributed to that record and can be checked; a create or upload names none.
 */
function withWriteTarget(row: CreateAttempt): CreateAttempt {
  if (row.outcome !== null) {
    return row
  }
  verifyBytes(row.requestBytes, row.requestDigest)
  const target = writeTarget(strictJson(row.requestBytes.toString('utf8')))
  return target === null ? row : { ...row, remotePks: [target] }
}

/** The records this run's journal proves deleted, from its own retained replies. */
export async function provenDeleted(client: Pool | PoolClient, runId: string) {
  const replies = await selectMissingReplies(client, runId)
  verifyReplies(replies)
  return deletedRecords(replies)
}

/**
 * The records any run of a source, or its files' pass, last found deleted. One a later read has again isn't among them.
 * Only what is shown uses this: a run settles its own steps by its own journal (`provenDeleted`).
 * `owned` are the records asked about that could have gone with their owner (`ownedRecords`).
 */
export async function lastFoundDeleted(
  client: Pool | PoolClient,
  source: { targetId: string; originalKey: string },
  owned: readonly TargetRecord[],
) {
  const missing = await selectSourceLooks(client, source, { statuses: [404] })
  verifyReplies(missing)
  const deleted = deletedRecords(missing)
  if (!deleted.pks.length) {
    return deleted
  }
  const pks = [...new Set([...deleted.pks, ...owned.map(({ pk }) => pk)])]
  const looks = await selectSourceLooks(client, source, { statuses: [200, 404], pks })
  verifyReplies(looks)
  return deletedRecords(looks)
}

type JournalledReply = Awaited<ReturnType<typeof selectMissingReplies>>[number]

function verifyReplies(replies: readonly JournalledReply[]) {
  for (const reply of replies) {
    if (!reply.responseDigest) {
      throw new DecodeError('supported_result_authority_missing')
    }
    verifyBytes(reply.requestBytes, reply.requestDigest)
    // A download's 404 can be too large for the journal to keep its body (`journalResponse`).
    if (reply.responseBytes) {
      verifyBytes(reply.responseBytes, reply.responseDigest)
    }
  }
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
