import type { PoolClient } from 'pg'
import {
  RELIED_OUTPUT_STALE,
  valueReason,
  valueText,
  type RevisionChangeDto,
} from '@invimport/contracts'
import { nextWriteKey } from '#/db/database.ts'
import { selectReliedValues } from './attempts/attempt-currentness.repository.ts'
import {
  notifyRevisionOnce,
  staleChanges,
  supersede,
  type RevisionContext,
} from './currentness.service.ts'
import type { LotValue } from './lot-values.ts'
import { valuesInForce } from './lot-values.service.ts'
import type { ValueWrite } from './value-notices.ts'

/** A value an output named that is no longer in force under the reference it named. */
interface BrokenReliance {
  id: string
  lineage: string
  lotId: string
  now: LotValue
}

async function brokenReliances(
  client: PoolClient,
  { capture, lotIds }: ValueWrite,
): Promise<BrokenReliance[]> {
  const live = capture.lots
    .filter((lot) => !lot.retired && lotIds.includes(lot.id))
    .map((lot) => lot.id)
  const relied = (await selectReliedValues(client, capture.id, live)).rows
  const values = await valuesInForce(client, capture, [...new Set(relied.map((row) => row.lot_id))])
  return relied.flatMap(({ id, lineage, lot_id: lotId, field, ref }) => {
    const now = values.get(lotId)![field]
    return now.ref === ref ? [] : [{ id, lineage, lotId, now }]
  })
}

/** Why the outputs are stale and who the notice names, by who changed the values. */
function changedBy(write: ValueWrite, broken: readonly BrokenReliance[]) {
  const origin: RevisionContext['origin'] = write.origin ?? { by: 'app' }
  if (origin.by !== 'operator') {
    return { origin, reason: 'source_superseded' as const }
  }
  const answered = broken.some((item) => write.answered?.includes(item.now.field))
  return {
    origin,
    reason: answered ? ('answer_received' as const) : ('operator_correction' as const),
  }
}

/**
 * What a lineage is told: the values its own outputs named, each once. One that named none only
 * relied on such an output, so it is told no value; the asker of an answer gets it from the answer.
 * Any other session gets the answer that set the value, one built on such an output included.
 */
export function relianceNotice(
  write: ValueWrite,
  broken: readonly BrokenReliance[],
  lineage: string,
): { reason: string; changes: RevisionChangeDto[] } | undefined {
  const named = broken.filter((item) => item.lineage === lineage)
  const answered = broken.some((item) => write.answered?.includes(item.now.field))
  const answer = write.answer && answered && lineage !== write.asker ? [write.answer.change] : []
  if (!named.length) {
    return { reason: RELIED_OUTPUT_STALE, changes: answer }
  }
  const untold = named.filter(
    (item) => lineage !== write.asker || !write.answered?.includes(item.now.field),
  )
  if (!untold.length) {
    return undefined
  }
  const values = [
    ...new Map(untold.map((item) => [`${item.lotId}:${item.now.field}`, item])).values(),
  ].map(({ lotId, now }) => ({
    lotId,
    lot: write.capture.lots.find((lot) => lot.id === lotId)?.label ?? lotId,
    field: now.field,
    ref: now.ref,
    to: valueText(now.field, now.value, now.from?.kind),
  }))
  return {
    reason: valueReason(values),
    changes: [
      ...answer,
      ...values.map(({ lotId, field, to, ref }) => ({
        kind: 'value' as const,
        lot_id: lotId,
        field,
        to,
        ref,
      })),
    ],
  }
}

/**
 * Makes stale each output that named a value no longer in force on these lots, and tells its
 * session the value now, in one item. A stale output names nothing current, so a later call finds
 * nothing left to tell. Says whether it made any stale, and which sessions it sent the answer.
 */
// TODO(#1569): an output that used a value without naming it isn't found.
export async function staleBrokenReliance(client: PoolClient, write: ValueWrite) {
  const broken = await brokenReliances(client, write)
  const answered: string[] = []
  if (!broken.length) {
    return { stale: false, answered }
  }
  const { capture } = write
  const { origin, reason } = changedBy(write, broken)
  const context = { origin, briefRevision: write.briefRevision ?? capture.revision }
  const rows = [...new Map(broken.map((item) => [item.id, item])).values()]
  const { relied } = await supersede(client, capture.id, rows, reason, context)
  const key = `value:${nextWriteKey(client)}`
  for (const lineage of [...relied.keys()].sort()) {
    const notice = relianceNotice(write, broken, lineage)
    if (!notice) {
      continue
    }
    const stale = await staleChanges(client, relied.get(lineage)!, reason)
    const sent = write.answer && notice.changes.includes(write.answer.change)
    const fields = [...new Set(['quantity' as const, ...(sent ? write.answer!.fields : [])])]
    await notifyRevisionOnce(
      client,
      lineage,
      `${key}:${lineage}`,
      { fields, reason: notice.reason, changes: [...notice.changes, ...stale] },
      context,
    )
    if (sent) {
      answered.push(lineage)
    }
  }
  return { stale: true, answered }
}
