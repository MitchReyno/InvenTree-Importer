import { assert, test } from 'vitest'
import { validate } from './index.ts'
import { headerClient } from '../generated/client.ts'

const id = '00000000-0000-4000-8000-000000000001'
const work = {
  actor_id: id,
  target_id: id,
  target_context_id: id,
  observed_at: '2026-11-03T00:00:00Z',
  work: [],
  active_sessions: [],
  paused_batches: [],
  paused_truncated: false,
  work_truncated: false,
  sessions_truncated: false,
  batch_steps: [],
}

const noStageWork = {
  questions: 0,
  waiting_questions: 0,
  searching: 0,
  unavailable: 0,
  unsettled: 0,
}
const MATCH_WORK = {
  examine: noStageWork,
  research: noStageWork,
  open_questions: 0,
  held: { research: { choice: 0, other: 0 }, images: { choice: 0, other: 0 } },
}

test('bounded header contracts refuse private session fields and unknown coverage', () => {
  validate('HeaderWork', work)
  const session = {
    attempt_id: id,
    batch_id: id,
    job_id: id,
    stage: 'research',
    state: 'cancelled',
    selection: { provider: 'codex', authentication: 'subscription', model: 'synthetic-only' },
    actual_model: null,
    progress: 'responding',
    occupies_lane: true,
    session_state: null,
    latest_status: null,
    current: true,
  }
  validate('HeaderWork', { ...work, active_sessions: [session] })
  const { current: _current, ...withoutCurrent } = session
  assert.throws(() => validate('HeaderWork', { ...work, active_sessions: [withoutCurrent] }))
  assert.throws(() =>
    validate('HeaderWork', {
      ...work,
      active_sessions: [{ ...session, native_session_id: 'private' }],
    }),
  )
  assert.throws(() =>
    validate('HeaderWork', { ...work, active_sessions: Array.from({ length: 51 }, () => session) }),
  )
  assert.throws(() => validate('HeaderWork', { ...work, sessions_truncated: undefined }))
  assert.throws(() => validate('HeaderWorkQuery', { batch_id: id, target: 'browser-selected' }))
})

test('a held slot is a session fact: neither the read nor a job carries a lane flag', () => {
  const job = {
    kind: 'processing',
    id,
    batch_id: id,
    attempt_id: id,
    stage: 'research',
    state: 'running',
    input_current: true,
    blocked_code: null,
    steps: [{ stage: 'research', state: 'running' }],
    steps_complete: false,
  }
  validate('HeaderWork', { ...work, work: [job] })
  assert.throws(() => validate('HeaderWork', { ...work, lane_occupied: false }))
  assert.throws(() => validate('HeaderWork', { ...work, work: [{ ...job, occupies_lane: false }] }))
})

test('generated header client uses scoped read routes and validated response contracts', async () => {
  const calls: string[] = []
  const client = headerClient('https://app.example.invalid/', 'a'.repeat(64), async (input) => {
    calls.push(String(input))
    return new Response(JSON.stringify(work), { headers: { 'content-type': 'application/json' } })
  })
  assert.deepEqual(await client.work({ batch_id: id }), work)
  assert.strictEqual(new URL(calls[0]).pathname, '/api/v1/header-work')
  assert.strictEqual(new URL(calls[0]).searchParams.get('batch_id'), id)
})

test('the connection target may name its kind, and only the two known kinds', () => {
  const status = {
    actor_id: id,
    target_id: id,
    target_context_id: id,
    target: {
      state: 'reachable',
      freshness: 'fresh',
      observed_at: '2026-11-03T00:00:00Z',
      failure_code: null,
      navigation_url: 'http://127.0.0.1:4999/',
      kind: 'configured',
      label: '127.0.0.1:4999',
    },
  }
  validate('ConnectionStatus', status)
  validate('ConnectionStatus', { ...status, target: { ...status.target, kind: 'owned_test' } })
  validate('ConnectionStatus', { ...status, target: { ...status.target, kind: 'configured' } })
  assert.throws(() =>
    validate('ConnectionStatus', { ...status, target: { ...status.target, kind: 'production' } }),
  )
})

