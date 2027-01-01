import { assert, test } from 'vitest'
import { strictJson } from './json.ts'
import {
  validate,
  LIVE_MAX_PROGRESS_FRAMES,
  LIVE_PROGRESS_ENTRIES,
  LIVE_PROTOCOL,
  LIVE_TOPICS,
} from './index.ts'

const stream = '10000000-0000-4000-8000-000000000001'
const batch = '20000000-0000-4000-8000-000000000002'
const session = '30000000-0000-4000-8000-000000000003'
const changed = {
  type: 'changed',
  protocol: LIVE_PROTOCOL,
  batch_id: batch,
  stream_id: stream,
  sequence: '9007199254740993',
  reset: false,
  topics: ['capture', 'status'],
  progress_count: 0,
  status_covered: false,
}
const progress = {
  type: 'progress',
  protocol: LIVE_PROTOCOL,
  batch_id: batch,
  stream_id: stream,
  sequence: '9007199254740993',
  session_id: session,
  status: { seq: '4', text: 'Reading the label', at: '2026-12-06T01:00:00.000Z' },
  min_sort: null,
  entries: [],
}
const entry = (index: number) => ({
  id: `outbox:${session}:${index + 1}`,
  at: '2026-12-06T01:00:00.000Z',
  summary: 'Proposed a part',
})

test('live schemas preserve exact cursors and reject command payloads, overflow and extra data', () => {
  const subscription = {
    type: 'subscribe',
    protocol: LIVE_PROTOCOL,
    csrf_token: 'a'.repeat(64),
    cursors: [{ stream_id: stream, sequence: '9007199254740993' }],
  }
  validate('LiveSubscribe', subscription)
  validate('LiveFrame', { ...changed, reset: true, topics: [...LIVE_TOPICS] })
  // A reset that leaves a topic out would let a later build skip a read it changed.
  assert.throws(() => validate('LiveFrame', { ...changed, reset: true, topics: ['status'] }))
  assert.throws(() =>
    validate('LiveFrame', { ...changed, reset: true, topics: LIVE_TOPICS.slice(1) }),
  )
  for (const invalid of [
    { ...subscription, protocol: 'bench-intake-live/1' },
    { ...subscription, protocol: 'bench-intake-live/2' },
    { ...subscription, batch_id: null },
    { ...subscription, batch_id: batch },
    { ...subscription, command: { action: 'cancel' } },
    { ...subscription, cursors: [{ stream_id: stream, sequence: 9007199254740992 }] },
    { ...subscription, cursors: [{ stream_id: stream, sequence: '9223372036854775808' }] },
    { ...subscription, cursors: Array.from({ length: 101 }, () => subscription.cursors[0]) },
    { ...subscription, cursors: [{ stream_id: stream, sequence: '1', batch_id: batch }] },
    { ...subscription, csrf_token: 'invalid' },
  ])
    assert.throws(() => validate('LiveSubscribe', invalid))
  assert.throws(() => validate('LiveFrame', { ...changed, private_bytes: 'hidden' }))
})

test('protocol /3 hints carry topics and progress counts, and ready binds each stream to its batch', () => {
  validate('LiveFrame', changed)
  validate('LiveFrame', {
    type: 'ready',
    protocol: LIVE_PROTOCOL,
    cursors: [{ stream_id: stream, sequence: '1', batch_id: batch }],
    truncated: false,
  })
  // Later servers add the history ID; this build decodes it already.
  validate('LiveFrame', {
    type: 'ready',
    protocol: LIVE_PROTOCOL,
    cursors: [],
    truncated: false,
    history_id: batch,
  })
  const { topics: _topics, ...untopical } = changed
  for (const invalid of [
    untopical,
    { ...changed, protocol: 'bench-intake-live/1' },
    { ...changed, protocol: 'bench-intake-live/2' },
    { ...changed, topics: [] },
    { ...changed, topics: ['capture', 'capture'] },
    { ...changed, topics: ['inventory'] },
    { ...changed, progress_count: -1 },
    { ...changed, progress_count: LIVE_MAX_PROGRESS_FRAMES + 1 },
    { ...changed, status_covered: 'yes' },
    {
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: stream, sequence: '1' }],
      truncated: false,
    },
  ])
    assert.throws(() => validate('LiveFrame', invalid))
})

