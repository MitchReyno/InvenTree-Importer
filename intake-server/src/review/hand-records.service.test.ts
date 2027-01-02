import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { supportedState } from '#test/support/effects-run-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import type { HandRecordRow } from './hand-records.repository.ts'
import type { HandFacts } from './hand-answers.ts'
import { handRecords } from './hand-records.service.ts'

useSystemClock()

const AT = new Date('2026-12-01T10:00:00.000Z')
const on = (pk: string) => ({ goes_on: { model: 'part' as const, pk } })

describe('hand-records.service', () => {
  test('each stuck step has its own answer, and one chosen again since has none', async () => {
    const stuck = ['one', 'two', 'three', 'four', 'five'].map((operationKey) =>
      supportedState({ operationKey, kind: 'parameter_change', rejected: true }),
    )
    const records = new Map(['one', 'two', 'three'].map((key) => [key, on('144')]))
    const asked: unknown[] = []
    const rows = ['one', 'two'].map((change_key): HandRecordRow => ({
      ...{ change_key, sequence: '1', answer: 'done', created_at: AT },
    }))
    const client = {
      query: async (_text: string, values: unknown[]) => {
        asked.push(values)
        return { rows }
      },
    } as unknown as PoolClient

    const facts = await handRecords(
      client,
      { runId: 'run', state: 'settled_incomplete', stuck },
      records,
      {
        steps: new Map([
          ['four', { wanted_by: ['in a round'] }],
          ['five', { wanted_by: ['in a round', 'in none'] }],
        ]),
        chosenSince: (key, at) => key === 'two' && at === AT,
        isOpen: (lotId) => lotId === 'in none',
      },
    )

    assert.deepEqual(asked, [['run', ['one', 'two', 'three', 'four', 'five']]])
    const offered: HandFacts = { hand_answers: ['done', 'nothing_to_do'] }
    assert.deepEqual(Object.fromEntries(facts), {
      one: { hand_record: { answer: 'done', answered_at: AT.toISOString() } },
      two: offered,
      three: offered,
      four: { hand_answers: ['nothing_to_do'] },
      five: {},
    })
  })

  test('a round with no such step is read no further', async () => {
    const client = {
      query: () => assert.fail('nothing to read'),
    } as unknown as PoolClient
    const run = { runId: 'run', state: 'settled_complete' as const, stuck: [] }
    const none = { steps: new Map(), chosenSince: () => false, isOpen: () => false }
    assert.strictEqual((await handRecords(client, run, new Map(), none)).size, 0)
  })
})
