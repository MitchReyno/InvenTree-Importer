import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { fakeTables, type Row, type Tables } from '#test/support/fake-tables.ts'
import type { SupervisorFence } from '#/agents/supervisor-fence.service.ts'
import {
  claimSessionSlot,
  MAX_SESSION_SLOTS,
  recordSlotTurn,
  recordTurnChild,
  releaseSessionSlot,
  requireTurnOwned,
  sessionSlotsToSpare,
  SlotLockBusy,
  TurnAttemptNotRunning,
} from './slots.service.ts'

useSystemClock()

const CONFIG = FAKE_BINDING as unknown as ProcessingConfig
const { actorId, targetContextId, targetId } = FAKE_BINDING
const session = (n: number) => testId('a', n)
const job = (n: number) => testId('2', n)
const FENCE: SupervisorFence = {
  actorId,
  backendPid: 41_207,
  backendStartMicros: '1795592604243857',
}

/**
 * An operator's `count` queued sessions, the first oldest, each with its own job, and the
 * `limit` they saved, if any.
 */
async function world(count = 3, limit?: number) {
  const ids = Array.from({ length: count }, (_, index) => index + 1)
  const tables: Tables = {
    agent_slot: [],
    agent_settings:
      limit === undefined
        ? []
        : [
            {
              actor_id: actorId,
              target_id: targetId,
              target_context_id: targetContextId,
              session_concurrency: limit,
            },
          ],
    agent_session: ids.map((n) => ({
      attempt_id: session(n),
      session_state: 'queued',
      queued_since: `2026-01-01T00:0${n}:00.000Z`,
    })),
    processing_attempt: ids.map((n) => ({ id: session(n), job_id: job(n), state: 'running' })),
    processing_job: ids.map((n) => ({
      id: job(n),
      subject_id: testId('1', n),
      current_attempt_id: session(n),
    })),
  }
  const state = {
    /** The slot rows another transaction holds. */
    locked: false,
    /** The connections holding the supervisor lock: this worker's own. */
    holders: [{ pid: FENCE.backendPid, started: FENCE.backendStartMicros }],
    /** The attempts a lot group's other lots still name. */
    grouped: [] as string[],
  }
  const turns: unknown[][] = []
  /** Another attempt takes the `n`th session's job. */
  const replace = (n: number) => {
    const next = session(9)
    tables.processing_attempt!.push({ id: next, job_id: job(n), state: 'running' })
    find('processing_job', { id: job(n) })[0]!.current_attempt_id = next
  }
  const find = (table: string, change: Row) =>
    tables[table]!.filter((row) =>
      Object.entries(change).every(([key, value]) => row[key] === value),
    )
  const fake = fakeTables(
    tables,
    [
      // `lockActorSlots` and `requireSupervisorFence`
      { match: 'SELECT pg_advisory_xact_lock', reply: () => [] },
      {
        match: 'SELECT pg_try_advisory_xact_lock_shared',
        reply: () => [{ taken: true }],
      },
      {
        match: 'FROM pg_locks held',
        reply: () => state.holders,
      },
      // `selectClaimedSlotCount`
      {
        match: /^select count\(\*\)::int from "agent_slot"/,
        reply: () => [[tables.agent_slot!.filter((row) => row.attempt_id !== null).length]],
      },
      // `lockFreeSlot`, which skips the rows another claim holds
      {
        match: /for update skip locked$/,
        reply: () =>
          state.locked
            ? []
            : tables
                .agent_slot!.filter((row) => row.attempt_id === null)
                .slice(0, 1)
                .map((row) => [row.slot_index]),
      },
      // `selectQueuedAhead`, for live lot work no gate holds: older than `mine`, and without a slot.
      // An Examine lead session, which the query puts first, is not among this world's.
      {
        match: /^select "agent_session"\."attempt_id" from "agent_session" .*not exists/s,
        reply: (values) => {
          const mine = values.find((value) =>
            tables.agent_session!.some((row) => row.attempt_id === value),
          )
          const since = find('agent_session', { attempt_id: mine })[0]?.queued_since ?? '9'
          return tables
            .agent_session!.filter(
              (row) =>
                row.session_state === 'queued' &&
                String(row.queued_since) < String(since) &&
                !find('agent_slot', { attempt_id: row.attempt_id }).length,
            )
            .map((row) => [row.attempt_id])
        },
      },
      // `selectGroupedCurrentMember`
      {
        match: 'JOIN public.processing_lot_group g ON g.attempt_id=m.attempt_id',
        reply: ([id]) => (state.grouped.includes(String(id)) ? [{}] : []),
      },
      // `lockTurnSlot`
      {
        match: 'FOR SHARE NOWAIT',
        reply: ([attempt_id, turn]) => {
          if (state.locked) {
            throw Object.assign(new Error('could not obtain lock on row'), { code: '55P03' })
          }
          return find('agent_slot', { attempt_id }).filter((row) => String(row.turn) === turn)
        },
      },
      // `recordCredentialTurn`
      {
        match: 'INSERT INTO agent_attempt_credential',
        reply: (values) => {
          turns.push([...values])
          return []
        },
      },
    ],
    {
      keys: { agent_slot: ['actor_id', 'slot_index'] },
      defaults: () => ({
        attempt_id: null,
        claimed_at: null,
        turn: null,
        turn_child: null,
        vm_command: null,
      }),
    },
  )
  const client = await fake.pool.connect()
  const claim = (n: number, vm?: () => number) => claimSessionSlot(client, CONFIG, session(n), vm)
  const slotOf = (n: number) => find('agent_slot', { attempt_id: session(n) })[0]
  return { ...fake, claim, client, find, replace, slotOf, state, turns }
}

