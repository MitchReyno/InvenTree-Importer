import type { Pool, PoolClient } from 'pg'
import { strictJson } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import { expectedAttachment } from '#/execution/attachments/expected-attachment.ts'
import { attachmentDifferences } from '#/execution/attachments/part-attachment-wire.ts'
import { responseObject, responsePk } from '#/execution/response.ts'
import {
  recordLost,
  type AnswerFacts,
  type AnswerState,
  type MatchingStock,
  type RecordCheck,
} from './create-answers.ts'
import { differingFields, replyRules } from './effects-evidence.ts'
import type { EffectsPlan } from './effects-plan.ts'
import {
  selectCheckReplies,
  selectNotMadeReads,
  selectPreparationReads,
  selectTakenRecords,
} from './lost-creates.repository.ts'
import { kindsOfModel } from './record-models.ts'
import { provenOlder, type StockHeldBefore } from './stock-age.ts'

type Client = Pool | PoolClient
type SentBody = Record<string, string | string[] | null | boolean>

/** The write an unknown effect's record would come from, and the latest check of that effect. */
export interface UnknownEffect {
  state: AnswerState & { operationKey: string }
  request: Buffer
  sentAt: Date
  assessment: {
    intentId: string
    metadataIntentId: string | null
    remotePk: string
    outcome: string
  } | null
}

/** The body a journalled stock create or other record create sent, empty for an upload. */
function sentBody(request: Buffer) {
  const { body } = strictJson(request.toString('utf8')) as { body?: SentBody }
  return body ?? {}
}

/** Works out what the operator can answer for one unknown effect. */
export async function answerFacts(
  client: Client,
  runId: string,
  plan: EffectsPlan,
  effect: UnknownEffect,
): Promise<AnswerFacts> {
  const lostStock = effect.state.kind === 'create_stock' && recordLost(effect.state)
  const heldBefore = lostStock ? await stockHeldBefore(client, runId) : new Set<string>()
  const facts = { sentAt: effect.sentAt, heldBefore }

  const check = await latestCheck(client, plan, effect, facts)
  const matching = lostStock
    ? await contradictingStock(client, runId, plan, effect, facts)
    : NO_STOCK_READ
  return { ...facts, check, ...matching }
}

const NO_STOCK_READ = { matchingStock: [], ruledOut: [], stockUnread: false }

/** The IDs of the stock items the run's own preparation listed or read. */
export async function stockHeldBefore(client: Client, runId: string): Promise<StockHeldBefore> {
  const held = new Set<string>()
  for (const row of (await selectPreparationReads(client, runId)).rows) {
    verifyBytes(row.intent_bytes, row.intent_digest)
    verifyBytes(row.receipt_bytes, row.receipt_digest)
    const { read } = strictJson(row.intent_bytes.toString('utf8')) as { read?: unknown }
    if (read === 'list_stock' || read === 'get_stock') {
      const receipt = strictJson(row.receipt_bytes.toString('utf8')) as {
        pk?: string
        pks?: string[]
      }
      for (const pk of [...(receipt.pks ?? []), ...(receipt.pk ? [receipt.pk] : [])]) {
        held.add(pk)
      }
    }
  }
  return held
}

interface Reply {
  requestBytes: Buffer
  requestDigest: Buffer
  status: number | null
  responseBytes: Buffer | null
  responseDigest: Buffer | null
}

/** One retained reply as a record, or why it isn't one. */
function repliedRecord(reply: Reply | undefined, pk: string) {
  if (!reply?.responseBytes || !reply.responseDigest) {
    return reply?.status === 404 ? ('missing' as const) : ('unreadable' as const)
  }
  verifyBytes(reply.requestBytes, reply.requestDigest)
  verifyBytes(reply.responseBytes, reply.responseDigest)
  if (reply.status !== 200) {
    return reply.status === 404 ? ('missing' as const) : ('unreadable' as const)
  }
  return recordRow(reply.responseBytes, pk) ?? ('unreadable' as const)
}

/** A read's body as the record it asked for, or null when it isn't that. */
export function recordRow(bytes: Buffer, pk: string) {
  try {
    const row = responseObject(bytes)
    return responsePk(row.pk) === pk ? row : null
  } catch {
    return null
  }
}

/** What the latest check of the effect read, or null when none did or it matched. */
async function latestCheck(
  client: Client,
  plan: EffectsPlan,
  effect: UnknownEffect,
  facts: Pick<AnswerFacts, 'sentAt' | 'heldBefore'>,
): Promise<RecordCheck | null> {
  const { assessment, state } = effect
  if (!assessment || assessment.outcome === 'matches') {
    return null
  }
  const { intentId, metadataIntentId, remotePk } = assessment
  const replies = await selectCheckReplies(client, [
    ...new Set([intentId, metadataIntentId ?? intentId]),
  ])
  const own = replies.find((reply) => reply.intentId === (metadataIntentId ?? intentId))
  const file = metadataIntentId
    ? replies.find((reply) => reply.intentId === intentId && intentId !== metadataIntentId)
    : undefined
  const seen = { intentId, remotePk }
  const row = repliedRecord(own, remotePk)
  if (typeof row === 'string') {
    return { ...seen, found: row, fields: [] }
  }

  const fields = differences(plan, effect, own!, row, file)
  if (fields === null) {
    return { ...seen, found: 'unreadable', fields: [] }
  }
  // A record the write itself named is its own, wherever it is now.
  if (state.remotePks.length === 0) {
    if (fields.some((field) => OWNER_FIELDS.has(field))) {
      return { ...seen, found: 'elsewhere', fields }
    }
    const age = { pk: remotePk, created: row.creation_date }
    if (state.kind === 'create_stock' && provenOlder(age, facts.sentAt, facts.heldBefore)) {
      return { ...seen, found: 'older', fields: [] }
    }
  }
  return fields.length ? { ...seen, found: 'differs', fields } : null
}

