import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { attempt, BATCH, fakeLotGroup, GROUP, LOTS } from '#test/support/fake-lot-group.ts'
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
/** The third lot's session, which is its own. */
const SOLO = testId('a', 3)
const [KEPT, RETIRED] = [testId('d', 1), testId('d', 2)]
const saved = (n: number) => testId('8', n)

/**
 * A batch whose first two lots share a lot group's session and whose third has its own; each lot
 * reads its own inbox. It has one photo group in use and one that was ungrouped.
 */
async function world() {
  const state = {
    /** The lineages whose input is an earlier one's, which is given every instruction. */
    earlier: new Set<unknown>(),
    /** How far each lineage's inbox has been read. */
    read: new Map<unknown, bigint>(),
    processing: true,
  }
  const withdrawn: unknown[][] = []
  /** `liveInstructions`: each active lot of a session that can still be told. */
  const live = () =>
    fake.tables
      .agent_session!.filter(
        ({ session_state }) =>
          !['cancelling', 'cancelled', 'failed'].includes(String(session_state)),
      )
      .flatMap(({ attempt_id, session_state }) =>
        fake
          .find('processing_attempt_lot', { attempt_id, state: 'active' })
          .map(({ job_id }) => ({ attempt_id, session_state, lineage_id: job_id })),
      )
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
      // `selectInstructionDestinations`
      {
        match: /^SELECT \* FROM \(SELECT s\.attempt_id, s\.session_state, w\.batch_id/,
        reply: live,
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
        reply: ([lineage]) =>
          fake
            .find('agent_session_inbox', { session_lineage_id: lineage, kind: 'instruction' })
            .filter(({ seq }) => BigInt(String(seq)) > (state.read.get(lineage) ?? 0n))
            .map(({ payload }) => ({ id: (payload as { instruction_id: string }).instruction_id })),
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
            ? live().flatMap(({ lineage_id }) =>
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
  fake.find('processing_attempt_lot', { job_id: THIRD })[0]!.attempt_id = SOLO
  fake.find('processing_job', { id: THIRD })[0]!.current_attempt_id = SOLO
  fake.tables.processing_attempt!.push(attempt(SOLO, THIRD))
  fake.tables.agent_session!.push({
    id: testId('f', 3),
    attempt_id: SOLO,
    session_lineage_id: THIRD,
    session_state: 'running',
  })
  const session = (id: string, session_state: string) =>
    Object.assign(fake.find('agent_session', { attempt_id: id })[0]!, { session_state })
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
    session,
    state,
    withdrawn,
  }
}

describe('instructions.service', () => {
  describe('delivering what was saved', () => {
    test('gives each lot’s inbox the latest version once, as one event', async () => {
      const { deliver, events, inbox, instruction, save } = await world()
      save(instruction(1, null), instruction(2, null, 2))

      assert.deepEqual(await deliver(), { sessions: 2, woken: 0 })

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
      const { deliver, given, instruction, save, session } = await world()
      save(instruction(1, null))
      session(GROUP.attempt, 'waiting_input')
      assert.deepEqual(await deliver(), { sessions: 2, woken: 1 }, 'the group is one session')

      save(instruction(2, null, 2))
      session(GROUP.attempt, 'cancelled')
      assert.deepEqual(await deliver(), { sessions: 1, woken: 0 })
      assert.deepEqual(given(FIRST), [saved(1)])
      assert.deepEqual(given(THIRD), [saved(1), saved(2)])
    })

    test('a group’s instruction goes with the group, but for an earlier input’s session', async () => {
      const { deliver, given, instruction, save, state } = await world()
      save(instruction(1, null), instruction(2, KEPT), instruction(3, RETIRED))
      state.earlier.add(THIRD)

      await deliver()

      assert.sameMembers(given(FIRST), [saved(1), saved(2)])
      assert.sameMembers(given(THIRD), [saved(1), saved(2), saved(3)])
    })

    test('a batch with nothing saved, or no session, tells nobody', async () => {
      const { deliver, events, instruction, save, session } = await world()
      assert.deepEqual(await deliver(), { sessions: 2, woken: 0 })

      save(instruction(1, null))
      session(GROUP.attempt, 'cancelled')
      session(SOLO, 'failed')
      assert.deepEqual(await deliver(), { sessions: 0, woken: 0 })
      assert.strictEqual(events(), 0)
    })

    test('is refused for an archived batch, or one not the operator’s', async () => {
      const { deliver, find, given, instruction, pool, save, session } = await world()
      save(instruction(1, null))

      for (const key of ['actorId', 'targetId', 'targetContextId']) {
        const other = { ...FAKE_BINDING, [key]: testId('9', 9) }
        await expect(deliverInstructions(pool, other, BATCH), key).rejects.toMatchObject({
          code: 'not_found',
          statusCode: 404,
        })
      }
      find('capture_batch', { id: BATCH })[0]!.archived = true
      await expect(deliver()).rejects.toMatchObject({ code: 'batch_archived', statusCode: 409 })
      session(GROUP.attempt, 'cancelled')
      session(SOLO, 'cancelled')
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
      await instructNewSession(client, FAKE_BINDING, BATCH, THIRD)
      state.read.set(THIRD, 1n)
      const next = testId('a', 4)

      await instructNewSession(client, FAKE_BINDING, BATCH, THIRD, next)

      assert.deepEqual(
        inbox(THIRD).map(({ key }) => key),
        [`instruction:${saved(2)}`, `instruction:${saved(1)}`, `instruction:${saved(2)}:${next}`],
      )
    })
  })

  describe('the supervisor’s pass', () => {
    test('relays what a session missed, and then nothing', async () => {
      const { deliver, events, given, instruction, pool, save, tables } = await world()
      save(instruction(1, null))
      const late = tables.agent_session!.pop()!
      await deliver()
      tables.agent_session!.push(late)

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
