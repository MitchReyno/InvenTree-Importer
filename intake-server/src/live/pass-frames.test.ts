import { assert, describe, test } from 'vitest'
import {
  LIVE_MAX_STREAMS,
  LIVE_PROTOCOL,
  LIVE_TOPICS,
  validate,
  type LiveFrameDto,
} from '@invimport/contracts'
import { passFrames, sentAfter, type SentState } from './pass-frames.ts'
import { NO_PROGRESS, type SessionProgress } from './progress.service.ts'
import type { LiveHead, LiveProjection } from './projection.service.ts'
import type { LiveTopic } from './topics.ts'

describe('pass-frames', () => {
  const STREAM_A = '10000000-0000-4000-8000-000000000001'
  const STREAM_B = '10000000-0000-4000-8000-000000000002'
  const BATCH_A = '20000000-0000-4000-8000-000000000001'
  const BATCH_B = '20000000-0000-4000-8000-000000000002'
  const HISTORY = '30000000-0000-4000-8000-000000000001'

  // Two consecutive sequences that are the same JavaScript number.
  const BEFORE = '9007199254740992'
  const AFTER = '9007199254740993'

  interface StoredStream {
    stream_id: string
    batch_id: string
    sequence: string
    /** The topics of the stream's last event. */
    topics: LiveTopic[]
  }

  const streamA: StoredStream = {
    stream_id: STREAM_A,
    batch_id: BATCH_A,
    sequence: BEFORE,
    topics: ['capture'],
  }
  const streamB: StoredStream = {
    stream_id: STREAM_B,
    batch_id: BATCH_B,
    sequence: '7',
    topics: ['review'],
  }

  /**
   * The pass the server would read for a socket at `before`, by the rules in
   * `projection.service.ts`: `projectWindow` for each head's window, `projectHeads` for the limit
   * on heads. A window here holds one event at most, so its topics are that event's.
   */
  function project(
    before: SentState,
    streams: StoredStream[],
    settingsRevision = '4',
  ): LiveProjection {
    const heads = streams.slice(0, LIVE_MAX_STREAMS).map((stream): LiveHead => {
      const { stream_id, batch_id, sequence } = stream
      const cursor = before.cursors.find((known) => known.stream_id === stream_id)?.sequence
      const distance = cursor === undefined ? -1n : BigInt(sequence) - BigInt(cursor)
      if (distance > 1n) {
        throw new Error('The model holds windows of one event')
      }
      if (distance < 0n) {
        return {
          stream_id,
          batch_id,
          sequence,
          reset: true,
          topics: [...LIVE_TOPICS],
          progress: NO_PROGRESS,
        }
      }
      const topics = distance === 0n ? [] : stream.topics
      return { stream_id, batch_id, sequence, reset: false, topics, progress: NO_PROGRESS }
    })
    return { heads, truncated: streams.length > LIVE_MAX_STREAMS, settingsRevision }
  }

  /** The state of a socket whose last pass read `streams`. */
  function toldOf(streams: StoredStream[]): SentState {
    const subscribed: SentState = { cursors: [], truncated: false, settingsRevision: undefined }
    return sentAfter(project(subscribed, streams))
  }

  /** The frames of a pass after the socket's first. */
  function next(before: SentState, streams: StoredStream[], settingsRevision?: string) {
    const frames = passFrames(before, project(before, streams, settingsRevision), {
      initial: false,
      historyId: HISTORY,
    })
    for (const frame of frames) {
      validate('LiveFrame', frame)
    }
    return frames
  }

  function readyFor(streams: StoredStream[], truncated = false): LiveFrameDto {
    return {
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: streams.map(({ stream_id, sequence, batch_id }) => ({
        stream_id,
        sequence,
        batch_id,
      })),
      truncated,
      history_id: HISTORY,
    }
  }

  const both = [streamA, streamB]
  const movedA: StoredStream = { ...streamA, sequence: AFTER }

  test('what a socket was told is the exact position of each head it was sent', () => {
    assert.deepStrictEqual(toldOf(both), {
      cursors: [
        { stream_id: STREAM_A, sequence: BEFORE },
        { stream_id: STREAM_B, sequence: '7' },
      ],
      truncated: false,
      settingsRevision: '4',
    })
  })

  test('an initial pass is one ready, even from cursors that already match', () => {
    const subscribed: SentState = { ...toldOf(both), settingsRevision: undefined }
    const pass = project(subscribed, both)
    const ready = {
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [
        { stream_id: STREAM_A, sequence: BEFORE, batch_id: BATCH_A },
        { stream_id: STREAM_B, sequence: '7', batch_id: BATCH_B },
      ],
      truncated: false,
    }
    assert.deepStrictEqual<unknown>(
      passFrames(subscribed, pass, { initial: true, historyId: HISTORY }),
      [{ ...ready, history_id: HISTORY }],
    )
    assert.deepStrictEqual<unknown>(
      passFrames(subscribed, pass, { initial: true, historyId: undefined }),
      [ready],
    )
  })

  test('only the streams that moved are announced, then a settings save', () => {
    const changed: LiveFrameDto = {
      type: 'changed',
      protocol: LIVE_PROTOCOL,
      batch_id: BATCH_A,
      stream_id: STREAM_A,
      sequence: AFTER,
      reset: false,
      topics: ['capture'],
      progress_count: 0,
      status_covered: false,
    }
    const settings: LiveFrameDto = {
      type: 'agent_settings',
      protocol: LIVE_PROTOCOL,
      revision: '5',
    }
    const told = toldOf(both)
    assert.deepStrictEqual(next(told, both), [])
    assert.deepStrictEqual(next(told, [movedA, streamB]), [changed])
    assert.deepStrictEqual(next(told, both, '5'), [settings])
    assert.deepStrictEqual(next(told, [movedA, streamB], '5'), [changed, settings])
  })

  test('each session’s progress goes just before its window’s hint, which counts it', () => {
    const told = toldOf(both)
    const pass = project(told, [movedA, streamB])
    const session = (index: number): SessionProgress => ({
      session_id: `60000000-0000-4000-8000-00000000000${index}`,
      status: { seq: '4', text: 'Reading the label', at: '2026-12-01T10:00:00.000Z' },
      min_sort: 'position',
      entries: [],
    })
    const head: LiveHead = {
      ...pass.heads[0]!,
      topics: ['status'],
      progress: { sessions: [session(1), session(2)], statusCovered: true },
    }
    const frames = passFrames(
      told,
      { ...pass, heads: [head, pass.heads[1]!], settingsRevision: '5' },
      { initial: false, historyId: HISTORY },
    )
    for (const frame of frames) {
      validate('LiveFrame', frame)
    }
    assert.deepStrictEqual(
      frames.map(({ type }) => type),
      ['progress', 'progress', 'changed', 'agent_settings'],
    )
    const window = { batch_id: BATCH_A, stream_id: STREAM_A, sequence: AFTER }
    assert.deepInclude(frames[0], { ...window, ...session(1) })
    assert.deepInclude(frames[2], { ...window, progress_count: 2, status_covered: true })
  })

  test('a window the server could not follow is announced as a reset naming every topic', () => {
    const told = toldOf([streamA])
    const pass = project(told, [movedA])
    // `projectWindow` answers so for a kind it has no topics for.
    const head: LiveHead = { ...pass.heads[0]!, reset: true, topics: [...LIVE_TOPICS] }
    const frames = passFrames(
      told,
      { ...pass, heads: [head] },
      { initial: false, historyId: HISTORY },
    )
    assert.deepStrictEqual(frames, [
      {
        type: 'changed',
        protocol: LIVE_PROTOCOL,
        batch_id: BATCH_A,
        stream_id: STREAM_A,
        sequence: AFTER,
        reset: true,
        topics: ['capture', 'media', 'processing', 'review', 'sessions', 'status'],
        progress_count: 0,
        status_covered: false,
      },
    ])
  })

  test('a change no hint can describe is one ready, which stands in for a settings save too', () => {
    const full = Array.from({ length: LIVE_MAX_STREAMS }, (_, index): StoredStream => {
      const suffix = String(index).padStart(12, '0')
      return {
        stream_id: `40000000-0000-4000-8000-${suffix}`,
        batch_id: `50000000-0000-4000-8000-${suffix}`,
        sequence: '1',
        topics: ['capture'],
      }
    })
    const cases: [string, StoredStream[], StoredStream[], LiveFrameDto][] = [
      ['a stream joined', [streamA], both, readyFor(both)],
      ['a stream left', both, [streamB], readyFor([streamB])],
      ['a head went backwards', [movedA, streamB], both, readyFor(both)],
      ['the list was cut short', full, [...full, streamB], readyFor(full, true)],
      ['the list became whole', [...full, streamB], full, readyFor(full)],
    ]
    for (const [name, earlier, now, expected] of cases) {
      const told = toldOf(earlier)
      assert.deepStrictEqual(next(told, now), [expected], name)
      assert.deepStrictEqual(next(told, now, '5'), [expected], name)
      // Once told, the same state again is silent.
      assert.deepStrictEqual(next(sentAfter(project(told, now)), now), [], name)
    }
  })
})
