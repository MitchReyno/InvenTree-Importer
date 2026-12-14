import { createHmac } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { and, asc, count, eq, gt, not, sql } from 'drizzle-orm'
import type { SessionInboxItemDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { agentSessionInbox } from '#/agents/schema.ts'
import {
  acknowledgeSessionInbox,
  type InboxAcknowledgement,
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
import { brokenBases } from '#/processing/identity-basis.ts'
import { crashLimited } from './crash-limit.ts'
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

export async function groupPendingInbox(client: PoolClient, group: LotGroup, activeTurn = false) {
  const lineages = await deliveryLineages(client, group, true)
  // The group lineage alone cannot wake a parked conversation.
  if (lineages.length === 1 && !activeTurn) {
    return 0
  }
  let pending = 0
  for (const lane of deliveryLanes(lineages)) {
    const conditions = await laneConditions(client, group.lineageId, lane)
    const [row] = await executeDatabaseQuery(
      queryDatabase(client).select({ total: count() }).from(agentSessionInbox).where(conditions),
    )
    pending += row.total
  }
  return pending
}

/**
 * Pending work may need a claim just to repair an identity. Once the claim has recorded
 * the stale basis, that lot's unread chat stays parked until it gets a fresh identity.
 */
export async function groupNeedsWake(client: PoolClient, group: LotGroup) {
  if ((await groupPendingInbox(client, group)) > 0) {
    return true
  }
  const pins = (await memberWork(client, group.attemptId)).flatMap(
    (member) => member.manifest.pinned_proposal_ids,
  )
  const broken = pins.length ? await brokenBases(client, pins) : []
  if (!broken.length) {
    return false
  }
  const missing = await client.query(
    `SELECT 1 FROM unnest($1::uuid[]) pin WHERE NOT EXISTS
       (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=pin) LIMIT 1`,
    [broken],
  )
  return Boolean(missing.rowCount)
}

/**
 * Whether an idle session has work with no new message, so the wake sweep queues it
 * (`queueSessionResume`): an item still pending for it, or, for a group, a broken pin to repair
 * (`groupNeedsWake`). A mode the session acknowledged and hasn't worked in is owed a turn too,
 * even with nothing left to deliver, as after a crash between the acknowledgement and the turn's
 * settlement. A crash-limited session (`crashLimited`) is owed nothing: only Start fresh continues
 * it. Session reads ask the same.
 */
export async function resumeOwed(
  client: PoolClient,
  attemptId: string,
  lineageId: string,
  group: LotGroup | undefined,
) {
  if (await crashLimited(client, attemptId)) {
    return false
  }
  const pending = group
    ? await groupNeedsWake(client, group)
    : (await pendingSessionInbox(client, lineageId)) > 0
  return pending || (await turnOwed(client, attemptId, group))
}

/**
 * Whether a queued resume has nothing to do, so its claim puts the session back in the state its
 * last turn left it in, without a turn (`runSessionTurn`): its only pending items were withdrawn
 * since it was queued, or for a group no runnable lot has any. A first turn requeued after a
 * startup timeout never reached the provider, so it still owes the session its opening; a mode the
 * session acknowledged is still owed a turn, whatever was withdrawn. Session reads ask the same.
 */
export async function resumeWithdrawn(
  client: PoolClient,
  session: {
    attemptId: string
    jobId: string
    turnCount: bigint
    startupTimeouts: number
    providerSessionId: string | null
  },
  group: LotGroup | undefined,
) {
  const openingOwed = session.startupTimeouts > 0 && session.providerSessionId === null
  return (
    session.turnCount > 0n &&
    !openingOwed &&
    (group
      ? (await groupPendingInbox(client, group)) === 0
      : await withdrawnOnly(client, session.jobId)) &&
    !(await turnOwed(client, session.attemptId, group))
  )
}

/** Whether every item above the lineage's cursor was withdrawn, and there is at least one. */
async function withdrawnOnly(client: PoolClient, lineageId: string) {
  const rows = await client.query<{ withdrawn: boolean }>(
    `SELECT count(*) > 0 AND bool_and(w.item_id IS NOT NULL) AS withdrawn
       FROM public.agent_session_inbox i
       LEFT JOIN public.agent_session_inbox_withdrawal w ON w.item_id=i.id
      WHERE i.session_lineage_id=$1
        AND i.seq > coalesce((SELECT c.acked_seq FROM public.agent_session_cursor c
                               WHERE c.session_lineage_id=$1),0)`,
    [lineageId],
  )
  return rows.rows[0]?.withdrawn === true
}

// The token and live-turn ledger use this key for group controls. All other keys are lineage UUIDs.
const CONTROLS = 'controls'

function deliveryLanes(lineages: readonly string[]) {
  return lineages.length === 1 ? [CONTROLS] : [CONTROLS, ...lineages]
}

async function laneConditions(
  client: PoolClient,
  groupId: string,
  lane: string,
  lastGiven?: bigint,
) {
  const controls = lane === CONTROLS
  const lineageId = controls ? groupId : lane
  const inbox = agentSessionInbox
  const controlItem = sql`(${inbox.kind}='revision' AND
    (coalesce(${inbox.payload}->'changes','[]'::jsonb) @> '[{"kind":"match_hold"}]'::jsonb
     OR coalesce(${inbox.payload}->'changes','[]'::jsonb) @> '[{"kind":"lot_left"}]'::jsonb))`
  const after = controls
    ? sql`coalesce((SELECT acked_seq FROM public.processing_group_control_cursor WHERE lineage_id=${groupId}),0)`
    : sql`${(await ackedSeq(client, lineageId)).toString()}::bigint`
  return and(
    eq(inbox.sessionLineageId, lineageId),
    gt(inbox.seq, after),
    lastGiven !== undefined ? gt(inbox.seq, lastGiven) : undefined,
    controls ? controlItem : lane === groupId ? not(controlItem) : undefined,
    deliverableInboxItem(),
  )
}

async function nextItems(
  client: PoolClient,
  groupId: string,
  lane: string,
  limit: number,
  lastGiven?: bigint,
) {
  const conditions = await laneConditions(client, groupId, lane, lastGiven)
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(agentSessionInbox)
      .where(conditions)
      .orderBy(asc(agentSessionInbox.seq))
      .limit(limit),
  )
}

export async function acknowledgeGroupLane(
  client: PoolClient,
  groupId: string,
  lane: string,
  upTo: bigint,
  holdsLot: boolean,
): Promise<InboxAcknowledgement> {
  if (lane === CONTROLS) {
    const result = await client.query(
      `INSERT INTO public.processing_group_control_cursor(lineage_id,acked_seq) VALUES($1,$2)
       ON CONFLICT(lineage_id) DO UPDATE SET acked_seq=excluded.acked_seq
       WHERE processing_group_control_cursor.acked_seq < excluded.acked_seq`,
      [groupId, upTo.toString()],
    )
    return result.rowCount ? 'cursor' : 'unchanged'
  }
  return lane === groupId || holdsLot ? acknowledgeSessionInbox(client, lane, upTo) : 'unchanged'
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
    const lineages = await deliveryLineages(client, group, true)
    for (const lane of deliveryLanes(lineages)) {
      const [row] = await nextItems(client, group.lineageId, lane, 1, deliveries.lastGiven(lane))
      if (!row) {
        continue
      }
      await releaseInboxItems(client, [row.id])
      const payload = await deliverablePayload(client, row.kind, row.payload)
      const lot =
        lane === CONTROLS || lane === group.lineageId ? '' : `, lot ${await lotOfJob(client, lane)}`
      const number = deliveries.give(lane, row.seq)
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
  // The widest change any lane's acknowledgement made: an applied `match` mode is Processing state.
  let acknowledged: InboxAcknowledgement = 'unchanged'
  if (readToken !== undefined) {
    const token = decodeReadToken(readToken, group.attemptId, key)
    for (const [lineageId, seq] of Object.entries(token.given)) {
      const lane = await acknowledgeGroupLane(
        client,
        group.lineageId,
        lineageId,
        BigInt(seq),
        lots.has(lineageId),
      )
      if (lane === 'modes' || acknowledged === 'unchanged') {
        acknowledged = lane
      }
    }
  }
  const items: SessionInboxItemDto[] = []
  const given: Record<string, string> = {}
  for (const lineageId of deliveryLanes(lineages)) {
    if (items.length >= INBOX_READ_LIMIT) {
      break
    }
    const rows = await nextItems(
      client,
      group.lineageId,
      lineageId,
      INBOX_READ_LIMIT - items.length,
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
    acknowledged,
    readToken: encodeReadToken({ attempt_id: group.attemptId, given }, key),
  }
}
