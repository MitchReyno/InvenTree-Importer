import { assert } from '@invimport/test-kit/assert'
import { test } from 'vitest'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { ProcessingImagesProposal } from '../../../src/images-review.ts'
import { validate } from '../../../src/index.ts'
import { SessionHistory } from '../../../src/sessions.ts'

// Fields later servers add. This client decodes responses with or without them.
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = '2026-12-04T01:02:03.004Z'
const cursor = { stream_id: id(1), sequence: '42' }

test('a status line decodes with its outbox sequence, and without it', () => {
  validate('SessionLatestStatus', { text: 'Reading the label', at })
  validate('SessionLatestStatus', { text: 'Reading the label', at, seq: '7' })
  assert.throws(() => validate('SessionLatestStatus', { text: 'x', at, seq: 'seven' }))
})

test('a Processing snapshot decodes with archive state, per-job chat eligibility and a settings revision', () => {
  const job = {
    id: id(2),
    subject_id: null,
    stage: 'examine',
    revision: '3',
    state: 'running',
    attempt_id: id(3),
    input_sha256: 'a'.repeat(64),
    attempt_number: '1',
    qualification: 'native_unverified',
    latest_status: { text: 'Comparing markings', at, seq: '9' },
    start_fresh: { allowed: false, reason: 'session_reap_pending', settings_revision: null },
    chat_eligible: true,
    proposals: [],
    questions: [],
  }
  const snapshot = {
    runner_status: 'native_unverified',
    batch_id: id(4),
    capture_revision: '5',
    jobs: [job],
    cursor,
    archived: false,
  }
  validate('ProcessingSnapshot', snapshot)
  validate('ProcessingSnapshot', {
    ...snapshot,
    jobs: [{ ...job, start_fresh: { allowed: true, settings_revision: '12' } }],
  })
  const { archived: _archived, ...older } = snapshot
  const { chat_eligible: _chat, latest_status: _status, start_fresh: _fresh, ...olderJob } = job
  validate('ProcessingSnapshot', { ...older, jobs: [olderJob] })
})

test('history and Recent activity decode with their stream cursor, bottom cursor and full-page flag', () => {
  validate('BatchActivity', { entries: [] })
  validate('BatchActivity', { entries: [], stream_cursor: cursor })
  // A whole page needs session metadata; these are the page-level fields beside it.
  const page = Type.Pick(SessionHistory, ['before', 'bottom_cursor', 'page_full', 'stream_cursor'])
  assert.ok(Value.Check(page, {}))
  assert.ok(
    Value.Check(page, {
      before: 'b1',
      bottom_cursor: 'b1',
      page_full: true,
      stream_cursor: cursor,
    }),
  )
  assert.ok(!Value.Check(page, { stream_cursor: { stream_id: id(1) } }))
})

test('an Images proposal decodes with the attempt that made it', () => {
  const { crops: _crops, ...withoutCrops } = ProcessingImagesProposal.properties
  const proposal = Type.Object(withoutCrops, { additionalProperties: false })
  const value = {
    proposal_id: id(5),
    job_id: id(6),
    lot_id: id(7),
    summary: 'Proposed by Images from 3 photos',
    created_at: at,
    stale: false,
  }
  assert.ok(Value.Check(proposal, value))
  assert.ok(Value.Check(proposal, { ...value, attempt_id: id(8) }))
  assert.ok(!Value.Check(proposal, { ...value, attempt_id: 'not-an-id' }))
})

test('bootstrap decodes with or without the history a later server names', () => {
  const bootstrap = {
    mode: 'development-key',
    banner: 'Single-operator development mode — not a verified human session',
    status: 'configured',
    actor_id: id(9),
    target_id: id(10),
    target_context_id: id(11),
    mutation_enabled: false,
    permission_gate: 'deferred_T11',
    csrf_token: 'a'.repeat(64),
  }
  validate('Bootstrap', bootstrap)
  validate('Bootstrap', { ...bootstrap, history_id: id(12) })
  assert.throws(() => validate('Bootstrap', { ...bootstrap, history_id: 'restored' }))
})
