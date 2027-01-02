import { conforms, type SessionRevisionV2Dto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { check, fc } from '@invimport/test-kit/sequence'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type { Pool, PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { briefFailures } from '#/db/brief-failures.ts'
import { decisionModes, outcomeRecord } from '#/processing/match/outcome.ts'
import type { LotGroup } from '#/processing/lot-groups.service.ts'
import { acknowledgeSessionInbox } from '#/agents/tools/inbox.service.ts'
import { manualClock, useSystemClock, withClock } from '#test/support/clocks.ts'
import { GROUP, LOTS, membership } from '#test/support/fake-lot-group.ts'
import { fakeLotWork, lotInput, outcomeRow } from '#test/support/fake-lot-work.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import type { Row } from '#test/support/fake-tables.ts'
import { startLogCapture } from '#test/support/logs.ts'
import {
  acknowledgeDeliveries,
  acknowledgeGroupLane,
  deliveryLineages,
  groupNeedsWake,
  groupPendingInbox,
  nextTurnDelivery,
  type DeliverySession,
  readGroupInbox,
  resumeOwed,
  resumeWithdrawn,
  TurnDeliveries,
  turnOwed,
} from './lot-delivery.service.ts'
import { deliveryLoop } from './session-adapters.ts'
import { TurnAttemptNotRunning } from './slots.service.ts'
import { watchAttempt } from './turn/attempt-watch.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]
const PIN = testId('8', 1)
const KEY = 'c'.repeat(32)
const group: LotGroup = {
  attemptId: GROUP.attempt,
  lineageId: GROUP.lineage,
  stage: 'research',
  lotsPerSession: 3,
}
/** A lot worked on by a session of its own, which no group holds. */
const OWN = {
  attempt: testId('a', 2),
  job: testId('2', 9),
  lot: testId('1', 9),
  input: testId('3', 9),
  command: testId('4', 9),
}
const ownSession: DeliverySession = { attemptId: OWN.attempt, jobId: OWN.job }
const groupSession: DeliverySession = { attemptId: GROUP.attempt, jobId: GROUP.lineage, group }
/** The changes that say which lots the group can work on; they have a lane of their own. */
const HOLD: SessionRevisionV2Dto = {
  schema_version: 'bench-intake-revision/2',
  fields: ['identity'],
  reason: 'Match is asking the operator about this lot.',
  changes: [{ kind: 'match_hold', lot_id: SECOND.lot }],
  source: { kind: 'match' },
  brief_revision: '1',
}

/** A group of three lots Match has cleared, whose work rests on one identity, and its inboxes. */
async function world() {
  const state = {
    /** The identity's basis no longer holds, and whether a claim has recorded that. */
    broken: false,
    recorded: false,
    /** The lots with a mode applied and not yet worked in. */
    owed: new Set<string>(),
  }
  const withdrawn = new Set<unknown>()
  const cursors = new Map<unknown, bigint>()
  const items = () => fake.tables.agent_session_inbox!
  const control = ({ payload }: Row) =>
    ((payload as { changes?: { kind: string }[] }).changes ?? []).some(({ kind }) =>
      ['match_hold', 'lot_left'].includes(kind),
    )
  /**
   * What `laneConditions` lets through: `[lineage, cursor or group, last given]`. No item here names
   * a session, so `inbox_item_reads` gives each to any reader.
   */
  const lane = (text: string, [lineage, from, given]: unknown[]) => {
    const controls = text.includes('processing_group_control_cursor')
    const after = controls ? (cursors.get('controls') ?? 0n) : BigInt(String(from))
    const last = text.includes('"seq" > $3') ? BigInt(String(given)) : 0n
    return items().filter(
      (row) =>
        row.session_lineage_id === lineage &&
        BigInt(String(row.seq)) > after &&
        BigInt(String(row.seq)) > last &&
        (!controls || control(row)) &&
        (!text.includes('not (') || !control(row)) &&
        !withdrawn.has(row.id),
    )
  }
  const released: unknown[] = []
  const fake = fakeLotWork({
    pins: [PIN],
    tables: {
      agent_session_cursor: [],
      agent_session_ack: [],
      processing_match_outcome: LOTS.map(({ lot }) =>
        outcomeRow(outcomeRecord(lot, 1n, { kind: 'clear' }, decisionModes('new_part', undefined))),
      ),
    },
    routes: [
      // `lockLineageBatch`
      { match: 'JOIN public.agent_session_lineage l ON l.batch_id=b.id', reply: () => [{}] },
      // `selectAckedSeqs`
      {
        match: 'SELECT session_lineage_id, acked_seq::text FROM public.agent_session_cursor',
        reply: ([ids]) =>
          fake.tables
            .agent_session_cursor!.filter((row) =>
              (ids as unknown[]).includes(row.session_lineage_id),
            )
            .map((row) => ({ ...row, acked_seq: String(row.acked_seq) })),
      },
      // `selectInputManifests`
      {
        match: 'SELECT id, manifest_bytes, manifest_digest FROM public.processing_input',
        reply: ([ids]) =>
          fake.tables.processing_input!.filter(({ id }) => (ids as unknown[]).includes(id)),
      },
      // `selectFailingProposals`: a stale row counts only where the caller asks for them
      {
        match: 'WITH RECURSIVE scoped(id)',
        reply: ([, , withStale]) =>
          state.broken || (withStale && state.recorded) ? [{ root: PIN, id: PIN }] : [],
      },
      // `selectAnyFreshProposal`
      { match: 'SELECT 1 FROM unnest($1::uuid[]) pin', reply: () => (state.recorded ? [] : [{}]) },
      // `selectOwedModes` and `selectContinuationOwed`
      {
        match: 'SELECT inbox_item_id, lot_id FROM public.processing_attempt_mode',
        reply: ([, lots]) =>
          [...state.owed]
            .filter((lot) => (lots as string[] | null)?.includes(lot) ?? true)
            .map((lot) => ({ inbox_item_id: testId('7', 1), lot_id: lot })),
      },
      {
        match: 'SELECT EXISTS (SELECT 1 FROM public.processing_attempt_mode pm',
        reply: () => [{ owed: state.owed.size > 0 }],
      },
      // `selectLanePendingCount` or `selectPendingCount`, then `selectLaneItems`
      {
        match: /^select count\(\*\), count\(\*\) FILTER .* from "agent_session_inbox"/s,
        reply: (values, text) => {
          // The wake rule's own values come first, in the select list.
          const where = text.slice(text.lastIndexOf('from "agent_session_inbox"'))
          const before = Number(/\$(\d+)/.exec(where)![1]) - 1
          const own = where.replace(/\$(\d+)/g, (_, n: string) => `$${Number(n) - before}`)
          const { length } = lane(own, values.slice(before))
          // No item here is a value notice, so each may wake a session (`wakingInboxItem`).
          return [[length, length]]
        },
      },
      {
        match: /^select "id", .* from "agent_session_inbox"/s,
        reply: (values, text) =>
          lane(text, [...values])
            .slice(0, Number(values.at(-1)))
            .map((row) => [
              row.id,
              row.session_lineage_id,
              row.seq,
              row.kind,
              row.payload,
              row.idempotency_key,
              row.actor_id,
              row.created_at,
              row.expected_attempt_id,
              row.source_record_key,
              row.source_capture_revision,
            ]),
      },
      // `selectWithdrawnOnly`, whose first two values are `wakingInboxItem`'s periods. No item here
      // is a value notice, so every one not withdrawn may wake the session.
      {
        match: 'bool_or(w.item_id IS NOT NULL)',
        reply: ([, , lineage]) => {
          const [cursor] = fake.find('agent_session_cursor', { session_lineage_id: lineage })
          const after = items().filter(
            ({ seq, session_lineage_id }) =>
              session_lineage_id === lineage &&
              BigInt(String(seq)) > BigInt(String(cursor?.acked_seq ?? 0)),
          )
          return [{ withdrawn: after.length > 0 && after.every(({ id }) => withdrawn.has(id)) }]
        },
      },
      // `insertItemReleases`
      {
        match: 'INSERT INTO public.agent_session_inbox_release',
        reply: ([ids]) => {
          released.push(...(ids as unknown[]))
          // No item here names a session, so none is a message.
          return [{ message: false }]
        },
      },
      // `selectGroupLaneCursor`
      {
        match: 'SELECT acked_seq::text FROM public.processing_group_control_cursor',
        reply: () =>
          cursors.has('controls') ? [{ acked_seq: String(cursors.get('controls')) }] : [],
      },
      // `upsertGroupLaneCursor`
      {
        match: 'INSERT INTO public.processing_group_control_cursor',
        reply: ([, seq]) => {
          const moved = BigInt(String(seq)) > (cursors.get('controls') ?? 0n)
          if (moved) {
            cursors.set('controls', BigInt(String(seq)))
          }
          return { rows: [], rowCount: moved ? 1 : 0 }
        },
      },
      // `selectAcknowledgedMatchItems`: no `match` item was among them
      { match: "c.change->>'kind'='match'", reply: () => [] },
      // `selectJobSubject`
      {
        match: 'SELECT subject_id FROM public.processing_job WHERE id=$1',
        reply: ([id]) => fake.find('processing_job', { id }),
      },
    ],
  })
  const {
    processing_job: jobs,
    processing_attempt: attempts,
    agent_session: sessions,
  } = fake.tables
  jobs!.push({
    ...fake.find('processing_job', { id: FIRST.job })[0],
    id: OWN.job,
    subject_id: OWN.lot,
    current_attempt_id: OWN.attempt,
  })
  attempts!.push({
    ...attempts![0],
    id: OWN.attempt,
    job_id: OWN.job,
    input_id: OWN.input,
    command_id: OWN.command,
  })
  fake.tables.processing_attempt_lot!.push(membership(OWN.attempt, OWN.job, OWN.input))
  const { bytes, digest } = lotInput(OWN.lot)
  fake.tables.processing_input!.push({
    id: OWN.input,
    manifest_bytes: bytes,
    manifest_digest: digest,
  })
  sessions!.push({
    ...sessions![0],
    id: testId('f', 2),
    attempt_id: OWN.attempt,
    session_lineage_id: OWN.job,
  })
  const client = await fake.pool.connect()
  /** Adds the next item to a lineage's inbox. */
  const add = (lineage: string, payload: object = { text: 'Look again.' }) => {
    const seq = items().filter((row) => row.session_lineage_id === lineage).length + 1
    const id = testId('7', items().length + 1)
    const kind = 'changes' in payload ? 'revision' : 'chat'
    items().push({
      id,
      session_lineage_id: lineage,
      seq: String(seq),
      kind,
      payload,
      idempotency_key: id,
      actor_id: kind === 'chat' ? FAKE_BINDING.actorId : null,
      created_at: '2026-01-01 00:00:00+00',
      expected_attempt_id: null,
      source_record_key: null,
      source_capture_revision: null,
    })
    return id
  }
  /** Match asks about the lot, so its work waits. */
  const hold = (lot: string) => {
    fake.find('processing_match', { lot_id: lot })[0]!.state = 'question'
  }
  const lineages = () => deliveryLineages(client, group)
  const lots = new Map(LOTS.map(({ job, lot }) => [job, lot]))
  const readInbox = async (token?: string, held = lots) =>
    readGroupInbox(client, group, await lineages(), held, token, KEY)
  /** What a cancel commits, as `updateCancelledAttempt` does. */
  const cancel = (id: string) => {
    fake.find('processing_attempt', { id })[0]!.state = 'cancelled'
  }
  const cursorOf = (lineage: string) =>
    String(fake.find('agent_session_cursor', { session_lineage_id: lineage })[0]?.acked_seq ?? 0)
  return {
    ...fake,
    add,
    cancel,
    client,
    cursorOf,
    hold,
    lineages,
    pending: (active = false) => groupPendingInbox(client, group, active),
    readInbox,
    released,
    state,
    withdrawn,
  }
}

/**
 * What happens at one database call: a timeout before it runs, a connection lost once it has, or
 * a refusal no retry passes.
 */
type CallFault = 'none' | 'timeout' | 'lost' | 'refused'

/**
 * A pool whose every call first asks `next` what happens to it, by its statement. A connection
 * lost once COMMIT has run is a commit whose answer never came. The rows stay as the statements
 * left them: all a delivery read writes is a release, which `insertItemReleases` in
 * `tools/inbox.repository.ts` keeps once per item (`ON CONFLICT DO NOTHING`).
 */
function faultyPool(pool: Pool, next: (statement: string) => CallFault): Pool {
  const call = async <T>(statement: string, work: () => Promise<T>) => {
    const fault = next(statement)
    if (fault === 'timeout') {
      throw Object.assign(new Error('canceling statement due to statement timeout'), {
        code: '57014',
      })
    }
    if (fault === 'refused') {
      throw Object.assign(new Error('permission denied'), { code: '42501' })
    }
    const answer = await work()
    if (fault === 'lost') {
      throw new Error('Connection terminated unexpectedly')
    }
    return answer
  }
  const connect = async () => {
    const client = await call('connect', () => pool.connect())
    const query = client.query.bind(client) as (...given: unknown[]) => Promise<unknown>
    const faulty = {
      query: (...given: unknown[]) => {
        const text = (given[0] as { text?: string }).text ?? String(given[0])
        return call(text, () => query(...given))
      },
    }
    return Object.assign(Object.create(client), faulty) as PoolClient
  }
  return { connect } as unknown as Pool
}

/** Whether a statement selects inbox items, for either kind of session. */
const selectsItems = (statement: string) => /^select .* from "agent_session_inbox"/s.test(statement)

describe('lot-delivery.service', () => {
  describe('what a group is told', () => {
    test('is its own inbox, then that of each lot it can work on', async () => {
      const { hold, lineages } = await world()
      hold(SECOND.lot)

      assert.deepEqual(await lineages(), [GROUP.lineage, FIRST.job, THIRD.job])
    })

    test('counts as pending while a lot can run, or its turn is under way', async () => {
      const { add, hold, pending, withdrawn } = await world()
      assert.strictEqual(await pending(), 0)
      add(GROUP.lineage)
      add(GROUP.lineage, HOLD)
      add(FIRST.job)
      withdrawn.add(add(SECOND.job))
      assert.strictEqual(await pending(), 3)

      hold(FIRST.lot)
      assert.strictEqual(await pending(), 2)
      hold(SECOND.lot)
      hold(THIRD.lot)
      assert.strictEqual(await pending(), 0, 'every lot waits')
      assert.strictEqual(await pending(true), 1, 'the controls alone')
    })
  })

  describe('waking an idle session', () => {
    test('a group wakes for an item, or once to repair an identity', async () => {
      const { add, client, state } = await world()
      const wakes = () => groupNeedsWake(client, group)
      assert.isFalse(await wakes())

      state.broken = true
      assert.isTrue(await wakes())
      state.recorded = true
      assert.isFalse(await wakes(), 'a claim has recorded it')

      Object.assign(state, { broken: false, recorded: false })
      add(SECOND.job)
      assert.isTrue(await wakes())
    })

    test('a one-lot session wakes for its own item', async () => {
      const { add, client, withdrawn } = await world()
      const owed = () => resumeOwed(client, testId('a', 2), FIRST.job, undefined)
      assert.isFalse(await owed())

      const item = add(FIRST.job)
      assert.isTrue(await owed())
      withdrawn.add(item)
      assert.isFalse(await owed())
    })

    test('either is owed a turn in a mode it acknowledged, a held lot’s aside', async () => {
      const { client, hold, state } = await world()
      const owed = (held?: LotGroup) => turnOwed(client, GROUP.attempt, held)
      assert.deepEqual([await owed(), await owed(group)], [false, false])

      state.owed.add(FIRST.lot)
      assert.deepEqual([await owed(), await owed(group)], [true, true])
      assert.isTrue(await resumeOwed(client, GROUP.attempt, GROUP.lineage, group))

      hold(FIRST.lot)
      assert.isFalse(await owed(group))
    })
  })

  describe('a queued resume with nothing left to do', () => {
    const session = {
      attemptId: GROUP.attempt,
      jobId: FIRST.job,
      turnCount: 1n,
      startupTimeouts: 0,
      providerSessionId: 'provider-1',
    }

    test('is one whose items were all withdrawn', async () => {
      const { add, client, state, withdrawn } = await world()
      const over = (change = {}) => resumeWithdrawn(client, { ...session, ...change }, undefined)
      assert.isFalse(await over(), 'nothing was withdrawn')

      withdrawn.add(add(FIRST.job))
      assert.isTrue(await over())
      assert.isFalse(await over({ turnCount: 0n }), 'its first turn')
      const opening = { startupTimeouts: 1, providerSessionId: null }
      assert.isFalse(await over(opening), 'its opening never arrived')
      assert.isTrue(await over({ ...opening, providerSessionId: 'provider-1' }))

      state.owed.add(FIRST.lot)
      assert.isFalse(await over(), 'a mode is owed a turn')
      state.owed.clear()
      add(FIRST.job)
      assert.isFalse(await over(), 'one item still stands')
    })

    test('is a group’s once no lot it can work on has any', async () => {
      const { add, client, hold } = await world()
      const over = () => resumeWithdrawn(client, session, group)
      assert.isTrue(await over())

      add(FIRST.job)
      assert.isFalse(await over())
      hold(FIRST.lot)
      assert.isTrue(await over())
    })
  })

  describe('steering a live turn', () => {
    test('gives one item at a time, the controls first, each lot’s naming its lot', async () => {
      const { add, pool, released } = await world()
      const given = new TurnDeliveries()
      const items = [
        add(GROUP.lineage),
        add(GROUP.lineage, HOLD),
        add(THIRD.job),
        add(FIRST.job),
        add(FIRST.job, { text: 'And again.' }),
      ]
      const texts: string[] = []
      for (let next = await nextTurnDelivery(pool, groupSession, given); next;) {
        texts.push(next.text)
        assert.strictEqual(next.seq, BigInt(texts.length))
        next = await nextTurnDelivery(pool, groupSession, given)
      }

      assert.deepEqual(texts, [
        `Inbox item ${items[1]} (sequence 2, revision): ${JSON.stringify(HOLD)}`,
        `Inbox item ${items[0]} (sequence 1, chat): {"text":"Look again."}`,
        `Inbox item ${items[3]} (sequence 1, lot ${FIRST.lot}, chat): {"text":"Look again."}`,
        `Inbox item ${items[4]} (sequence 2, lot ${FIRST.lot}, chat): {"text":"And again."}`,
        `Inbox item ${items[2]} (sequence 1, lot ${THIRD.lot}, chat): {"text":"Look again."}`,
      ])
      assert.sameMembers(released, items)
    })

    test('gives an item again when the answer to its commit is lost', async () => {
      const { add, pool } = await world()
      const given = new TurnDeliveries()
      const item = add(FIRST.job)
      const faults: CallFault[] = ['lost']
      const dropping = faultyPool(pool, (statement) =>
        statement === 'COMMIT' ? (faults.shift() ?? 'none') : 'none',
      )

      await expect(nextTurnDelivery(dropping, groupSession, given)).rejects.toThrow(
        'Connection terminated',
      )
      assert.lengthOf(faults, 0)
      const next = await nextTurnDelivery(dropping, groupSession, given)
      assert.include(next?.text, item)
      assert.strictEqual(next?.seq, 1n)
      assert.isUndefined(await nextTurnDelivery(dropping, groupSession, given))
    })

    /** What one database call does, and which lane an item reaches just before it. */
    const CALL = fc.record({
      fault: fc.oneof(
        { weight: 120, arbitrary: fc.constant<CallFault>('none') },
        { weight: 10, arbitrary: fc.constant<CallFault>('timeout') },
        { weight: 10, arbitrary: fc.constant<CallFault>('lost') },
        { weight: 2, arbitrary: fc.constant<CallFault>('refused') },
      ),
      arrives: fc.oneof(
        { weight: 12, arbitrary: fc.constant(undefined) },
        { weight: 1, arbitrary: fc.constantFrom('controls', 'group', 'lot') },
      ),
    })
    /** What the CLI does with an item: takes it, leaves it for a later turn, or its write fails. */
    const WRITE = fc.oneof(
      { weight: 12, arbitrary: fc.constant('taken' as const) },
      { weight: 3, arbitrary: fc.constant('left' as const) },
      { weight: 3, arbitrary: fc.constant('failed' as const) },
    )

    /** What one read of the attempt's state does. */
    const WATCH = fc.oneof(
      { weight: 3, arbitrary: fc.constant('read' as const) },
      { weight: 1, arbitrary: fc.constant('timeout' as const) },
    )
    test('through any brief failures, arrivals and cancel, a turn is given each item once and in order, and what it refused is given again', async () => {
      await check(
        'intake/brief-inbox-reads',
        'default',
        [
          fc.array(CALL, { maxLength: 60 }),
          // Whether each commit's answer is lost, which few of the calls would otherwise be.
          fc.array(fc.boolean(), { maxLength: 8 }),
          fc.array(WRITE, { maxLength: 12 }),
          fc.boolean(),
          // How many calls the turn makes before the operator cancels it, if they do.
          fc.option(fc.nat({ max: 60 }), { freq: 2, nil: undefined }),
          fc.array(WATCH, { maxLength: 12 }),
        ],
        async (calls, commits, writes, grouped, cancelAfter, watched) => {
          const time = manualClock()
          const logs = startLogCapture()
          try {
            await withClock(time.clock, async () => {
              const { add, cancel, client, pool } = await world()
              const session = grouped ? groupSession : ownSession
              const lanes = { controls: [] as string[], group: [] as string[], lot: [] as string[] }
              const arrive = (lane: keyof typeof lanes) => {
                if (!grouped) {
                  lanes.lot.push(add(OWN.job))
                  return
                }
                const lineage = lane === 'lot' ? FIRST.job : GROUP.lineage
                lanes[lane].push(lane === 'controls' ? add(lineage, HOLD) : add(lineage))
              }
              arrive('group')
              arrive('lot')
              const left = [...calls]
              const lostCommits = [...commits]
              let ends = false
              let made = 0
              let cancelled = false
              // While a delivery holds the batch (`lockLineageBatch`), a cancel waits (`lockBatch`).
              let locked = false
              // Counted, not asserted: the loop would report a throw here as the turn's failure.
              let lateReads = 0
              let lateItems = 0
              const faulty = faultyPool(pool, (statement) => {
                made += 1
                if (cancelAfter !== undefined && made > cancelAfter && !locked) {
                  cancel(session.attemptId)
                  cancelled = true
                }
                locked =
                  !['connect', 'COMMIT', 'ROLLBACK'].includes(statement) &&
                  (locked || statement.includes('FOR SHARE OF b'))
                // `transaction` drops the client when its rollback fails, and throws the first error.
                if (statement === 'ROLLBACK') {
                  return 'none'
                }
                lateReads += ends || (cancelled && selectsItems(statement)) ? 1 : 0
                const { fault, arrives } = left.shift() ?? { fault: 'none', arrives: undefined }
                if (arrives) {
                  arrive(arrives as keyof typeof lanes)
                }
                ends = fault === 'refused'
                return fault === 'none' && statement === 'COMMIT' && lostCommits.shift()
                  ? 'lost'
                  : fault
              })
              const given = new TurnDeliveries()
              const reads = briefFailures({ failed: 'retrying', recovered: 'recovered' })
              const sent: string[] = []
              const refused = new Set<string>()
              const answers = [...writes]
              const failures: unknown[] = []
              const turn = new AbortController()
              const watches = [...watched]
              const watching = watchAttempt(
                session.attemptId,
                async () => {
                  if (watches.shift() === 'timeout') {
                    throw Object.assign(new Error('timed out'), { code: '57014' })
                  }
                  return [{ state: cancelled ? 'cancelled' : 'running' }]
                },
                turn.signal,
                () => turn.abort(),
              )
              const stop = deliveryLoop(
                {
                  // Ends a cancelled turn as `runSessionTurn` does.
                  nextDelivery: async () => {
                    try {
                      return await reads.attempt(() => nextTurnDelivery(faulty, session, given))
                    } catch (error) {
                      if (error instanceof TurnAttemptNotRunning) {
                        turn.abort()
                        return undefined
                      }
                      throw error
                    }
                  },
                  onDelivered: (seq) => given.accept(seq),
                },
                async (text) => {
                  const item = /^Inbox item (\S+)/.exec(text)![1]!
                  sent.push(item)
                  lateItems += cancelled ? 1 : 0
                  const answer = answers.shift() ?? 'taken'
                  if (answer === 'failed') {
                    ends = true
                    throw new Error('the CLI refused the write')
                  }
                  if (answer === 'left') {
                    refused.add(item)
                  }
                  return answer === 'taken'
                },
                turn.signal,
                (error) => failures.push(error),
              )
              // Ends with the turn, or once polls find nothing more to fail, arrive or give.
              for (let idle = 0; idle < 3 && failures.length === 0 && !turn.signal.aborted;) {
                const before = sent.length
                await nextTurn()
                time.advance(500)
                await nextTurn()
                idle = left.length + lostCommits.length > 0 || sent.length > before ? 0 : idle + 1
              }
              const stopped = turn.signal.aborted
              turn.abort()
              await stop()
              await watching

              assert.isTrue(cancelled || !stopped, 'only a cancel stops the turn')
              assert.strictEqual(lateItems, 0, 'nothing is given once the turn is cancelled')
              assert.strictEqual(lateReads, 0, 'nothing is read once the turn must end')
              assert.lengthOf(failures, ends ? 1 : 0)
              if (ends) {
                assert.match(String(failures[0]), /permission denied|the CLI refused the write/)
              }
              const ended = ends || cancelled
              for (const items of Object.values(lanes)) {
                const got = sent.filter((item) => items.includes(item))
                const due = ended ? items.slice(0, got.length) : items
                assert.deepEqual(got, due, 'each lane is given in order, once')
              }
              if (ended) {
                return
              }

              await acknowledgeDeliveries(client, session, given)
              const later = new TurnDeliveries()
              const again: string[] = []
              for (let next = await nextTurnDelivery(pool, session, later); next;) {
                again.push(/^Inbox item (\S+)/.exec(next.text)![1]!)
                next = await nextTurnDelivery(pool, session, later)
              }
              for (const items of Object.values(lanes)) {
                const first = items.findIndex((item) => refused.has(item))
                assert.deepEqual(
                  again.filter((item) => items.includes(item)),
                  first < 0 ? [] : items.slice(first),
                  'the next turn is given each lane from its first refused item',
                )
              }
            })
          } finally {
            logs.stop()
          }
        },
      )
    })

    test('a refused item stays pending for the next turn, with those after it', async () => {
      const { add, client, cursorOf, pool } = await world()
      const items = [add(OWN.job), add(OWN.job), add(OWN.job)]
      const given = new TurnDeliveries()
      for (const taken of [true, false, true]) {
        const next = await nextTurnDelivery(pool, ownSession, given)
        if (taken) {
          given.accept(next!.seq)
        }
      }
      await acknowledgeDeliveries(client, ownSession, given)
      assert.strictEqual(cursorOf(OWN.job), '1')

      const next = await nextTurnDelivery(pool, ownSession, new TurnDeliveries())
      assert.include(next?.text, items[1])
    })

    test('a group’s first control stays pending when it is refused, with those after it', async () => {
      const { add, client, pool } = await world()
      const first = add(GROUP.lineage, HOLD)
      add(GROUP.lineage, HOLD)
      const given = new TurnDeliveries()
      await nextTurnDelivery(pool, groupSession, given)
      const second = await nextTurnDelivery(pool, groupSession, given)
      given.accept(second!.seq)

      // No control has been acknowledged yet, so the lane has no cursor row to read.
      await acknowledgeDeliveries(client, groupSession, given)

      const later = new TurnDeliveries()
      const next = await nextTurnDelivery(pool, groupSession, later)
      assert.include(next?.text, first)

      // Taken this time, they move the lane from no cursor at all.
      const last = await nextTurnDelivery(pool, groupSession, later)
      later.accept(next!.seq)
      later.accept(last!.seq)
      await acknowledgeDeliveries(client, groupSession, later)
      assert.isUndefined(await nextTurnDelivery(pool, groupSession, new TurnDeliveries()))
    })

    test('a refused item the agent read for itself holds nothing back', async () => {
      const { add, client, cursorOf, pool } = await world()
      add(OWN.job)
      const given = new TurnDeliveries()
      await nextTurnDelivery(pool, ownSession, given)
      await acknowledgeSessionInbox(client, OWN.job, OWN.attempt, 1n)
      add(OWN.job)
      const next = await nextTurnDelivery(pool, ownSession, given)
      given.accept(next!.seq)

      await acknowledgeDeliveries(client, ownSession, given)
      assert.strictEqual(cursorOf(OWN.job), '2')
    })

    test('a refused control the agent read for itself holds no later control back', async () => {
      const { add, client, pool } = await world()
      add(GROUP.lineage, HOLD)
      const given = new TurnDeliveries()
      await nextTurnDelivery(pool, groupSession, given)
      await acknowledgeGroupLane(client, group, 'controls', 1n, true)
      add(GROUP.lineage, HOLD)
      const next = await nextTurnDelivery(pool, groupSession, given)
      given.accept(next!.seq)

      await acknowledgeDeliveries(client, groupSession, given)
      assert.isUndefined(await nextTurnDelivery(pool, groupSession, new TurnDeliveries()))
    })

    test('a turn whose attempt was cancelled is given nothing', async () => {
      const { add, cancel, pool, released } = await world()
      let selected = 0
      const counting = faultyPool(pool, (statement) => {
        selected += selectsItems(statement) ? 1 : 0
        return 'none'
      })
      const next = (session: DeliverySession) =>
        nextTurnDelivery(counting, session, new TurnDeliveries())
      for (const session of [ownSession, groupSession]) {
        add(session.group ? FIRST.job : session.jobId)
        selected = 0
        await next(session)
        assert.isAbove(selected, 0, 'a running turn’s items are read')
      }
      released.length = 0
      selected = 0
      for (const session of [ownSession, groupSession]) {
        cancel(session.attemptId)
        await expect(next(session)).rejects.toBeInstanceOf(TurnAttemptNotRunning)
      }
      assert.strictEqual(selected, 0)
      assert.lengthOf(released, 0)
    })

    test('acknowledges each inbox up to its first item the provider did not take', () => {
      const given = new TurnDeliveries()
      const numbers = [
        given.give('a', 1n),
        given.give('b', 1n),
        given.give('a', 2n),
        given.give('a', 4n),
        given.give('c', 7n),
      ]
      assert.deepEqual(given.acknowledged(), [])
      assert.strictEqual(given.lastGiven('a'), 4n)
      assert.isUndefined(given.lastGiven('d'))

      for (const index of [0, 3, 4]) {
        given.accept(numbers[index]!)
      }
      given.accept(99n)
      assert.deepEqual(given.acknowledged(), [
        ['a', 1n],
        ['c', 7n],
      ])

      given.accept(numbers[2]!)
      assert.deepEqual(given.acknowledged(), [
        ['a', 4n],
        ['c', 7n],
      ])
    })

    test('an acknowledgement moves its own cursor, and a lot’s only while it is held', async () => {
      const { add, client, cursorOf, find, pending } = await world()
      add(GROUP.lineage, HOLD)
      add(FIRST.job)
      const acknowledge = (lane: string, holds = true) =>
        acknowledgeGroupLane(client, group, lane, 1n, holds)

      assert.strictEqual(await acknowledge('controls'), 'cursor')
      assert.strictEqual(await acknowledge('controls'), 'unchanged')
      assert.strictEqual(cursorOf(GROUP.lineage), '0', 'the group’s own is another')

      assert.strictEqual(await acknowledge(FIRST.job, false), 'unchanged')
      assert.strictEqual(await pending(), 1)
      assert.strictEqual(await acknowledge(FIRST.job), 'cursor')
      assert.strictEqual(cursorOf(FIRST.job), '1')
      assert.deepEqual(
        find('agent_session_ack', { session_lineage_id: FIRST.job }).map((row) => row.attempt_id),
        [GROUP.attempt],
      )
      assert.strictEqual(await pending(), 0)
    })
  })

  describe('read_inbox', () => {
    test('gives the same items until its token comes back, then what followed', async () => {
      const { add, cursorOf, readInbox } = await world()
      const items = [add(GROUP.lineage, HOLD), add(FIRST.job), add(THIRD.job)]

      const first = await readInbox()
      assert.strictEqual(first.acknowledged, 'unchanged')
      assert.deepEqual(
        first.items.map(({ id, lot_id, seq }) => [id, seq, lot_id]),
        [
          [items[0], '1', undefined],
          [items[1], '1', FIRST.lot],
          [items[2], '1', THIRD.lot],
        ],
      )
      assert.deepInclude(first.items[1], {
        kind: 'chat',
        payload: { text: 'Look again.' },
        created_at: '2026-01-01T00:00:00.000Z',
      })
      assert.isTrue(first.items.every((item) => conforms('SessionInboxItem', item)))
      assert.deepEqual((await readInbox()).items, first.items)

      const later = add(FIRST.job)
      const second = await readInbox(first.readToken)
      assert.strictEqual(second.acknowledged, 'cursor')
      assert.deepEqual(
        second.items.map(({ id }) => id),
        [later],
      )
      assert.deepEqual([FIRST.job, THIRD.job].map(cursorOf), ['1', '1'])
    })

    test('says what an acknowledgement changed, though its last lot has left', async () => {
      const { add, cursorOf, readInbox } = await world()
      add(FIRST.job)
      add(THIRD.job)
      const { readToken } = await readInbox()

      const { acknowledged } = await readInbox(readToken, new Map([[FIRST.job, FIRST.lot]]))

      assert.strictEqual(acknowledged, 'cursor')
      assert.deepEqual([FIRST.job, THIRD.job].map(cursorOf), ['1', '0'])
    })

    test('stops at twenty items, and leaves the rest for the next', async () => {
      const { add, readInbox } = await world()
      for (let n = 0; n < 15; n += 1) {
        add(FIRST.job)
        add(SECOND.job)
      }

      const { items, readToken } = await readInbox()
      assert.lengthOf(items, 20)
      assert.strictEqual(items.at(-1)!.lot_id, SECOND.lot)
      assert.lengthOf((await readInbox(readToken)).items, 10)
    })

    test('refuses a token it did not give this session', async () => {
      const { add, cursorOf, readInbox } = await world()
      add(FIRST.job)
      const { readToken } = await readInbox()
      const change = (work: (token: Record<string, unknown>) => void) => {
        const token = JSON.parse(String(Buffer.from(readToken, 'base64url'))) as Row
        work(token)
        return Buffer.from(JSON.stringify(token)).toString('base64url')
      }

      for (const token of [
        'not-a-token',
        change((token) => (token.given = { [FIRST.job]: '9' })),
        change((token) => (token.attempt_id = testId('a', 2))),
        change((token) => delete token.mac),
      ]) {
        await expect(readInbox(token), token).rejects.toMatchObject({ code: 'validation_failed' })
      }
      assert.strictEqual(cursorOf(FIRST.job), '0')
      assert.strictEqual((await readInbox(change(() => {}))).acknowledged, 'cursor')
    })
  })
})
