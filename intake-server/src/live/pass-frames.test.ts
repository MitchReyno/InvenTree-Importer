import { assert, describe, test } from 'vitest'
import { LIVE_PROTOCOL, LIVE_TOPICS, validate, type LiveFrameDto } from '@invimport/contracts'
import { passFrames, sentAfter, type SentState } from './pass-frames.ts'
import type { LiveHead, LiveProjection } from './projection.service.ts'

const STREAM_A = '10000000-0000-4000-8000-000000000001'
const STREAM_B = '10000000-0000-4000-8000-000000000002'
const BATCH_A = '20000000-0000-4000-8000-000000000001'
const BATCH_B = '20000000-0000-4000-8000-000000000002'
const HISTORY = '30000000-0000-4000-8000-000000000001'
const SETTINGS = '4'
const LATER_SETTINGS = '5'

// Two consecutive sequences that are the same JavaScript number.
const BEFORE = '9007199254740992'
const AFTER = '9007199254740993'

const headA: LiveHead = {
  stream_id: STREAM_A,
  batch_id: BATCH_A,
  sequence: BEFORE,
  reset: false,
  topics: [],
}
const headB: LiveHead = {
  stream_id: STREAM_B,
  batch_id: BATCH_B,
  sequence: '7',
  reset: false,
  topics: [],
}
const pass: LiveProjection = {
  heads: [headA, headB],
  truncated: false,
  settingsRevision: SETTINGS,
}
const sent: SentState = {
  cursors: [
    { stream_id: STREAM_A, sequence: BEFORE },
    { stream_id: STREAM_B, sequence: '7' },
  ],
  truncated: false,
  settingsRevision: SETTINGS,
}
const ready: LiveFrameDto = {
  type: 'ready',
  protocol: LIVE_PROTOCOL,
  cursors: [
    { stream_id: STREAM_A, sequence: BEFORE, batch_id: BATCH_A },
    { stream_id: STREAM_B, sequence: '7', batch_id: BATCH_B },
  ],
  truncated: false,
  history_id: HISTORY,
}

function later(before: SentState, next: LiveProjection) {
  const frames = passFrames(before, next, { initial: false, historyId: HISTORY })
  for (const frame of frames) {
    validate('LiveFrame', frame)
  }
  return frames
}

describe('pass-frames', () => {
  test('an initial pass is one ready, even from cursors that already match', () => {
    const subscribed: SentState = { ...sent, settingsRevision: undefined }
    assert.deepStrictEqual(passFrames(subscribed, pass, { initial: true, historyId: HISTORY }), [
      ready,
    ])
    const { history_id: _history, ...unnamed } = ready
    assert.deepStrictEqual(passFrames(subscribed, pass, { initial: true, historyId: undefined }), [
      unnamed,
    ])
  })

  test('a pass that read nothing new sends nothing', () => {
    assert.deepStrictEqual(later(sent, pass), [])
  })

  test('only the streams that moved are announced, then a settings save', () => {
    const moved: LiveHead = { ...headA, sequence: AFTER, topics: ['capture', 'status'] }
    const changed: LiveFrameDto = {
      type: 'changed',
      protocol: LIVE_PROTOCOL,
      batch_id: BATCH_A,
      stream_id: STREAM_A,
      sequence: AFTER,
      reset: false,
      topics: ['capture', 'status'],
      progress_count: 0,
      status_covered: false,
    }
    const settings: LiveFrameDto = {
      type: 'agent_settings',
      protocol: LIVE_PROTOCOL,
      revision: LATER_SETTINGS,
    }
    assert.deepStrictEqual(later(sent, { ...pass, heads: [moved, headB] }), [changed])
    assert.deepStrictEqual(later(sent, { ...pass, settingsRevision: LATER_SETTINGS }), [settings])
    assert.deepStrictEqual(
      later(sent, { ...pass, heads: [moved, headB], settingsRevision: LATER_SETTINGS }),
      [changed, settings],
    )
  })

  test('a reset window is announced as a reset naming every topic', () => {
    const reset: LiveHead = {
      ...headA,
      sequence: AFTER,
      reset: true,
      topics: ['capture', 'media', 'processing', 'review', 'sessions', 'status'],
    }
    assert.deepStrictEqual(later(sent, { ...pass, heads: [reset, headB] }), [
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
    const cases: [string, SentState, LiveProjection, LiveFrameDto][] = [
      ['a stream joined', { ...sent, cursors: [sent.cursors[0]!] }, pass, ready],
      [
        'a stream left',
        sent,
        { ...pass, heads: [headB] },
        { ...ready, cursors: [{ stream_id: STREAM_B, sequence: '7', batch_id: BATCH_B }] },
      ],
      [
        'a head went backwards',
        { ...sent, cursors: [{ stream_id: STREAM_A, sequence: AFTER }, sent.cursors[1]!] },
        pass,
        ready,
      ],
      ['the list was cut short', sent, { ...pass, truncated: true }, { ...ready, truncated: true }],
      ['the list became whole', { ...sent, truncated: true }, pass, ready],
    ]
    for (const [name, before, next, expected] of cases) {
      assert.deepStrictEqual(later(before, next), [expected], name)
      assert.deepStrictEqual(
        later(before, { ...next, settingsRevision: LATER_SETTINGS }),
        [expected],
        name,
      )
    }
  })

  test('what a socket was sent is the pass it was sent, so repeating that pass is silent', () => {
    const next: LiveProjection = {
      heads: [{ ...headA, sequence: AFTER, reset: true, topics: [...LIVE_TOPICS] }],
      truncated: true,
      settingsRevision: LATER_SETTINGS,
    }
    assert.deepStrictEqual(sentAfter(next), {
      cursors: [{ stream_id: STREAM_A, sequence: AFTER }],
      truncated: true,
      settingsRevision: LATER_SETTINGS,
    })
    assert.deepStrictEqual(later(sentAfter(next), next), [])
  })
})