/** The fields that say which Part or stock item a record is on. */
const OWNER_FIELDS: ReadonlySet<string> = new Set(['part', 'model_type', 'model_id'])

/** The sent fields the record holds other values for; null when its file couldn't be read. */
function differences(
  plan: EffectsPlan,
  { state, request }: UnknownEffect,
  own: Reply,
  row: Record<string, unknown>,
  file: Reply | undefined,
) {
  // No download at all means the record named no file, which is itself a difference.
  const fileSeen = !file || file.status === 200 || file.status === 404
  if (state.kind === 'part_image') {
    return fileSeen ? ['image'] : null
  }
  const { partPk } = strictJson(own.requestBytes.toString('utf8')) as { partPk?: string }
  const wire = partPk ? expectedAttachment(plan, state, partPk) : null
  if (wire) {
    const fields = attachmentDifferences(row, wire)
    if (fields.length) {
      return fields
    }
    return fileSeen ? ['attachment'] : null
  }
  return differingFields(row, sentBody(request), replyRules(plan.version, state.kind, state))
}

/**
 * The stock items read for the latest "nothing was made" that contradict it: equal to what was
 * sent, no other effect's, not proven older than the send and not ruled out.
 */
async function contradictingStock(
  client: Client,
  runId: string,
  plan: EffectsPlan,
  { state, request }: UnknownEffect,
  facts: Pick<AnswerFacts, 'sentAt' | 'heldBefore'>,
) {
  const reads = (await selectNotMadeReads(client, runId)).filter(
    (read) => read.operationKey === state.operationKey,
  )
  const latest = reads.at(-1)
  if (!latest) {
    return NO_STOCK_READ
  }
  const ruledOut = latest.ruledOutPks ?? []
  const made = reads.filter((read) => read.recoveryId === latest.recoveryId)
  const items = made
    .flatMap((read) => {
      const pk = itemRead(read.requestBytes)
      const row = pk === null || ruledOut.includes(pk) ? null : repliedRecord(read, pk)
      return row === null || typeof row === 'string' ? [] : [{ pk: pk!, row }]
    })
    .filter(({ pk, row }) => mayBeSent(plan, request, { pk, row }, facts))

  const taken = await takenRecords(
    client,
    { targetId: plan.targetId, runId, operationKey: state.operationKey, kind: state.kind },
    items.map(({ pk }) => pk),
  )
  const matchingStock = items
    .filter(({ pk }) => !taken.has(pk))
    .map(({ pk, row }) => shown(pk, row))
  // Read through with nothing to contradict it, the answer would have settled the create.
  return { ruledOut, matchingStock, stockUnread: matchingStock.length === 0 }
}

/** The step the reads of single items name, which `contradictingStock` looks for. */
export const ITEM_STEP = 'may_be_sent'

function itemRead(request: Buffer) {
  const { step, pk } = strictJson(request.toString('utf8')) as { step?: unknown; pk?: unknown }
  return step === ITEM_STEP && typeof pk === 'string' ? pk : null
}

/**
 * Whether a stock item, or a list's row for one, may be what the create that sent `request` made.
 * A list's row can lack a field that was sent; only an item's own read must hold them all.
 */
export function mayBeSent(
  plan: Pick<EffectsPlan, 'version'>,
  request: Buffer,
  { pk, row }: { pk: string; row: Record<string, unknown> },
  facts: Pick<AnswerFacts, 'sentAt' | 'heldBefore'>,
  from: 'item' | 'list' = 'item',
) {
  const rules = replyRules(plan.version, 'create_stock', { certainty: 'unknown' })
  const differing = differingFields(row, sentBody(request), rules)
  return (
    !provenOlder({ pk, created: row.creation_date }, facts.sentAt, facts.heldBefore) &&
    differing.every((field) => from === 'list' && !(field in row))
  )
}

function shown(pk: string, row: Record<string, unknown>): MatchingStock {
  const text = (value: unknown) =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : ''

  return {
    pk,
    quantity: text(row.quantity),
    location: text(row.location) || null,
    batch: text(row.batch),
    created: text(row.creation_date),
  }
}

/** Which of `pks` another effect on the target already has, for the record this kind makes. */
export async function takenRecords(
  client: Client,
  scope: { targetId: string; runId: string; operationKey: string; kind: string },
  pks: string[],
) {
  const kinds = kindsOfModel(scope.kind)
  if (!pks.length || !kinds.length) {
    return new Set<string>()
  }
  const taken = await selectTakenRecords(client, { ...scope, kinds }, pks)
  return new Set(taken.rows.map((row) => row.pk))
}

/**
 * Whether another effect already has the record an answer names. An effect whose own write named
 * its record shares it with whatever made it, so only a record found by hand is asked about.
 */
export async function namedRecordTaken(
  client: Client,
  runId: string,
  plan: Pick<EffectsPlan, 'targetId'>,
  state: AnswerState & { operationKey: string },
  remotePk: string,
) {
  if (state.remotePks.length) {
    return false
  }
  const { operationKey, kind } = state
  const scope = { targetId: plan.targetId, runId, operationKey, kind }
  return (await takenRecords(client, scope, [remotePk])).has(remotePk)
}

/** The Part a lost stock create was sent for. */
export function sentPart(request: Buffer) {
  const { part } = sentBody(request)
  return typeof part === 'string' ? part : null
}
