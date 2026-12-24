import { assert, describe, test } from 'vitest'
import { projectRecords } from '../index.ts'
import { DEFAULT_DECISION_SETTINGS } from '../agents.ts'
import { captureLot, captureSnapshot, nextCapture } from './capture.ts'
import { TEST_IDS } from './ids.ts'
import { processingSnapshot } from './processing.ts'
import { batchRecords } from './records.ts'

const capture = nextCapture(captureSnapshot(), { events: 1, batch: 1 }, (read) => ({
  ...read,
  lots: [captureLot()],
}))

describe('records', () => {
  test('a batch’s records are what the server’s own projection makes of its reads', () => {
    const input = {
      processing: processingSnapshot(capture),
      lotGroups: new Map([[TEST_IDS.lot, []]]),
    }

    assert.deepEqual(
      batchRecords(capture, input),
      projectRecords({ settings: DEFAULT_DECISION_SETTINGS, capture, ...input }),
    )
  })

  test('reads and options are checked before anything is made of them', () => {
    const groups = (lotGroups: unknown) => () => batchRecords(capture, { lotGroups } as object)
    const elsewhere = processingSnapshot(captureSnapshot())

    batchRecords(capture, { lotGroups: null })
    assert.throws(() => batchRecords({ ...capture, revision: '1' }), /^CaptureSnapshot refuses/)
    assert.throws(
      () => batchRecords(capture, { processing: elsewhere }),
      /^ProcessingSnapshot refuses/,
    )
    assert.throws(
      () => batchRecords(capture, { stageEffect: true } as object),
      /^RecordsOptions refuses/,
    )
    assert.throws(groups({}), '/lotGroups')
    assert.throws(groups(new Map([['lot', []]])), '/lotGroups lot')
  })
})