describe('slots.service', () => {
  describe('claiming a slot', () => {
    test('takes the first free one, and is the same claim when made again', async () => {
      const { claim, slotOf, tables } = await world(3, 1)

      assert.isTrue(await claim(1))
      assert.isTrue(await claim(1), 'though no other slot is free')

      assert.lengthOf(tables.agent_slot!, MAX_SESSION_SLOTS)
      assert.strictEqual(slotOf(1)!.slot_index, 0)
      assert.isNotNull(slotOf(1)!.claimed_at)
    })

    test('three run at once unless the operator chose another limit', async () => {
      const started = async (limit?: number) => {
        const { claim } = await world(5, limit)
        const claims = []
        for (const n of [1, 2, 3, 4, 5]) {
          claims.push(await claim(n))
        }
        return claims.filter(Boolean).length
      }

      assert.strictEqual(await started(), 3)
      assert.strictEqual(await started(1), 1)
      assert.strictEqual(await started(4), 4)
    })

    test('the turns the VM can hold lower the limit, and never raise it', async () => {
      const { claim } = await world(3, 2)

      assert.isFalse(await claim(1, () => 0))
      assert.isTrue(await claim(1, () => 8))
      assert.isTrue(await claim(2, () => 8))
      assert.isFalse(await claim(3, () => 8))
    })

    test('a newer session waits while older ones could take every free slot', async () => {
      const { claim } = await world(3, 2)

      assert.isFalse(await claim(3))
      assert.isTrue(await claim(2), 'one is free beside the oldest’s')
      assert.isTrue(await claim(1))
    })

    test('a freed slot goes to the next session', async () => {
      const { claim, client, find, slotOf } = await world(2, 1)
      await claim(1)
      await recordSlotTurn(client, session(1), 4n)
      assert.isFalse(await claim(2))

      find('agent_session', { attempt_id: session(1) })[0]!.session_state = 'finished'
      await releaseSessionSlot(client, session(1))

      assert.isUndefined(slotOf(1))
      assert.isTrue(await claim(2))
      assert.deepInclude(slotOf(2), { turn: null, turn_child: null, vm_command: null })
    })

    test('it stays queued when every free slot is being changed', async () => {
      const { claim, state } = await world()
      state.locked = true

      assert.isFalse(await claim(1))
    })
  })

  test('the slots to spare leave one for each session already waiting', async () => {
    const spare = async (waiting: number, limit: number, running = 0) => {
      const { claim, client } = await world(waiting + running, limit)
      for (let n = 1; n <= running; n += 1) {
        await claim(n)
      }
      return sessionSlotsToSpare(client, CONFIG)
    }

    assert.strictEqual(await spare(0, 3), 3)
    assert.strictEqual(await spare(2, 3), 1)
    assert.strictEqual(await spare(5, 3), 0)
    assert.strictEqual(await spare(0, 3, 1), 2)
    assert.strictEqual(await spare(0, 1, 1), 0)
  })

  describe('a turn about to start something', () => {
    const running = async () => {
      const setup = await world()
      await setup.claim(1)
      await recordSlotTurn(setup.client, session(1), 4n)
      const record = (child: Parameters<typeof recordTurnChild>[3], turn = 4n) =>
        recordTurnChild(setup.pool, session(1), turn, child, FENCE)
      const own = (turn = 4n) => requireTurnOwned(setup.client, session(1), turn, FENCE)
      return { ...setup, own, record }
    }

    test('says what on its slot: a host process, or the command sent to the VM', async () => {
      const { record, slotOf } = await running()
      assert.deepInclude(slotOf(1), { turn: 4n, turn_child: 'none' })

      await record({ kind: 'vm', command: '{"run":1}' })
      assert.deepInclude(slotOf(1), { turn_child: 'vm', vm_command: '{"run":1}' })

      await record({ kind: 'host' })
      assert.deepInclude(slotOf(1), { turn_child: 'host', vm_command: null })
    })

    test('records the credential it mounts, for that turn', async () => {
      const { pool, turns } = await running()
      const credential = {
        provider: 'claude',
        authentication: 'api_key',
        version_id: 'a'.repeat(32),
      } as const

      await recordTurnChild(pool, session(1), 4n, { kind: 'host' }, FENCE, {
        binding: CONFIG,
        credential,
      })

      assert.deepEqual(turns, [
        [
          actorId,
          targetId,
          targetContextId,
          session(1),
          4n,
          'claude',
          'api_key',
          credential.version_id,
        ],
      ])
    })

    test('starts nothing once its attempt is cancelled or replaced', async () => {
      for (const stop of [
        ({ find }: Awaited<ReturnType<typeof running>>) => {
          find('processing_attempt', { id: session(1) })[0]!.state = 'cancelled'
        },
        ({ replace }: Awaited<ReturnType<typeof running>>) => replace(1),
      ]) {
        const setup = await running()
        await setup.own()
        stop(setup)

        await expect(setup.record({ kind: 'host' })).rejects.toBeInstanceOf(TurnAttemptNotRunning)
        await expect(setup.own()).rejects.toBeInstanceOf(TurnAttemptNotRunning)
        assert.strictEqual(setup.slotOf(1)!.turn_child, 'none')
      }
    })

    test('a group runs on while any of its lots still names it', async () => {
      const { own, record, replace, slotOf, state } = await running()
      replace(1)
      state.grouped = [session(1)]

      await own()
      await record({ kind: 'host' })

      assert.strictEqual(slotOf(1)!.turn_child, 'host')
    })

    test('a turn whose slot is another turn’s starts nothing', async () => {
      const { own, record } = await running()

      await expect(own(5n)).rejects.toBeInstanceOf(TurnAttemptNotRunning)
      await expect(record({ kind: 'host' }, 5n)).rejects.toThrow('turn_child_unrecorded')
    })

    test('a worker that lost its supervisor lock starts nothing', async () => {
      const lost = { code: 'agent_supervisor_lock_lost' }
      for (const holders of [[], [{ pid: FENCE.backendPid + 1, started: '1795592604243999' }]]) {
        const { own, record, slotOf, state } = await running()
        state.holders = holders

        await expect(own()).rejects.toMatchObject(lost)
        await expect(record({ kind: 'host' })).rejects.toMatchObject(lost)
        assert.strictEqual(slotOf(1)!.turn_child, 'none')
      }
    })

    test('a slot another change holds is told apart, so the turn is tried again', async () => {
      const { own, state } = await running()
      state.locked = true

      await expect(own()).rejects.toBeInstanceOf(SlotLockBusy)
    })
  })
})
