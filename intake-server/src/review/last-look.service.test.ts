import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { claimsReader } from '#/execution/claims.service.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { LATER_RUN, newRecordsRun } from '#test/support/effects-run.ts'
import { journalRead } from '#test/support/fake-executor.ts'
import { deletedReply } from '#test/support/fake-inventory.ts'
import { lastLook, recordOutcome, asLastFound, roundLooks } from './last-look.service.ts'

useSystemClock()

describe('last-look.service', () => {
  test('a step has the deletions its source last found, and its run’s own marks give way', async () => {
    const run = await newRecordsRun({ version: 5, makes: 'stock' })
    await run.apply()
    const line = run.plan.operations[0]!
    const client = run.client as unknown as PoolClient
    const marks = async (own: Partial<SupportedState> = {}) => {
      const chains = await claimsReader(client).lots(run.plan.targetId, [line.contributionKey])
      const { last } = chains.get(line.contributionKey)!
      const look = await lastLook(client, [last, last])
      const { recordDeleted, parentDeleted } = look(last, { ...last.state!, ...own })
      return { recordDeleted, parentDeleted }
    }
    assert.deepEqual(await marks(), { recordDeleted: false, parentDeleted: false })

    const part = { kind: 'get_part', pk: line.part! }
    journalRead(run.tables, LATER_RUN.runId, part, deletedReply('create_part'))
    assert.deepEqual(await marks(), { recordDeleted: false, parentDeleted: true })
    journalRead(run.tables, LATER_RUN.runId, part, { status: 200, body: { pk: Number(part.pk) } })
    const stale = { recordDeleted: true, parentDeleted: true }
    assert.deepEqual(await marks(stale), { recordDeleted: false, parentDeleted: false })
  })

  test('a round shows an item as gone with the Part it was last seen on', async () => {
    const run = await newRecordsRun({ version: 5, makes: 'stock' })
    await run.apply()
    const line = run.plan.operations[0]!
    const client = run.client as unknown as PoolClient
    const made = (await run.states()).find(({ kind }) => kind === 'create_stock')!
    const marked = { ...made, parentDeleted: true }
    const shown = async (state: SupportedState) => {
      const looks = await roundLooks(client, run.plan, [state])
      return asLastFound(run.plan, [state], looks)[0]!.parentDeleted
    }
    const part = { kind: 'get_part', pk: line.part! }
    journalRead(run.tables, LATER_RUN.runId, part, deletedReply('create_part'))
    assert.isTrue(await shown(marked))

    const item = { kind: 'get_stock', pk: made.remotePks[0]! }
    const moved = { status: 200, body: { pk: Number(item.pk), part: 9001 } }
    journalRead(run.tables, LATER_RUN.runId, item, moved)
    assert.isFalse(await shown(marked))
    assert.isFalse(await shown(made))

    const chains = await claimsReader(client).lots(run.plan.targetId, [line.contributionKey])
    const { last } = chains.get(line.contributionKey)!
    const look = await lastLook(client, [last])
    assert.isFalse(look(last, last.state!).parentDeleted)

    const next = { kind: 'get_part', pk: '9001' }
    journalRead(run.tables, LATER_RUN.runId, next, deletedReply('create_part'))
    assert.isTrue(await shown(made), 'a later round found the Part it went to deleted')
    assert.isFalse(await shown({ ...made, certainty: 'unknown' }), 'only what was made')
  })

  const MADE = {
    certainty: 'confirmed',
    conflict: null,
    rejected: false,
    createIntentId: 'sent',
    recordDeleted: false,
    parentDeleted: false,
    targetDeleted: false,
    ruledOutBy: null,
  }
  const KEPT = { ...MADE, certainty: 'none', conflict: 'record_kept_as_found' }
  const UNSENT = { ...MADE, certainty: 'none', createIntentId: null }

  for (const [name, state, expected] of [
    ['made', MADE, 'made'],
    ['made, then deleted', { ...MADE, recordDeleted: true }, 'gone'],
    ['made on what was then deleted', { ...MADE, parentDeleted: true }, 'gone'],
    ['kept as found', KEPT, 'kept'],
    ['kept as found, then deleted', { ...KEPT, recordDeleted: true }, 'gone'],
    ['sent with no answer', { ...MADE, certainty: 'unknown', parentDeleted: true }, 'unknown'],
    ['never sent', { ...UNSENT, parentDeleted: true }, 'waiting'],
    ['refused', { ...UNSENT, rejected: true, parentDeleted: true }, 'not_made'],
  ] as const) {
    test(`a record ${name} reads as ${expected}`, () => {
      assert.strictEqual(recordOutcome(state as unknown as SupportedState), expected)
    })
  }
})
