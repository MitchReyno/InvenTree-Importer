import type { CaptureSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import type { LockedMediaInputs } from '#/media/locked-inputs.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { fakeLotWork, outcomeRow } from '#test/support/fake-lot-work.ts'
import { decisionModes, outcomeRecord } from './outcome.ts'
import { partCandidate } from '#test/support/match-results.ts'
import { startMatchedStages } from './start.service.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS.map(({ lot }) => lot) as [string, string, string]
const media = new Map(LOTS.map(({ lot }) => [lot, {} as LockedMediaInputs]))

/** Three lots Match has settled, whose Images were never started. */
async function world() {
  const fake = fakeLotWork()
  fake.tables.processing_match_outcome!.push(
    ...LOTS.map(({ lot }) =>
      outcomeRow(outcomeRecord(lot, 1n, { kind: 'clear' }, decisionModes('new_part', undefined))),
    ),
  )
  const client = await fake.pool.connect()
  const start = (lots: string[], stages: ('research' | 'images')[] = ['images']) =>
    startMatchedStages(
      client,
      fake.config,
      { id: BATCH, revision: '7' } as CaptureSnapshotDto,
      lots,
      stages,
      media,
    )
  const waiting = () =>
    fake
      .find('processing_job', { state: 'unclaimed' })
      .map(({ subject_id, stage }) => [subject_id, stage])
  return { ...fake, start, waiting }
}

describe('start.service', () => {
  test('each lot Match allows waits for a group, in lot order', async () => {
    const { start, waiting } = await world()

    const { attempt_ids, job_ids } = await start([SECOND, FIRST])

    assert.deepEqual(waiting(), [
      [FIRST, 'images'],
      [SECOND, 'images'],
    ])
    assert.lengthOf(job_ids, 2)
    assert.deepEqual(attempt_ids, [], 'a lot has no attempt until a group claims it')
  })

  test('a lot Match holds, skips or has never seen is left out', async () => {
    const { find, start, tables, waiting } = await world()
    find('processing_match', { lot_id: FIRST })[0]!.state = 'question'
    tables.processing_match = tables.processing_match!.filter((row) => row.lot_id !== SECOND)
    const imported = outcomeRecord(
      THIRD,
      1n,
      { kind: 'decision', decision: 'add_stock' },
      decisionModes('add_stock', partCandidate()),
    )
    Object.assign(find('processing_match_outcome', { lot_id: THIRD })[0]!, outcomeRow(imported))

    await start([FIRST, SECOND, THIRD], ['research', 'images'])

    assert.deepEqual(waiting(), [[THIRD, 'images']])
  })

  test('nothing is queued when no lot may start, or the batch has no room', async () => {
    const { find, start, tables, waiting } = await world()
    while (tables.processing_job!.length < 99) {
      const [job] = tables.processing_job!
      const n = tables.processing_job!.length + 1
      tables.processing_job!.push({ ...job!, id: testId('2', n), subject_id: testId('1', n) })
    }

    await expect(start([FIRST, SECOND])).rejects.toMatchObject({ code: 'processing_capacity' })
    for (const row of find('processing_match', {})) {
      row.state = 'held'
    }
    await expect(start([FIRST])).rejects.toMatchObject({ code: 'match_waiting', statusCode: 409 })
    assert.deepEqual(waiting(), [])
  })
})