test('the connection target may say where approvals write, its label and writer, and nothing else', () => {
  const status = {
    actor_id: id,
    target_id: id,
    target_context_id: id,
    target: {
      state: 'reachable',
      freshness: 'fresh',
      observed_at: '2026-11-03T00:00:00Z',
      failure_code: null,
      navigation_url: 'https://inventory.example.test/',
      label: 'inventory.example.test',
      kind: 'configured',
    },
  }
  for (const writes of ['owned_test', 'local_inventree', 'designated_server', 'none']) {
    validate('ConnectionStatus', {
      ...status,
      target: { ...status.target, writes, write_label: null, writer_username: null },
    })
  }
  validate('ConnectionStatus', {
    ...status,
    target: {
      ...status.target,
      writes: 'designated_server',
      write_label: 'Workshop InvenTree',
      writer_username: 'intake-writer',
    },
  })
  for (const bad of [
    { writes: 'production' },
    { writes: 'designated_server', write_label: 'x'.repeat(101) },
    { writes: 'designated_server', writer_username: 'bad name' },
    { writes: 'designated_server', writer_token: 'inv-secret' },
  ]) {
    assert.throws(() =>
      validate('ConnectionStatus', { ...status, target: { ...status.target, ...bad } }),
    )
  }
})

test('the connection target carries the InvenTree version once a probe has asked for it', () => {
  const target = {
    state: 'reachable',
    freshness: 'fresh',
    observed_at: '2026-11-03T00:00:00Z',
    failure_code: null,
    navigation_url: 'http://127.0.0.1:4999/',
    label: '127.0.0.1:4999',
    kind: 'configured',
  }
  const status = { actor_id: id, target_id: id, target_context_id: id, target }
  validate('ConnectionStatus', status)
  validate('ConnectionStatus', { ...status, target: { ...target, version: '0.17.10' } })
  validate('ConnectionStatus', { ...status, target: { ...target, version: null } })
  for (const version of ['', 'x'.repeat(65), 'line\nbreak']) {
    assert.throws(() => validate('ConnectionStatus', { ...status, target: { ...target, version } }))
  }
})

test('the header may count each step of a batch', () => {
  validate('HeaderWork', work)
  const step = {
    jobs: 5,
    ready: 3,
    running: 1,
    waiting: 1,
    queued: 0,
    questions: 2,
    failed: 0,
    ready_lots: 3,
  }
  const steps = { examine: step, research: step, images: step }
  const entry = { batch_id: id, paused: false, lots: 12, steps, match_work: MATCH_WORK }
  validate('HeaderWork', { ...work, batch_steps: [entry] })
  validate('HeaderWork', { ...work, batch_steps: [] })
  assert.throws(() =>
    validate('HeaderWork', { ...work, batch_steps: [{ ...entry, steps: { examine: step } }] }),
  )
  assert.throws(() =>
    validate('HeaderWork', {
      ...work,
      batch_steps: [{ ...entry, steps: { ...steps, research: { ...step, ready: -1 } } }],
    }),
  )
  assert.throws(() =>
    validate('HeaderWork', {
      ...work,
      batch_steps: Array.from({ length: 6 }, () => entry),
    }),
  )
})

test('each counted batch says whether it is paused, how many live lots it has and each step’s waiting work', () => {
  const step = {
    jobs: 1,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 1,
    questions: 0,
    failed: 0,
    ready_lots: 0,
  }
  const steps = { examine: step, research: step, images: step }
  const entry = { batch_id: id, paused: true, lots: 0, steps, match_work: MATCH_WORK }
  validate('HeaderWork', { ...work, batch_steps: [entry] })
  for (const field of ['paused', 'lots', 'match_work'] as const) {
    const { [field]: _omitted, ...without } = entry
    assert.throws(
      () => validate('HeaderWork', { ...work, batch_steps: [without] }),
      undefined,
      undefined,
      field,
    )
  }
  for (const field of ['waiting', 'queued', 'questions', 'failed', 'ready_lots'] as const) {
    const { [field]: _omitted, ...without } = step
    assert.throws(
      () =>
        validate('HeaderWork', {
          ...work,
          batch_steps: [{ ...entry, steps: { ...steps, images: without } }],
        }),
      undefined,
      undefined,
      field,
    )
  }
})

test('the header lists up to 20 paused batches by name, and says when there are more', () => {
  const paused = { batch_id: id, title: 'Heyyy batch' }
  validate('HeaderWork', { ...work, paused_batches: [paused], paused_truncated: false })
  validate('HeaderWork', {
    ...work,
    paused_batches: Array.from({ length: 20 }, () => paused),
    paused_truncated: true,
  })
  assert.throws(() =>
    validate('HeaderWork', { ...work, paused_batches: Array.from({ length: 21 }, () => paused) }),
  )
  assert.throws(() =>
    validate('HeaderWork', { ...work, paused_batches: [{ ...paused, title: '' }] }),
  )
  const { paused_truncated: _omitted, ...withoutFlag } = work
  assert.throws(() => validate('HeaderWork', withoutFlag))
})