test('an agent_settings frame carries its revision and nothing else', () => {
  const frame = { type: 'agent_settings', protocol: LIVE_PROTOCOL, revision: '9007199254740993' }
  validate('LiveFrame', frame)
  for (const invalid of [
    { type: 'agent_settings', protocol: LIVE_PROTOCOL },
    { ...frame, revision: 7 },
    { ...frame, revision: '-1' },
    { ...frame, protocol: 'bench-intake-live/2' },
    { ...frame, settings: { default_provider: 'claude' } },
    { ...frame, batch_id: batch },
  ]) {
    assert.throws(() => validate('LiveFrame', invalid))
  }
})

test('progress frames are bounded, display-only content', () => {
  validate('LiveFrame', progress)
  validate('LiveFrame', {
    ...progress,
    status: null,
    entries: Array.from({ length: LIVE_PROGRESS_ENTRIES }, (_, index) => entry(index)),
  })
  for (const invalid of [
    { ...progress, status: { ...progress.status, text: 'x'.repeat(121) } },
    {
      ...progress,
      entries: Array.from({ length: LIVE_PROGRESS_ENTRIES + 1 }, (_, index) => entry(index)),
    },
    { ...progress, entries: [{ ...entry(0), summary: 'x'.repeat(301) }] },
    { ...progress, entries: [{ ...entry(0), id: 'not-an-entry' }] },
    { ...progress, min_sort: 'has spaces' },
    { ...progress, command: { action: 'cancel' } },
  ])
    assert.throws(() => validate('LiveFrame', invalid))
})

test('strict JSON limits UTF-8 bytes consistently for non-ASCII browser input', () => {
  assert.strictEqual(strictJson(JSON.stringify('é'.repeat(100))), 'é'.repeat(100))
  assert.throws(() => strictJson(JSON.stringify('é'.repeat(131072))), /json_too_large/)
})

test('explicit larger JSON budgets keep the default HTTP limit and every structural refusal', () => {
  const large = JSON.stringify('x'.repeat(300000))
  assert.throws(() => strictJson(large), /json_too_large/)
  assert.strictEqual(strictJson(large, 2 * 1024 * 1024), 'x'.repeat(300000))
  assert.throws(() => strictJson('{"same":1,"same":2}', 2 * 1024 * 1024), /duplicate_json_key/)
  assert.throws(() => strictJson('{"id":9007199254740993}', 2 * 1024 * 1024), /unsafe_json_number/)
  assert.throws(() => strictJson('{}', 12 * 1024 * 1024 + 1), /invalid_json_limit/)
})

test('readiness says approvals are separately supervised and names the class of target they write to', () => {
  const readiness = {
    status: 'ready',
    api_version: 'bench-intake-app/1',
    deployment: 'restricted-local-development',
    identity: 'development_key',
    web: 'unavailable',
    media: 'disabled',
    updates: 'websocket-with-polling-fallback',
    apply: 'separately-supervised',
  }
  for (const target of ['owned_test', 'local_inventree', 'designated_server', 'none']) {
    validate('Readiness', { ...readiness, apply_target: target })
    validate('Readiness', { ...readiness, identity: 'inventree_login', apply_target: target })
  }
  assert.throws(() => validate('Readiness', readiness))
  assert.throws(() => validate('Readiness', { ...readiness, apply_target: 'production' }))
  assert.throws(() =>
    validate('Readiness', {
      ...readiness,
      apply: 'separately-supervised-owned-fake-only',
      apply_target: 'owned_test',
    }),
  )
  assert.throws(() =>
    validate('Readiness', { ...readiness, apply_target: 'none', origin: 'http://x.test' }),
  )
})
