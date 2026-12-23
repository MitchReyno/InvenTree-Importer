import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, fakeLotGroup, GROUP, LOTS } from '#test/support/fake-lot-group.ts'
import { FAKE_BINDING, FAKE_STREAM } from '#test/support/fake-media-batch.ts'
import type { Row } from '#test/support/fake-tables.ts'
import {
  deliverInstructions,
  deliverMissingInstructions,
  instructNewSession,
  withdrawGroupInstructions,
  withdrawRetiredInstructions,
} from './instructions.service.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS.map(({ job }) => job) as [string, string, string]
const [KEPT, RETIRED] = [testId('d', 1), testId('d', 2)]
const saved = (n: number) => testId('8', n)

/**
 * A batch whose lot group's three lots each read their own inbox. It has one photo group in use
 * and one that was ungrouped.
 */
async function world() {
  const state = {
    /** Each lot's session, by its lineage. */
    sessions: new Map([FIRST, SECOND, THIRD].map((lineage) => [lineage, 'running'])),
    /** The lineages whose input is an earlier one's, which is given every instruction. */
    earlier: new Set<unknown>(),
    /** The instructions given but not yet read. */
    pending: [] as string[],
    processing: true,
  }
  const withdrawn: unknown[][] = []
  const instruction = (n: number, group: string | null, version = 1): Row => ({
    id: saved(n),
    batch_id: BATCH,
    group_id: group,
    version: String(version),
    text: `Instruction ${n}.`,
    actor_id: FAKE_BINDING.actorId,
    created_at: '2026-01-01T00:00:00.000Z',
  })
  const history = (group: string, revision: number, retired: boolean): Row => ({
    id: testId('c', Number(group.slice(-1)) * 10 + revision),
    batch_id: BATCH,
    group_id: group,
    label: 'Packet',
    revision: String(revision),
    retired,
    actor_id: FAKE_BINDING.actorId,
    created_at: '2026-01-01T00:00:00.000Z',
  })
  const fake = fakeLotGroup(
    {
      capture_batch: [
        {
          id: BATCH,
          actor_id: FAKE_BINDING.actorId,
          target_id: FAKE_BINDING.targetId,
          target_context_id: FAKE_BINDING.targetContextId,
          stream_id: FAKE_STREAM,
          revision: '7',
          archived: false,
        },
      ],
      capture_instruction: [],
      media_group: [KEPT, RETIRED].map((id) => ({ id, batch_id: BATCH, label: 'Packet' })),
      media_group_history: [
        history(KEPT, 1, false),
        history(RETIRED, 1, false),
        history(RETIRED, 2, true),
      ],
      ui_stream: [{ id: FAKE_STREAM, head: '0' }],
      ui_event: [],
    },
    [
      // `selectInstructionDestinations`: the sessions that can still be told
      {
        match: /^SELECT \* FROM \(SELECT s\.attempt_id, s\.session_state, w\.batch_id/,
        reply: () =>
          [...state.sessions]
            .filter(([, now]) => !['cancelling', 'cancelled', 'failed'].includes(now))
            .map(([lineage_id, session_state]) => ({
              attempt_id: lineage_id === FIRST ? GROUP.attempt : `${GROUP.attempt} ${lineage_id}`,
              session_state,
              lineage_id,
            })),
      },
      // `selectIsStageLineage`
      {
        match: /^SELECT \(EXISTS .* AS stage$/s,
        reply: ([id]) => [{ stage: !state.earlier.has(id) }],
      },
      // `selectDeliveredInstructionIds`
      {
        match: "SELECT payload->>'instruction_id' AS id",
        reply: ([lineage, ids]) =>
          given(lineage)
            .filter((id) => (ids as unknown[]).includes(id))
            .map((id) => ({ id })),
      },
      // `selectPendingInstructionIds`
      {
        match: "SELECT i.payload->>'instruction_id' AS id",
        reply: () => state.pending.map((id) => ({ id })),
      },
      // `selectInstructedBatchIds` and `shareLiveBatches`
      {
        match: 'SELECT DISTINCT b.id FROM capture_batch b',
        reply: () => (fake.tables.capture_instruction!.length ? [{ id: BATCH }] : []),
      },
      {
        match: 'SELECT id FROM capture_batch WHERE id = ANY',
        reply: () => (fake.tables.capture_batch![0]!.archived ? [] : [{ id: BATCH }]),
      },
      // `selectMissingInstructions`, for whole-batch instructions of one version
      {
        match: 'WITH latest AS',
        reply: ([batches]) =>
          (batches as string[]).length
            ? [...state.sessions.keys()].flatMap((lineage_id) =>
                fake.tables
                  .capture_instruction!.filter(({ id }) => !given(lineage_id).includes(id))
                  .map(({ group_id, id, text }) => ({
                    lineage_id,
                    batch_id: BATCH,
                    stream_id: FAKE_STREAM,
                    id,
                    group_id,
                    text,
                  })),
              )
            : [],
      },
      { match: 'has_table_privilege', reply: () => [{ processing: state.processing }] },
      // `insertRetiredWithdrawals` and `insertGroupWithdrawals`
      {
        match: 'INSERT INTO public.agent_session_inbox_withdrawal(item_id)',
        reply: (values) => {
          withdrawn.push([...values])
          return []
        },
      },
    ],
  )
  const inbox = (lineage: unknown) =>
    fake
      .find('agent_session_inbox', { session_lineage_id: lineage, kind: 'instruction' })
      .map(({ idempotency_key, payload }) => ({
        ...(payload as { group_id: string | null; instruction_id: string; text: string }),
        key: idempotency_key,
      }))
  const given = (lineage: unknown): unknown[] =>
    inbox(lineage).map(({ instruction_id }) => instruction_id)
  /** Saves these instructions, each the next version of its group's. */
  const save = (...rows: Row[]) => fake.tables.capture_instruction!.push(...rows)
  const events = () => fake.tables.ui_event!.length
  const deliver = (batchId = BATCH) => deliverInstructions(fake.pool, FAKE_BINDING, batchId)
  return {
    ...fake,
    client: await fake.pool.connect(),
    deliver,
    events,
    given,
    inbox,
    instruction,
    save,
    state,
    withdrawn,
  }
}

describe('instructions.service', () => {
  describe('delivering what was saved', () => {
    test('gives each session the latest version once, as one event', async () => {
      const { deliver, events, inbox, instruction, save } = await world()
      save(instruction(1, null), instruction(2, null, 2))

      assert.deepEqual(await deliver(), { sessions: 3, woken: 0 })

      for (const lineage of [FIRST, SECOND, THIRD]) {
        assert.deepEqual(inbox(lineage), [
          {
            instruction_id: saved(2),
            text: 'Instruction 2.',
            group_id: null,
            key: `instruction:${saved(2)}`,
          },
        ])
      }
      assert.strictEqual(events(), 1)

      await deliver()
      assert.lengthOf(inbox(FIRST), 1)
    })

    test('says how many sessions it wakes, and leaves ended ones alone', async () => {
      const { deliver, given, instruction, save, state } = await world()
      save(instruction(1, null))
      state.sessions.set(FIRST, 'waiting_input')
      state.sessions.set(SECOND, 'cancelled')

      assert.deepEqual(await deliver(), { sessions: 2, woken: 1 })
      assert.deepEqual(given(SECOND), [])
    })

    test('a group’s instruction goes with the group, but for an earlier input’s session', async () => {
      const { deliver, given, instruction, save, state } = await world()
      save(instruction(1, null), instruction(2, KEPT), instruction(3, RETIRED))
      state.earlier.add(SECOND)

      await deliver()

      assert.sameMembers(given(FIRST), [saved(1), saved(2)])
      assert.sameMembers(given(SECOND), [saved(1), saved(2), saved(3)])
    })

    test('a batch with nothing saved, or no session, tells nobody', async () => {
      const { deliver, events, instruction, save, state } = await world()
      assert.deepEqual(await deliver(), { sessions: 3, woken: 0 })

      save(instruction(1, null))
      state.sessions.clear()
      assert.deepEqual(await deliver(), { sessions: 0, woken: 0 })
      assert.strictEqual(events(), 0)
    })

    test('is refused for an archived batch, or one not the operator’s', async () => {
      const { deliver, find, given, instruction, save, state } = await world()
      save(instruction(1, null))

      await expect(deliver(testId('b', 9))).rejects.toMatchObject({
        code: 'not_found',
        statusCode: 404,
      })
      find('capture_batch', { id: BATCH })[0]!.archived = true
      await expect(deliver()).rejects.toMatchObject({ code: 'batch_archived', statusCode: 409 })
      state.sessions.clear()
      await expect(deliver(), 'with nobody to tell').rejects.toMatchObject({
        code: 'batch_archived',
      })
      assert.deepEqual(given(FIRST), [])
    })
  })

  describe('a session that starts', () => {
    test('is given the instructions that apply to it', async () => {
      const { client, given, instruction, save } = await world()
      save(instruction(1, null), instruction(3, RETIRED))

      await instructNewSession(client, FAKE_BINDING, BATCH, FIRST)

      assert.deepEqual(given(FIRST), [saved(1)])
    })

    test('afresh is given again what was read, but not what still waits to be', async () => {
      const { client, inbox, instruction, save, state } = await world()
      save(instruction(1, null), instruction(2, KEPT))
      state.pending = [saved(2)]
      const attempt = testId('a', 2)

      await instructNewSession(client, FAKE_BINDING, BATCH, FIRST, attempt)

      assert.deepEqual(
        inbox(FIRST).map(({ key }) => key),
        [`instruction:${saved(1)}:${attempt}`],
      )
    })
  })

  describe('the supervisor’s pass', () => {
    test('relays what a session missed, and then nothing', async () => {
      const { deliver, events, given, instruction, pool, save, state } = await world()
      save(instruction(1, null))
      state.sessions.delete(THIRD)
      await deliver()
      state.sessions.set(THIRD, 'running')

      const relay = () => deliverMissingInstructions(pool, FAKE_BINDING)
      const from = events()

      assert.strictEqual(await relay(), 1)
      assert.deepEqual(given(THIRD), [saved(1)])
      assert.strictEqual(events(), from + 1)
      assert.strictEqual(await relay(), 0)
      assert.strictEqual(events(), from + 1)
    })

    test('reads no further where no batch has any', async () => {
      const { pool, queries } = await world()

      assert.strictEqual(await deliverMissingInstructions(pool, FAKE_BINDING), 0)
      assert.isFalse(queries.some(({ text }) => text.includes('FOR SHARE')))
    })

    test('leaves an archived batch alone', async () => {
      const { find, given, instruction, pool, save } = await world()
      save(instruction(1, null))
      find('capture_batch', { id: BATCH })[0]!.archived = true

      assert.strictEqual(await deliverMissingInstructions(pool, FAKE_BINDING), 0)
      assert.deepEqual(given(FIRST), [])
    })
  })

  test('an ungrouped group’s are withdrawn only where there are sessions', async () => {
    const { client, state, withdrawn } = await world()

    await withdrawGroupInstructions(client, BATCH, RETIRED)
    await withdrawRetiredInstructions(client, FIRST)
    assert.deepEqual(withdrawn, [[BATCH, RETIRED], [FIRST]])

    state.processing = false
    await withdrawGroupInstructions(client, BATCH, RETIRED)
    assert.lengthOf(withdrawn, 2)
  })
})
