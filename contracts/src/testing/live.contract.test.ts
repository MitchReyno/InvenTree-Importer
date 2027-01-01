import { assert, describe, test } from 'vitest'
import { TEST_IDS, testId } from './ids.ts'
import { liveAgentSettings, liveChanged, liveReady } from './live.ts'

const { batch, stream } = TEST_IDS
const cursor = { stream_id: stream, sequence: '4' }

describe('live', () => {
  test('a change is announced at its read’s cursor, however the read names its batch', () => {
    for (const read of [
      { id: batch, cursor },
      { batch_id: batch, cursor },
    ]) {
      assert.deepInclude(liveChanged(read, ['capture']), {
        type: 'changed',
        batch_id: batch,
        stream_id: stream,
        sequence: '4',
        topics: ['capture'],
      })
    }
    assert.throws(
      () => liveChanged({ id: batch, cursor }, ['weather' as 'capture']),
      /^LiveTopics refuses/,
    )
  })

  test('ready lists each batch and stream once', () => {
    const other = { batch_id: testId('2', 9), cursor: { stream_id: testId('2', 8), sequence: '1' } }

    assert.deepInclude(liveReady([{ id: batch, cursor }, other]), {
      type: 'ready',
      cursors: [
        { ...cursor, batch_id: batch },
        { ...other.cursor, batch_id: other.batch_id },
      ],
      truncated: false,
    })
    assert.throws(
      () =>
        liveReady([
          { id: batch, cursor },
          { ...other, cursor },
        ]),
      'is listed twice',
    )
    assert.throws(
      () =>
        liveReady([
          { id: batch, cursor },
          { ...other, batch_id: batch },
        ]),
      'is listed twice',
    )
  })

  test('ready carries its options only when given, and refuses one it does not know', () => {
    const read = { id: batch, cursor }

    assert.notProperty(liveReady([read]), 'history_id')
    assert.deepInclude(liveReady([read], { truncated: true, history_id: TEST_IDS.history }), {
      truncated: true,
      history_id: TEST_IDS.history,
    })
    assert.throws(() => liveReady([read], { trunc: true } as object), /^LiveReadyOptions refuses/)
  })

  test('new agent settings are announced by their revision', () => {
    assert.deepInclude(liveAgentSettings('4'), { type: 'agent_settings', revision: '4' })
    assert.throws(() => liveAgentSettings('four'), /^LiveFrame refuses/)
  })
})
