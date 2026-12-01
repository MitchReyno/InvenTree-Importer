import { createHmac } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { and, asc, eq, gt } from 'drizzle-orm'
import type { SessionInboxItemDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { agentSessionInbox } from '#/agents/schema.ts'
import {
  acknowledgeSessionInbox,
  ackedSeq,
  deliverableInboxItem,
  deliverablePayload,
  INBOX_READ_LIMIT,
  pendingSessionInbox,
  releaseInboxItems,
} from '#/agents/tools/inbox.ts'
import { ToolRefusal } from '#/agents/tools/refusal.ts'
import { continuationOwed, owedModes } from '#/processing/match/modes.ts'
import type { LotGroup } from '#/processing/lot-groups.ts'
import { memberRunnable, memberWork } from './group-turn.ts'

/**
 * Delivery to a lot group's session (Mitch's decision, 2026-12-01): which lineages its turns read
 * and in what order, what is pending for it, how a turn's live steering and `read_inbox` hand items
 * over and acknowledge them per lineage, and when it is owed a turn in a mode it acknowledged.
 * The group's own lineage comes first; each runnable lot's own lineage follows, so a released
 * lot's items move with it; a lot Match holds gives nothing until its `match` item ends the wait.
 */
export async function deliveryLineages(client: PoolClient, group: LotGroup, started: boolean) {
  const lineages = [group.lineageId]
  for (const member of await memberWork(client, group.attemptId)) {
    if (await memberRunnable(client, group.attemptId, member, { started })) {
      lineages.push(member.jobId)
    }
  }
  return lineages
}

export async function groupPendingInbox(client: PoolClient, group: LotGroup, started = true) {
  let pending = 0
  for (const lineageId of await deliveryLineages(client, group, started)) {
    pending += await pendingSessionInbox(client, lineageId)
  }
  return pending
}

export class GroupDeliveries {
  #next = 0n
  readonly #byNumber = new Map<bigint, { lineageId: string; seq: bigint }>()
  readonly #given = new Map<string, bigint[]>()
  readonly #accepted = new Set<bigint>()

  /** The last sequence given on a lineage this turn, if any. */
  lastGiven(lineageId: string) {
    return this.#given.get(lineageId)?.at(-1)
  }

  give(lineageId: string, seq: bigint) {
    this.#next += 1n
    this.#byNumber.set(this.#next, { lineageId, seq })
    this.#given.set(lineageId, [...(this.#given.get(lineageId) ?? []), seq])
    return this.#next
  }

  accept(number: bigint) {
    const given = this.#byNumber.get(number)
    if (given) {
      this.#accepted.add(number)
    }
  }

  /** Each lineage's acknowledgement point: its accepted prefix of what this turn gave. */
  acknowledged() {
    const accepted = new Map<string, Set<bigint>>()
    for (const number of this.#accepted) {
      const given = this.#byNumber.get(number)!
      accepted.set(given.lineageId, (accepted.get(given.lineageId) ?? new Set()).add(given.seq))
    }
    const points: [string, bigint][] = []
    for (const [lineageId, seqs] of this.#given) {
      let upTo: bigint | undefined
      for (const seq of seqs) {
        if (!accepted.get(lineageId)?.has(seq)) {
          break
        }
        upTo = seq
      }
      if (upTo !== undefined) {
        points.push([lineageId, upTo])
      }
    }
    return points
  }
}

export async function nextGroupDelivery(pool: Pool, group: LotGroup, deliveries: GroupDeliveries) {
  return transaction(pool, async (client) => {
    await client.query(
      `SELECT 1 FROM public.capture_batch b JOIN public.agent_session_lineage l ON l.batch_id=b.id
       WHERE l.id=$1 FOR SHARE OF b`,
      [group.lineageId],
    )
    for (const lineageId of await deliveryLineages(client, group, true)) {
      const cursor = await client.query<{ acked_seq: string }>(
        'SELECT acked_seq FROM public.agent_session_cursor WHERE session_lineage_id=$1',
        [lineageId],
      )
      const after = deliveries.lastGiven(lineageId) ?? BigInt(cursor.rows[0]?.acked_seq ?? '0')
      const rows = await client.query<{ id: string; seq: string; kind: string; payload: unknown }>(
        `SELECT i.id, i.seq::text AS seq, i.kind, i.payload FROM public.agent_session_inbox i
         WHERE i.session_lineage_id=$1 AND i.seq > $2::bigint
           AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=i.id)
         ORDER BY i.seq LIMIT 1`,
        [lineageId, after.toString()],
      )
      const row = rows.rows[0]
      if (!row) {
        continue
      }
      await releaseInboxItems(client, [row.id])
      const payload = await deliverablePayload(client, row.kind, row.payload)
      const lot = lineageId === group.lineageId ? '' : `, lot ${await lotOfJob(client, lineageId)}`
      const number = deliveries.give(lineageId, BigInt(row.seq))
      return {
        text: `Inbox item ${row.id} (sequence ${row.seq}${lot}, ${row.kind}): ${JSON.stringify(payload)}`,
        seq: number,
      }
    }
    return undefined
  })
}

async function lotOfJob(client: PoolClient, jobId: string) {
  const rows = await client.query<{ subject_id: string }>(
    'SELECT subject_id FROM public.processing_job WHERE id=$1',
    [jobId],
  )
  return rows.rows[0]?.subject_id ?? jobId
}

export async function groupItemsPending(client: PoolClient, group: LotGroup) {
  return (await pendingSessionInbox(client, group.lineageId)) > 0
}

/**
 * Whether the session is owed a turn in a mode it acknowledged. A lot group is owed one only for a
 * lot it can work on now: a held lot's debt waits for its hold to end, so it never spins the group.
 */
export async function turnOwed(client: PoolClient, attemptId: string, group: LotGroup | undefined) {
  if (!group) {
    return continuationOwed(client, attemptId)
  }
  const runnable = new Set(await deliveryLineages(client, group, true))
  const lots = (await memberWork(client, attemptId))
    .filter((lot) => runnable.has(lot.jobId))
    .map((lot) => lot.lotId)
  return (await owedModes(client, attemptId, lots)).length > 0
}

/** What a lot group's `read_inbox` returned, by lineage: the last sequence it gave of each. */
interface GroupReadToken {
  attempt_id: string
  given: Record<string, string>
  /** A MAC under the session's channel key, so a token names only what a read really gave. */
  mac?: string
}

function readTokenMac(token: GroupReadToken, key: string) {
  const { mac: _mac, ...body } = token
  return createHmac('sha256', key).update(canonicalRecord(body)).digest('base64url')
}

function encodeReadToken(token: GroupReadToken, key: string) {
  const signed = { ...token, mac: readTokenMac(token, key) }
  return Buffer.from(canonicalRecord(signed), 'utf8').toString('base64url')
}

function decodeReadToken(text: string, attemptId: string, key: string): GroupReadToken {
  try {
    const token = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as GroupReadToken
    if (
      token.attempt_id === attemptId &&
      typeof token.mac === 'string' &&
      token.mac === readTokenMac(token, key) &&
      token.given &&
      typeof token.given === 'object' &&
      Object.values(token.given).every((seq) => /^\d{1,19}$/.test(seq))
    ) {
      return token
    }
  } catch {
    // Refused below.
  }
  throw new ToolRefusal(
    'validation_failed',
    'That read_token isn’t one this session’s read_inbox returned; pass the latest one.',
  )
}

/**
 * `read_inbox` for a lot group: acknowledges what the read its token came from gave, each
 * lineage up to the last item it gave (so a lost response's items come again), then returns the
 * group's own pending items and each runnable lot's in sequence, each lot's naming its lot. A lot
 * Match holds gives nothing until its `match` item ends the wait. The caller holds the batch's
 * share lock, as the items returned are given.
 */
export async function readGroupInbox(
  client: PoolClient,
  group: { attemptId: string; lineageId: string },
  lineages: readonly string[],
  lots: ReadonlyMap<string, string>,
  readToken: string | undefined,
  /** The session's channel key, which signs its tokens. */
  key: string,
) {
  let advanced = false
  if (readToken !== undefined) {
    const token = decodeReadToken(readToken, group.attemptId, key)
    for (const [lineageId, seq] of Object.entries(token.given)) {
      if (lineageId === group.lineageId || lots.has(lineageId)) {
        advanced = (await acknowledgeSessionInbox(client, lineageId, BigInt(seq))) || advanced
      }
    }
  }
  const items: SessionInboxItemDto[] = []
  const given: Record<string, string> = {}
  for (const lineageId of lineages) {
    if (items.length >= INBOX_READ_LIMIT) {
      break
    }
    const rows = await executeDatabaseQuery(
      queryDatabase(client)
        .select()
        .from(agentSessionInbox)
        .where(
          and(
            eq(agentSessionInbox.sessionLineageId, lineageId),
            gt(agentSessionInbox.seq, await ackedSeq(client, lineageId)),
            deliverableInboxItem(),
          ),
        )
        .orderBy(asc(agentSessionInbox.seq))
        .limit(INBOX_READ_LIMIT - items.length),
    )
    await releaseInboxItems(
      client,
      rows.map((row) => row.id),
    )
    const lotId = lots.get(lineageId)
    for (const row of rows) {
      items.push({
        id: row.id,
        seq: row.seq.toString(),
        kind: row.kind,
        payload: await deliverablePayload(client, row.kind, row.payload),
        created_at: row.createdAt.toISOString(),
        ...(lotId ? { lot_id: lotId } : {}),
      } as SessionInboxItemDto)
      given[lineageId] = row.seq.toString()
    }
  }
  return {
    items,
    advanced,
    readToken: encodeReadToken({ attempt_id: group.attemptId, given }, key),
  }
}
