import { createHmac } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { SessionInboxItemDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import {
  ackedSeq,
  acknowledgeSessionInbox,
  type InboxAcknowledgement,
  deliverablePayload,
  INBOX_READ_LIMIT,
  settlingSessionInbox,
  wakingSessionInbox,
  releaseInboxItems,
} from '#/agents/tools/inbox.service.ts'
import { ToolRefusal } from '#/agents/tools/refusal.ts'
import { continuationOwed, identitySources, owedModes } from '#/processing/match/modes.service.ts'
import type { LotGroup } from '#/processing/lot-groups.service.ts'
import { brokenBases } from '#/processing/identity-basis.service.ts'
import type { StageHolds } from '#/processing/field-questions.service.ts'
import { memberRunnable, memberWork, type MemberWork } from './group/group-turn.service.ts'
import {
  jobSubject,
  anyFreshProposal,
  lineageBatchId,
  watchedAttemptState,
} from '#/processing/reads.service.ts'
import { publish } from './session-transition.service.ts'
import { TurnAttemptNotRunning } from './slots.service.ts'
import {
  selectGroupLaneCursor,
  selectLaneItems,
  selectLanePendingCount,
  selectWithdrawnOnly,
  upsertGroupLaneCursor,
  type LaneFilter,
} from './group/group-lanes.repository.ts'
import {
  lockLineageBatch,
  selectAckedSeqs,
  selectDeliverableAfter,
} from '#/agents/tools/inbox.repository.ts'

/** Precomputed group facts reused within one read transaction. */
export interface PreparedGroupDelivery {
  work?: readonly MemberWork[]
  lineages?: readonly string[]
}

/**
 * Delivery to a lot group's session (Mitch's decision, 2026-12-01): which lineages its turns read
 * and in what order, what is pending for it, how a turn's live steering and `read_inbox` hand items
 * over and acknowledge them per lineage, and when it is owed a turn in a mode it acknowledged.
 * The group's own lineage comes first; each runnable lot's own lineage follows, so a released
 * lot's items move with it, except chat naming this session; a lot Match holds gives nothing until
 * its `match` item ends the wait.
 */
export async function deliveryLineages(
  client: PoolClient,
  group: LotGroup,
  work?: readonly MemberWork[],
  holds?: StageHolds,
) {
  const lineages = [group.lineageId]
  for (const member of work ?? (await memberWork(client, group.attemptId))) {
    if (await memberRunnable(client, group.attemptId, member, { holds })) {
      lineages.push(member.jobId)
    }
  }
  return lineages
}

/**
 * The group's pending items: every one for a session in a turn, and for a parked one only those
 * that may wake it now, or those `counting` says. Value notices settle across every lineage it
 * reads, so edits to several of its lots wake it once.
 */
export async function groupPendingInbox(
  client: PoolClient,
  group: LotGroup,
  activeTurn = false,
  prepared?: PreparedGroupDelivery,
  counting: 'pending' | 'waking' | 'settling' = activeTurn ? 'pending' : 'waking',
) {
  const lineages = prepared?.lineages ?? (await deliveryLineages(client, group, prepared?.work))
  // The group lineage alone cannot wake a parked conversation.
  if (lineages.length === 1 && !activeTurn) {
    return 0
  }
  let pending = 0
  for (const lane of deliveryLanes(lineages)) {
    const [row] = await selectLanePendingCount(
      client,
      await laneFilter(client, group, lane),
      lineages,
    )
    pending += row[counting]
  }
  return pending
}

/**
 * Pending work may need a claim just to repair an identity. Once the claim has recorded
 * the stale basis, that lot's unread chat stays parked until it gets a fresh identity.
 */
export async function groupNeedsWake(
  client: PoolClient,
  group: LotGroup,
  prepared?: PreparedGroupDelivery,
) {
  if ((await groupPendingInbox(client, group, false, prepared)) > 0) {
    return true
  }
  const work = prepared?.work ?? (await memberWork(client, group.attemptId))
  const sources: string[] = []
  for (const member of work) {
    sources.push(...(await identitySources(client, member.lotId)))
  }
  const broken = sources.length ? await brokenBases(client, sources) : []
  if (!broken.length) {
    return false
  }
  const missing = await anyFreshProposal(client, broken)
  return Boolean(missing.rowCount)
}

/**
 * Whether an idle session has work with no new message, so the wake sweep queues it
 * (`queueSessionResume`): an item still pending for it, or, for a group, a broken pin to repair
 * (`groupNeedsWake`). A mode the session acknowledged and hasn't worked in is owed a turn too,
 * even with nothing left to deliver, as after a crash between the acknowledgement and the turn's
 * settlement. A value notice counts once it has settled (`wakingInboxItem`). Session reads ask the
 * same.
 */
export async function resumeOwed(
  client: PoolClient,
  attemptId: string,
  lineageId: string,
  group: LotGroup | undefined,
  prepared?: PreparedGroupDelivery,
) {
  const pending = group
    ? await groupNeedsWake(client, group, prepared)
    : (await wakingSessionInbox(client, lineageId, attemptId)) > 0
  return pending || (await turnOwed(client, attemptId, group, prepared))
}

/**
 * Whether an idle session that isn't owed a turn yet holds value notices still settling, which will
 * wake it: every other pending item would have, or waits for another turn (`wakingInboxItem`).
 * Session reads show it as waiting for them.
 */
export async function noticesSettling(
  client: PoolClient,
  attemptId: string,
  lineageId: string,
  group: LotGroup | undefined,
  prepared?: PreparedGroupDelivery,
) {
  const pending = group
    ? await groupPendingInbox(client, group, false, prepared, 'settling')
    : await settlingSessionInbox(client, lineageId, attemptId)
  return pending > 0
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
  prepared?: PreparedGroupDelivery,
) {
  const openingOwed = session.startupTimeouts > 0 && session.providerSessionId === null
  return (
    session.turnCount > 0n &&
    !openingOwed &&
    (group
      ? (await groupPendingInbox(client, group, false, prepared)) === 0
      : await withdrawnOnly(client, session.jobId, session.attemptId)) &&
    !(await turnOwed(client, session.attemptId, group, prepared))
  )
}

/** Whether every item above the cursor for this session was withdrawn, and there is at least one. */
async function withdrawnOnly(client: PoolClient, lineageId: string, attemptId: string) {
  const rows = await selectWithdrawnOnly(client, lineageId, attemptId)
  return rows.rows[0]?.withdrawn === true
}

// The token and live-turn ledger use this key for group controls. All other keys are lineage UUIDs.
const CONTROLS = 'controls'

function deliveryLanes(lineages: readonly string[]) {
  return lineages.length === 1 ? [CONTROLS] : [CONTROLS, ...lineages]
}

/** The group session reading its lanes. */
type GroupReader = Pick<LotGroup, 'attemptId' | 'lineageId'>

/** The lane's read, with the cursor a lot lane's items are counted from. */
async function laneFilter(
  client: PoolClient,
  group: GroupReader,
  lane: string,
  lastGiven?: bigint,
): Promise<LaneFilter> {
  const groupId = group.lineageId
  const controls = lane === CONTROLS
  const lineageId = controls ? groupId : lane
  return {
    reader: group.attemptId,
    groupId,
    lineageId,
    controls,
    ackedSeq: controls ? null : await ackedSeq(client, lineageId),
    lastGiven,
    groupLane: lane === groupId,
  }
}

async function nextItems(
  client: PoolClient,
  group: GroupReader,
  lane: string,
  limit: number,
  lastGiven?: bigint,
) {
  return selectLaneItems(client, await laneFilter(client, group, lane, lastGiven), limit)
}

export async function acknowledgeGroupLane(
  client: PoolClient,
  group: GroupReader,
  lane: string,
  upTo: bigint,
  holdsLot: boolean,
): Promise<InboxAcknowledgement> {
  if (lane === CONTROLS) {
    const result = await upsertGroupLaneCursor(client, group.lineageId, upTo.toString())
    return result.rowCount ? 'cursor' : 'unchanged'
  }
  return lane === group.lineageId || holdsLot
    ? acknowledgeSessionInbox(client, lane, group.attemptId, upTo)
    : 'unchanged'
}

/** What a turn was given and what its CLI took, by lane: a lineage, or a group's controls. */
export class TurnDeliveries {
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

  /** The lanes this turn gave an item from. */
  lanes() {
    return [...this.#given.keys()]
  }

  /**
   * Each lane's acknowledgement point: its accepted prefix of what this turn gave. Items up to
   * a lane's cursor in `cursors` count as accepted, as the agent read them for itself.
   */
  acknowledged(cursors: ReadonlyMap<string, bigint> = new Map()) {
    const accepted = new Map<string, Set<bigint>>()
    for (const number of this.#accepted) {
      const given = this.#byNumber.get(number)!
      accepted.set(given.lineageId, (accepted.get(given.lineageId) ?? new Set()).add(given.seq))
    }
    const points: [string, bigint][] = []
    for (const [lineageId, seqs] of this.#given) {
      let upTo: bigint | undefined
      const cursor = cursors.get(lineageId) ?? 0n
      for (const seq of seqs.filter((given) => given > cursor)) {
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

/** The session a turn runs: a lot group's, or its job's own. */
export interface DeliverySession {
  attemptId: string
  jobId: string
  group?: LotGroup
}

/** An item to give, by the lane it is counted in. */
interface LaneItem {
  lane: string
  seq: bigint
  text: string
  /** A message given for the first time, which open histories show. */
  delivered: boolean
}

function itemText(row: { id: string; seq: bigint; kind: string }, payload: unknown, lot = '') {
  return `Inbox item ${row.id} (sequence ${row.seq}${lot}, ${row.kind}): ${JSON.stringify(payload)}`
}

/**
 * The next item for the turn. It counts as given only once its transaction has committed, so a
 * read that fails, or whose commit's answer is lost, gives the same item again. A turn whose
 * attempt no longer runs is read nothing: `TurnAttemptNotRunning`.
 */
export async function nextTurnDelivery(
  pool: Pool,
  session: DeliverySession,
  deliveries: TurnDeliveries,
) {
  const next = await transaction(pool, async (client) => {
    // Under the batch's share lock, so an ungroup either withdraws an item first or keeps it, and
    // a cancel, which locks the batch, is either seen here or waits until the item is read.
    const lineageId = session.group?.lineageId ?? session.jobId
    await lockLineageBatch(client, lineageId)
    const [attempt] = await watchedAttemptState(client, session.attemptId)
    if (attempt?.state !== 'running') {
      throw new TurnAttemptNotRunning()
    }
    const item = session.group
      ? await nextGroupItem(client, session.group, deliveries)
      : await nextOwnItem(client, session, deliveries)
    if (item?.delivered) {
      const { rows } = await lineageBatchId(client, lineageId)
      await publish(client, rows[0]!.batch_id, 'session_changed')
    }
    return item
  })
  return next && { text: next.text, seq: deliveries.give(next.lane, next.seq) }
}

async function nextOwnItem(
  client: PoolClient,
  { attemptId, jobId }: DeliverySession,
  deliveries: TurnDeliveries,
): Promise<LaneItem | undefined> {
  // Read each time: the agent may have acknowledged more through read_inbox since.
  const acked = await ackedSeq(client, jobId)
  const lastGiven = deliveries.lastGiven(jobId) ?? 0n
  const after = acked > lastGiven ? acked : lastGiven
  const [row] = await selectDeliverableAfter(client, jobId, attemptId, after.toString())
  if (!row) {
    return undefined
  }
  const delivered = await releaseInboxItems(client, [row.id])
  // Given as read_inbox gives it: no reading of evidence removed since.
  const payload = await deliverablePayload(client, row.kind, row.payload)
  return { lane: jobId, seq: row.seq, text: itemText(row, payload), delivered }
}

async function nextGroupItem(
  client: PoolClient,
  group: LotGroup,
  deliveries: TurnDeliveries,
): Promise<LaneItem | undefined> {
  const lineages = await deliveryLineages(client, group)
  for (const lane of deliveryLanes(lineages)) {
    const [row] = await nextItems(client, group, lane, 1, deliveries.lastGiven(lane))
    if (!row) {
      continue
    }
    const delivered = await releaseInboxItems(client, [row.id])
    const payload = await deliverablePayload(client, row.kind, row.payload)
    const lot =
      lane === CONTROLS || lane === group.lineageId ? '' : `, lot ${await lotOfJob(client, lane)}`
    return { lane, seq: row.seq, text: itemText(row, payload, lot), delivered }
  }
  return undefined
}

/** How far each lane is acknowledged already, as by `read_inbox` during the turn. */
async function laneCursors(client: PoolClient, session: DeliverySession, lanes: string[]) {
  const cursors = new Map<string, bigint>()
  const lineages = lanes.filter((lane) => lane !== CONTROLS)
  if (lineages.length > 0) {
    const { rows } = await selectAckedSeqs(client, lineages)
    for (const row of rows) {
      cursors.set(row.session_lineage_id, BigInt(row.acked_seq))
    }
  }
  if (session.group && lanes.includes(CONTROLS)) {
    const { rows } = await selectGroupLaneCursor(client, session.group.lineageId)
    cursors.set(CONTROLS, BigInt(rows[0]?.acked_seq ?? 0))
  }
  return cursors
}

/**
 * Acknowledges what the CLI took of the items a finished turn gave. An item it refused, and those
 * after it in the same inbox, stay pending for a later turn.
 */
export async function acknowledgeDeliveries(
  client: PoolClient,
  session: DeliverySession,
  deliveries: TurnDeliveries,
) {
  const { attemptId, group } = session
  const points = deliveries.acknowledged(await laneCursors(client, session, deliveries.lanes()))
  if (!group) {
    for (const [lineageId, upTo] of points) {
      await acknowledgeSessionInbox(client, lineageId, attemptId, upTo)
    }
    return
  }
  // Only the group's own lineage and lots it still holds: a lot that left took its pending items,
  // except chat naming this session, to its next one, which acknowledges them itself.
  const held = new Set([
    group.lineageId,
    ...(await memberWork(client, attemptId)).map((member) => member.jobId),
  ])
  for (const [lane, upTo] of points) {
    await acknowledgeGroupLane(client, group, lane, upTo, held.has(lane))
  }
}

async function lotOfJob(client: PoolClient, jobId: string) {
  const rows = await jobSubject(client, jobId)
  return rows.rows[0]?.subject_id ?? jobId
}

/**
 * Whether the session is owed a turn in a mode it acknowledged. A lot group is owed one only for a
 * lot it can work on now: a held lot's debt waits for its hold to end, so it never spins the group.
 */
export async function turnOwed(
  client: PoolClient,
  attemptId: string,
  group: LotGroup | undefined,
  prepared?: PreparedGroupDelivery,
) {
  if (!group) {
    return continuationOwed(client, attemptId)
  }
  const work = prepared?.work ?? (await memberWork(client, attemptId))
  const runnable = new Set(prepared?.lineages ?? (await deliveryLineages(client, group, work)))
  const lots = work.filter((lot) => runnable.has(lot.jobId)).map((lot) => lot.lotId)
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
  group: GroupReader,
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
        group,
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
  let delivered = false
  for (const lineageId of deliveryLanes(lineages)) {
    if (items.length >= INBOX_READ_LIMIT) {
      break
    }
    const rows = await nextItems(client, group, lineageId, INBOX_READ_LIMIT - items.length)
    const gaveMessage = await releaseInboxItems(
      client,
      rows.map((row) => row.id),
    )
    delivered ||= gaveMessage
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
    delivered,
    readToken: encodeReadToken({ attempt_id: group.attemptId, given }, key),
  }
}
