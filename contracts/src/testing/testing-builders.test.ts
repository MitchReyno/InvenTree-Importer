import { DEFAULT_DECISION_SETTINGS } from '../agents.ts'
import { assert, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { Type } from '@sinclair/typebox'
import {
  LIVE_PROTOCOL,
  projectRecords,
  validate,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type ProcessingJobDto,
} from '../index.ts'
import {
  batchRecords,
  bootstrapReply,
  captureLot,
  captureNote,
  captureSnapshot,
  checkedPart,
  clientRoutes,
  continuationFor,
  continued,
  healthReply,
  liveAgentSettings,
  liveChanged,
  liveReady,
  nextCapture,
  nextProcessing,
  jobsProblem,
  processingJob,
  processingProblem,
  processingSnapshot,
  sessionAttempt,
  successStatus,
  TEST_IDS,
  testId,
} from './index.ts'

const lotA = TEST_IDS.lot
const lotB = '20000000-0000-4000-8000-00000000000b'

/** Two operator `add_lot` edits on a new batch: one event and one batch revision each. */
function twoLots() {
  return [lotA, lotB].reduce(
    (read, id, index) =>
      nextCapture(read, { events: 1, batch: 1 }, (stepped) => ({
        ...stepped,
        lots: [...stepped.lots, captureLot({ id, label: `Packet ${'AB'[index]}` })],
        notes: [...stepped.notes, captureNote({ id: testId('e', index + 1), subject_id: id })],
      })),
    captureSnapshot(),
  )
}

test('every builder returns a value its contract accepts', () => {
  // Queueing Research commits one `processing_changed` event (`processing/jobs/jobs.service.ts`).
  const lots = twoLots()
  const processing = nextProcessing(processingSnapshot(lots), { events: 1 }, (read) => ({
    ...read,
    jobs: [processingJob()],
  }))
  const capture = nextCapture(lots, { events: 1 })
  assert.strictEqual(processing.cursor.sequence, '4')
  assert.deepEqual(processing.cursor, capture.cursor)
  validate('CaptureSnapshot', capture)
  validate('ProcessingSnapshot', processing)
  validate('BatchRecords', batchRecords(capture, { processing }))
  validate('Bootstrap', bootstrapReply())
  validate('Health', healthReply())
  validate('LiveFrame', liveChanged(capture, ['capture']))
  validate('LiveFrame', liveReady([capture]))
  assert.deepEqual(liveAgentSettings('4'), {
    type: 'agent_settings',
    protocol: 'bench-intake-live/3',
    revision: '4',
  })
  assert.throws(() => liveAgentSettings('four'), /LiveFrame.*revision/)
})

test('an override the contract refuses throws, naming the contract and the field', () => {
  assert.throws(() => captureSnapshot({ title: '' }), /CaptureSnapshot.*title/)
  assert.throws(() => captureSnapshot({ revision: '0' }), /CaptureSnapshot.*revision/)
  assert.throws(
    () => processingSnapshot(captureSnapshot(), { jobs: [{ ...processingJob(), revision: '-1' }] }),
    /ProcessingSnapshot.*revision/,
  )
  assert.throws(() => bootstrapReply({ csrf_token: 'short' }), /Bootstrap.*csrf_token/)
  assert.throws(
    () => bootstrapReply({ status: 'setup_required' }),
    /csrf_token set with status setup_required/,
  )
  assert.throws(
    () => bootstrapReply({ media_enabled: true }, { database: false }),
    /media_enabled with no database/,
  )
  assert.throws(() => liveChanged(captureSnapshot(), []), /LiveFrame/)
  assert.throws(() => captureLot({ label: '' }), /CaptureLot.*label/)
  assert.throws(() => processingJob({ revision: '-1' }), /ProcessingJob.*revision/)
})

test('a Part edit raises the batch and the Part under one event, and the step owns that', () => {
  const partId = testId('9', 1)
  const withPart = nextCapture(twoLots(), { events: 1, batch: 1 }, (read) => ({
    ...read,
    parts: [{ id: partId, label: '1N4148 diode', revision: '1', choice: { mode: 'unset' } }],
  }))
  const after = nextCapture(withPart, { events: 1, batch: 1, parts: { [partId]: 1 } })
  assert.strictEqual(after.parts[0].revision, '2')
  assert.throws(
    () =>
      nextCapture(withPart, { events: 1, batch: 1 }, (read) => ({
        ...read,
        parts: read.parts.map((each) => ({ ...each, revision: '2' })),
      })),
    /capture_step_owns_revisions/,
  )
  assert.throws(
    () => nextCapture(withPart, { events: 1, parts: { [lotA]: 1 } }),
    /capture_step_unknown_part/,
  )
})

test('a batch created at another time dates its creation note with it', () => {
  const at = '2026-12-01T09:30:00.000Z'
  assert.strictEqual(captureSnapshot({ updated_at: at }).notes[0].created_at, at)
})

test('a note a step writes is dated with the step, as one transaction writes both', () => {
  const add = (created_at: string) =>
    nextCapture(captureSnapshot(), { events: 1, batch: 1 }, (read) => ({
      ...read,
      updated_at: '2026-11-02T00:05:00.000Z',
      lots: [captureLot()],
      notes: [
        ...read.notes,
        captureNote({ id: testId('e', 1), subject_id: TEST_IDS.lot, created_at }),
      ],
    }))
  assert.strictEqual(add('2026-11-02T00:05:00.000Z').notes.length, 2)
  assert.throws(() => add('2026-11-02T00:00:00.000Z'), /capture_step_note_time/)
})

test('a step over several commits keeps each note at its own time between the two reads', () => {
  const twice = (created_at: string) =>
    nextCapture(captureSnapshot(), { events: 2, batch: 2 }, (read) => ({
      ...read,
      updated_at: '2026-11-02T00:05:00.000Z',
      lots: [captureLot()],
      notes: [
        ...read.notes,
        captureNote({ id: testId('e', 1), subject_id: TEST_IDS.lot, created_at }),
        captureNote({
          id: testId('e', 2),
          subject_id: TEST_IDS.lot,
          created_at: '2026-11-02T00:05:00.000Z',
        }),
      ],
    }))
  assert.strictEqual(twice('2026-11-02T00:03:00.000Z').notes.length, 3)
  assert.throws(() => twice('2026-11-02T00:06:00.000Z'), /capture_step_note_time/)
  assert.throws(() => twice('not-a-date'), /created_at not-a-date/)
})

test('a part builder names a missing field', () => {
  assert.throws(() => captureLot({ label: undefined }), /refuses the built value: \/label/)
})

test('Processing and bootstrap builders name a malformed field before reading it', () => {
  const read = processingSnapshot(twoLots())
  assert.throws(
    () => nextProcessing(read, { events: 0 }, (each) => ({ ...each, jobs: undefined as never })),
    /ProcessingSnapshot refuses the built value: \/jobs/,
  )
  assert.throws(
    () => bootstrapReply({ status: 'setup_required', csrf_token: undefined }),
    /Bootstrap refuses the built value: \/csrf_token/,
  )
  assert.throws(
    () => captureSnapshot({ updated_at: '2026-11-02T00:00:00Z' }),
    /CaptureSnapshot refuses the built value: \/updated_at/,
  )
})

test('a step stops at the int64 maximum, as the server counters do', () => {
  const max = '9223372036854775807'
  const at = (sequence: string) =>
    captureSnapshot({ cursor: { stream_id: TEST_IDS.stream, sequence } })
  assert.doesNotThrow(() =>
    nextCapture(at('9223372036854775806'), { events: 1, batch: 1 }, (read) => read),
  )
  assert.throws(
    () => nextCapture(at(max), { events: 1, batch: 1 }, (read) => read),
    /step_counter_overflow/,
  )
})

test('a step keeps every earlier note and observation unchanged, as the database does', () => {
  const lots = twoLots()
  const observed = nextCapture(lots, { events: 1 }, (read) => ({
    ...read,
    observations: [
      {
        id: testId('b', 1),
        model: 'part',
        pk: '7',
        target_context_id: TEST_IDS.targetContext,
        label: 'Resistor',
        observed_at: lots.updated_at,
      },
    ],
  }))
  for (const rewrite of [
    (read: CaptureSnapshotDto) => ({
      ...read,
      observations: [{ ...read.observations[0], pk: '8' }],
    }),
    (read: CaptureSnapshotDto) => ({ ...read, observations: [] }),
    (read: CaptureSnapshotDto) => ({ ...read, notes: [] }),
  ]) {
    assert.throws(
      () => nextCapture(observed, { events: 1, batch: 1 }, rewrite),
      /capture_step_row_rewritten/,
    )
  }
  assert.doesNotThrow(() => nextCapture(observed, { events: 1, batch: 1 }, (read) => read))
})

test('a read lists each note and observation once, as their primary keys require', () => {
  const lots = twoLots()
  const observation = {
    id: testId('b', 1),
    model: 'part' as const,
    pk: '7',
    target_context_id: TEST_IDS.targetContext,
    label: 'Resistor',
    observed_at: lots.updated_at,
  }
  const observed = nextCapture(lots, { events: 1 }, (read) => ({
    ...read,
    observations: [observation],
  }))
  assert.throws(
    () =>
      nextCapture(observed, { events: 0 }, (read) => ({
        ...read,
        observations: [{ ...observation, pk: '8' }, ...read.observations],
      })),
    /\/observations .* is listed twice/,
  )
  assert.throws(
    () =>
      nextCapture(observed, { events: 1, batch: 1 }, (read) => ({
        ...read,
        notes: [{ ...read.notes[0], text: 'copied' }, ...read.notes],
      })),
    /\/notes .* is listed twice/,
  )
  assert.throws(
    () => nextCapture({ ...observed, observations: [observation, observation] }, { events: 0 }),
    /\/observations .* is listed twice/,
  )
  assert.throws(
    () => captureSnapshot({ notes: [captureNote(), captureNote()] }),
    /\/notes .* is listed twice/,
  )
  assert.doesNotThrow(() =>
    nextCapture(observed, { events: 1 }, (read) => ({
      ...read,
      observations: [...read.observations, { ...observation, id: testId('b', 2), pk: '8' }],
    })),
  )
})

test('a step refuses a repeat in its earlier read, even when the callback drops it', () => {
  const lots = twoLots()
  const observation = {
    id: testId('b', 1),
    model: 'part' as const,
    pk: '7',
    target_context_id: TEST_IDS.targetContext,
    label: 'Resistor',
    observed_at: lots.updated_at,
  }
  assert.throws(
    () =>
      nextCapture({ ...lots, observations: [observation, observation] }, { events: 0 }, (read) => ({
        ...read,
        observations: [observation],
      })),
    /\/observations .* is listed twice/,
  )
})

test('every builder input is checked whole, so null, an empty ID or a stray key is refused', () => {
  const lots = twoLots()
  const read = processingSnapshot(lots)
  const refusals: [() => unknown, RegExp][] = [
    [() => nextCapture(lots, { events: 1, lots: { '': 1 } }), /CaptureStep refuses/],
    [() => nextCapture(lots, { events: 1, parts: { '': 1 } }), /CaptureStep refuses/],
    [() => nextCapture(lots, { events: 1, batch: null as never }), /CaptureStep refuses/],
    [() => nextCapture(lots, { events: 1, extra: 1 } as never), /CaptureStep refuses/],
    [() => nextProcessing(read, { events: 1, capture: null as never }), /ProcessingStep refuses/],
    [() => nextProcessing(read, { events: 1, jobs: { '': 1 } }), /ProcessingStep refuses/],
    [() => liveReady([lots], { truncated: null as never }), /LiveReadyOptions refuses/],
    [() => liveReady([lots, nextCapture(lots, { events: 1 })]), /\/cursors .* is listed twice/],
    [() => liveChanged({ cursor: null } as never, []), /StreamRead refuses/],
    [() => bootstrapReply({}, { database: null as never }), /BootstrapOptions refuses/],
    [() => continued(sessionAttempt(), { current: null as never }), /ContinuationView refuses/],
  ]
  for (const [build, refused] of refusals) {
    assert.throws(build, refused)
  }
  assert.doesNotThrow(() => nextCapture(lots, { events: 1, lots: { [lots.lots[0].id]: 1 } }))
  assert.doesNotThrow(() => nextProcessing(read, { events: 1 }))
  const other = captureSnapshot({
    id: testId('a', 9),
    cursor: { stream_id: testId('5', 9), sequence: '1' },
  })
  assert.doesNotThrow(() => liveReady([lots, other], { truncated: false }))
  assert.doesNotThrow(() => bootstrapReply({}, { database: true }))
  assert.doesNotThrow(() => continued(sessionAttempt(), { current: true }))
})

test('batchRecords refuses a misspelt option and a lot group that is not a Map', () => {
  const capture = twoLots()
  const lot = capture.lots[0].id
  assert.throws(
    () => batchRecords(capture, { datasheetSubject: [lot] } as never),
    /RecordsOptions refuses the built value/,
  )
  assert.throws(
    () => batchRecords(capture, { lotGroups: {} as never }),
    /RecordsOptions refuses the built value: \/lotGroups/,
  )
  assert.throws(
    () => batchRecords(capture, { lotGroups: new Map([[lot, testId('6', 1)]]) as never }),
    /RecordsOptions \/lotGroups .* refuses the built value: \/ids/,
  )
  assert.throws(
    () => batchRecords(capture, { lotGroups: new Map([['x', [testId('6', 1)]]]) }),
    /RecordsOptions \/lotGroups x refuses the built value: \/lot/,
  )
  assert.doesNotThrow(() =>
    batchRecords(capture, {
      datasheets: [{ subjectId: lot, versionId: testId('6', 1) }],
      lotGroups: new Map([[lot, [testId('6', 1)]]]),
    }),
  )
})

test('nextCapture refuses a baseline no server holds, even when the step would hide it', () => {
  const lot = captureLot()
  const baseline = { ...captureSnapshot({ revision: '2', lots: [lot] }), revision: '1' }
  assert.throws(
    () => nextCapture(baseline, { events: 1, batch: 1 }),
    /\/revision holds subjects at creation/,
  )
  assert.doesNotThrow(() =>
    nextCapture(captureSnapshot({ revision: '2', lots: [lot] }), { events: 1, batch: 1 }),
  )
})

test('a step raise held in a Map is refused, not read as no raise', () => {
  const lot = captureLot()
  const before = captureSnapshot({ revision: '2', lots: [lot] })
  assert.throws(
    () => nextCapture(before, { events: 1, lots: new Map([[lot.id, 1]]) as never }),
    /CaptureStep refuses the built value: \/lots is not JSON data/,
  )
  assert.strictEqual(
    nextCapture(before, { events: 1, lots: { [lot.id]: 1 } }).lots[0].revision,
    '2',
  )
})

test('an array subclass or a cycle in a checked input is refused at its path', () => {
  class Notes extends Array {}
  const notes = Notes.from([captureNote()])
  assert.throws(
    () => captureSnapshot({ notes }),
    /CaptureSnapshot refuses the built value: \/notes is not JSON data/,
  )
  const lot = captureLot()
  const before = captureSnapshot({ revision: '2', lots: [lot] })
  const lots: Record<string, unknown> = { [lot.id]: 1 }
  lots.self = lots
  assert.throws(
    () => nextCapture(before, { events: 1, lots: lots as never }),
    /CaptureStep refuses the built value: \/lots\/self is not JSON data/,
  )
  const shared = { [lot.id]: 1 }
  assert.doesNotThrow(() => checkedPart('Shared', Type.Object({}), { a: shared, b: shared }))
})

test('an explicit undefined is refused at its path, while omitting the field passes', () => {
  assert.throws(
    () => captureLot({ excluded: undefined }),
    /CaptureLot refuses the built value: \/excluded is not JSON data/,
  )
  assert.doesNotThrow(() => captureLot({}))
})

test('an options or overrides argument refuses an explicit undefined, while omitting it passes', () => {
  const capture = captureSnapshot()
  assert.throws(
    () => batchRecords(capture, { lotGroups: undefined }),
    /RecordsOptions refuses the built value: \/lotGroups is not JSON data/,
  )
  assert.doesNotThrow(() => batchRecords(capture, {}))
  const view = { session_state: 'failed', attempt_state: 'failed', current: false } as const
  assert.throws(
    () => continuationFor({ ...view, paused: undefined }),
    /continuationFor refuses the built value: \/paused is not JSON data/,
  )
  assert.doesNotThrow(() => continuationFor(view))
})

test('processingJob builds an unclaimed row with no attempt, and refuses one given an attempt', () => {
  const unclaimed = processingJob({ state: 'unclaimed' })
  assert.deepEqual(Object.keys(unclaimed).sort(), [
    'can_cancel',
    'id',
    'proposals',
    'questions',
    'revision',
    'stage',
    'state',
    'subject_id',
  ])
  assert.throws(
    () => processingJob({ state: 'unclaimed', attempt_id: TEST_IDS.attempt }),
    /job .* has no attempt but carries attempt_id/,
  )
})

test('processingJob names media over a limit on a waiting lot and on one with a session', () => {
  const blocked_code = 'media_input_capacity' as const
  assert.deepInclude(processingJob({ state: 'unclaimed', blocked_code }), { blocked_code })
  assert.deepInclude(processingJob({ state: 'running', blocked_code }), { blocked_code })
})

test('processingJob builds a job whose wait ended with no attempt, only in a state a wait ends in', () => {
  const ended = processingJob({ state: 'failed' }, { ended: true })
  assert.notProperty(ended, 'attempt_id')
  assert.strictEqual(ended.can_cancel, false)
  // It failed for its size, and no other end has a reason.
  assert.strictEqual(ended.blocked_code, 'media_input_capacity')
  assert.notProperty(processingJob({ state: 'cancelled' }, { ended: true }), 'blocked_code')
  const { blocked_code, ...unexplained } = ended
  assert.throws(
    () => processingJob({ state: 'cancelled', blocked_code }, { ended: true }),
    /is cancelled but blocked by media_input_capacity/,
  )
  assert.throws(
    () => processingSnapshot(twoLots(), { jobs: [unexplained] }),
    /is failed but blocked by undefined/,
  )
  assert.throws(() => processingJob({ state: 'running' }, { ended: true }), /running with no/)
  assert.throws(
    () => processingJob({ state: 'failed' }, { ended: 'yes' } as never),
    /ProcessingJob options refuses the built value: \/ended/,
  )
  assert.throws(
    () => processingJob({ state: 'failed', can_cancel: true }, { ended: true }),
    /can be cancelled/,
  )
  assert.throws(
    () =>
      processingJob({ state: 'failed', blocked_code: 'worker_version_conflict' }, { ended: true }),
    /is failed but blocked by/,
  )
})

test('every builder given a Capture read applies the Capture rules to it', () => {
  const capture = twoLots()
  const badTime = { ...capture, updated_at: 'yesterday' }
  const processing = processingSnapshot(capture)
  const later = nextCapture(capture, { events: 1 })
  assert.throws(
    () => nextProcessing(processing, { events: 1, capture: { ...later, updated_at: 'yesterday' } }),
    /CaptureSnapshot refuses the built value: \/updated_at yesterday is not an ISO time/,
  )
  assert.doesNotThrow(() => nextProcessing(processing, { events: 1, capture: later }))
  assert.throws(() => processingSnapshot(badTime), /\/updated_at yesterday is not an ISO time/)
  assert.throws(() => batchRecords(badTime), /\/updated_at yesterday is not an ISO time/)
})

test('every builder given a Processing read applies the Processing rules to it', () => {
  const capture = twoLots()
  const valid = processingSnapshot(capture, { jobs: [processingJob()] })
  const hidden = {
    ...valid,
    jobs: [processingJob()].map((job) => ({
      ...job,
      blocked_code: 'retained_evidence_required' as const,
    })),
  }
  const restore = (read: ProcessingSnapshotDto) => ({ ...read, jobs: valid.jobs })
  assert.throws(() => nextProcessing(hidden, { events: 0 }, restore), /is queued but blocked by/)
  assert.doesNotThrow(() => nextProcessing(valid, { events: 0 }, restore))
  const other = { ...valid, batch_id: TEST_IDS.job }
  assert.throws(
    () => batchRecords(capture, { processing: other }),
    /ProcessingSnapshot refuses the built value: batch, revision, archive and cursor/,
  )
  assert.doesNotThrow(() => batchRecords(capture, { processing: valid }))
})

test('processingSnapshot refuses a previous read passed as overrides, as it sets those fields', () => {
  const capture = captureSnapshot()
  const previous = processingSnapshot(capture)
  assert.throws(
    () => processingSnapshot(capture, previous),
    /ProcessingSnapshot refuses the built value: \/batch_id is set from the Capture read/,
  )
  const { batch_id: _b, capture_revision: _r, archived: _a, cursor: _c, ...rest } = previous
  assert.doesNotThrow(() => processingSnapshot(capture, rest))
})

test('exactly the Examine job has no subject, as the database requires', () => {
  const capture = captureSnapshot()
  assert.throws(
    () => processingSnapshot(capture, { jobs: [processingJob({ subject_id: null })] }),
    /job .* is research with subject null/,
  )
  assert.doesNotThrow(() =>
    processingSnapshot(capture, { jobs: [processingJob({ stage: 'examine', subject_id: null })] }),
  )
})

test('continuationFor refuses a flag that is present but not a boolean', () => {
  const view = { session_state: 'failed', attempt_state: 'failed', current: false } as const
  assert.throws(
    () => continuationFor({ ...view, paused: null as never }),
    /continuationFor refuses the built value: \/paused/,
  )
  assert.throws(
    () => continuationFor({ ...view, ...({ pausd: true } as object) }),
    /continuationFor refuses the built value: \/pausd/,
  )
})

test('a builder refuses an overrides or options argument that is not an object', () => {
  const capture = twoLots()
  const refusals: [string, () => unknown][] = [
    ['CaptureNote', () => captureNote(null as never)],
    ['CaptureLot', () => captureLot([] as never)],
    ['CaptureSnapshot', () => captureSnapshot(null as never)],
    ['Bootstrap', () => bootstrapReply(null as never)],
    ['ProcessingJob', () => processingJob([] as never)],
    ['ProcessingSnapshot', () => processingSnapshot(capture, null as never)],
    ['SessionHistoryAttempt', () => sessionAttempt(null as never)],
    ['Bootstrap', () => bootstrapReply(new Date() as never)],
  ]
  for (const [label, build] of refusals) {
    ;(() => {
      const nodeErrorPattern = new RegExp(
        `^Error: ${label} refuses the built value: / is not an object`,
      )
      let thrown: unknown = undefined
      let didThrow = false
      try {
        build()
      } catch (error) {
        didThrow = true
        thrown = error
      }
      assert.strictEqual(didThrow, true)
      assert.match(String(thrown), nodeErrorPattern)
    })()
  }
  assert.throws(() => liveReady(null as never), /LiveReads refuses the built value/)
  assert.throws(() => liveChanged(capture, null as never), /LiveTopics refuses the built value/)
  const date = new Date() as never
  assert.throws(
    () => bootstrapReply({}, date),
    /BootstrapOptions refuses the built value: \/ is not/,
  )
  assert.throws(
    () => batchRecords(capture, date),
    /RecordsOptions refuses the built value: \/ is not/,
  )
  assert.throws(
    () => liveReady([capture], date),
    /LiveReadyOptions refuses the built value: \/ is not/,
  )
  assert.doesNotThrow(() => liveReady([]))
})

test('liveReady takes one read per batch, as the server sends one head each', () => {
  const capture = twoLots()
  const moved = { ...capture, cursor: { stream_id: testId('5', 8), sequence: '1' } }
  assert.throws(() => liveReady([capture, moved]), /\/cursors .* is listed twice/)
})

test('a supplied value that is present but wrong is refused, not read as absent', () => {
  const capture = twoLots()
  assert.throws(
    () => batchRecords(capture, { processing: null as never }),
    /RecordsOptions refuses the built value: \/processing/,
  )
  assert.throws(
    () => batchRecords(capture, { match: null as never }),
    /RecordsOptions refuses the built value: \/match/,
  )
  assert.throws(
    () => liveReady([capture], { history_id: '' }),
    /LiveFrame refuses the built value: \/history_id/,
  )
  assert.throws(
    () => continued({ ...sessionAttempt(), session_state: 'bogus' as never }, { current: true }),
    /SessionHistoryAttempt refuses the built value: \/session_state/,
  )
})

test('a Capture read holds its cursor within int64, as the stream head does', () => {
  const at = (sequence: string) =>
    captureSnapshot({ cursor: { stream_id: TEST_IDS.stream, sequence } })
  assert.doesNotThrow(() => at('9223372036854775807'))
  assert.throws(
    () => at('9223372036854775808'),
    /CaptureSnapshot refuses the built value: \/cursor\/sequence/,
  )
})

test('Processing and Records builders check the Capture read before projecting it', () => {
  for (const capture of [
    { ...twoLots(), lots: undefined as never },
    { ...twoLots(), title: undefined as never },
  ]) {
    assert.throws(() => processingSnapshot(capture), /CaptureSnapshot refuses the built value/)
    assert.throws(() => batchRecords(capture), /CaptureSnapshot refuses the built value/)
  }
})

test('a builder checks what the caller supplies before deriving from it', () => {
  assert.throws(
    () => captureSnapshot({ actor_id: 'not-a-uuid' }),
    /CaptureSnapshot refuses the built value: \/actor_id/,
  )
  assert.throws(() => captureLot({ id: 7 as never }), /CaptureLot refuses the built value: \/id/)
  const lots = twoLots()
  const read = processingSnapshot(lots)
  assert.throws(
    () => nextProcessing(read, { events: 1, capture: { ...lots, revision: 'x' } }),
    /ProcessingStep refuses the built value: \/capture\/revision/,
  )
  assert.throws(
    () =>
      nextCapture({ ...lots, cursor: { ...lots.cursor, sequence: 'x' } }, { events: 1, batch: 1 }),
    /CaptureSnapshot refuses the built value: \/cursor\/sequence/,
  )
  assert.throws(
    () => nextProcessing({ ...read, cursor: { ...read.cursor, sequence: 'x' } }, { events: 1 }),
    /ProcessingSnapshot refuses the built value: \/cursor\/sequence/,
  )
})

test('a snapshot names a field left undefined before reading it', () => {
  for (const field of ['notes', 'lots', 'parts'] as const) {
    assert.throws(
      () => captureSnapshot({ [field]: undefined }),
      new RegExp(`CaptureSnapshot refuses the built value: /${field}`),
    )
  }
})

test('a time nested anywhere in a snapshot is checked', () => {
  const lots = twoLots()
  assert.throws(
    () =>
      nextCapture(lots, { events: 1, batch: 1 }, (read) => ({
        ...read,
        lots: read.lots.map((lot, index) =>
          index === 0 ? { ...lot, formed_at: '2026-11-02 00:00' } : lot,
        ),
      })),
    /\/lots\/0\/formed_at/,
  )
  assert.throws(
    () =>
      nextCapture(lots, { events: 1, batch: 1 }, (read) => ({
        ...read,
        lots: read.lots.map((lot, index) =>
          index === 0
            ? { ...lot, excluded: { reason: 'Damaged', at: '2026-11-02T00:00:00Z' } }
            : lot,
        ),
      })),
    /\/lots\/0\/excluded\/at 2026-11-02T00:00:00Z is not an ISO time/,
  )
  assert.doesNotThrow(() =>
    nextCapture(lots, { events: 1, batch: 1 }, (read) => ({
      ...read,
      lots: read.lots.map((lot, index) =>
        index === 0 ? { ...lot, formed_at: '2026-11-02T00:00:00.000Z' } : lot,
      ),
    })),
  )
})

test('a part builder counts string length in code points, as the contracts do', () => {
  assert.strictEqual(captureLot({ label: '🧪'.repeat(129) }).label.length, 258)
  assert.throws(() => captureLot({ label: '🧪'.repeat(257) }), /\/label/)
})

test('a note or snapshot built directly refuses a time the repository would not write', () => {
  assert.throws(() => captureNote({ created_at: 'not-a-date' }), /created_at not-a-date/)
  assert.throws(() => captureSnapshot({ updated_at: '2026-11-02' }), /updated_at 2026-11-02/)
  // Notes given as an override never pass through captureNote.
  assert.throws(
    () => captureSnapshot({ notes: [{ ...captureNote(), created_at: '2026-11-02T00:00:00Z' }] }),
    /2026-11-02T00:00:00Z is not an ISO time/,
  )
})

test('a snapshot refuses a note another actor wrote, as the repository writes the batch actor', () => {
  const actor = testId('7', 1)
  assert.strictEqual(captureSnapshot({ actor_id: actor }).notes[0].actor_id, actor)
  assert.throws(
    () => captureSnapshot({ notes: [captureNote({ actor_id: actor })] }),
    /notes .* actor_id/,
  )
})

test('a snapshot refuses lots at the creation revision, as the server never publishes one', () => {
  assert.throws(
    () => captureSnapshot({ lots: [captureLot()] }),
    /revision holds subjects at creation/,
  )
  assert.throws(
    () =>
      nextCapture(captureSnapshot(), { events: 1 }, (read) => ({ ...read, lots: [captureLot()] })),
    /capture_step_edit_unraised/,
  )
})

test('lots get distinct contribution keys, and a snapshot refuses a repeated one', () => {
  const [a, b] = twoLots().lots
  assert.notStrictEqual(a.contribution_key, b.contribution_key)
  assert.strictEqual(captureLot().contribution_key, TEST_IDS.contribution)
  assert.notStrictEqual(
    captureLot({ id: testId('a', 1) }).contribution_key,
    captureLot({ id: testId('b', 1) }).contribution_key,
  )
  const shared = captureLot({ id: lotB, contribution_key: a.contribution_key })
  assert.throws(
    () => captureSnapshot({ revision: '2', lots: [a, shared] }),
    /contribution_key .* repeats/,
  )
  assert.throws(
    () =>
      nextCapture(
        captureSnapshot({ revision: '2', lots: [a] }),
        { events: 1, batch: 1 },
        (read) => ({
          ...read,
          lots: [a, shared],
        }),
      ),
    /contribution_key .* repeats/,
  )
})

test('a changed frame says no status is covered, as the server sends it', () => {
  const capture = captureSnapshot()
  assert.deepEqual(liveChanged(capture, ['capture']), {
    type: 'changed',
    protocol: LIVE_PROTOCOL,
    batch_id: capture.id,
    stream_id: capture.cursor.stream_id,
    sequence: capture.cursor.sequence,
    reset: false,
    topics: ['capture'],
    progress_count: 0,
    status_covered: false,
  })
})

test('an event advances the cursor by one, however many revisions the same step raises', () => {
  const before = twoLots()
  const after = nextCapture(before, { events: 1, batch: 1, lots: { [lotA]: 1, [lotB]: 1 } })

  assert.strictEqual(after.cursor.stream_id, before.cursor.stream_id)
  assert.strictEqual(BigInt(after.cursor.sequence), BigInt(before.cursor.sequence) + 1n)
  assert.strictEqual(BigInt(after.revision), BigInt(before.revision) + 1n)
  assert.deepEqual(
    after.lots.map((lot) => BigInt(lot.revision)),
    before.lots.map((lot) => BigInt(lot.revision) + 1n),
  )
})

test('revisions advance independently of the cursor', () => {
  const before = twoLots()

  const eventsOnly = nextCapture(before, { events: 2 })
  assert.strictEqual(BigInt(eventsOnly.cursor.sequence), BigInt(before.cursor.sequence) + 2n)
  assert.strictEqual(eventsOnly.revision, before.revision)
  assert.deepEqual(eventsOnly.lots, before.lots)

  const oneLot = nextCapture(before, { events: 1, batch: 1, lots: { [lotB]: 1 } })
  assert.strictEqual(oneLot.lots[0].revision, before.lots[0].revision)
  assert.strictEqual(BigInt(oneLot.lots[1].revision), BigInt(before.lots[1].revision) + 1n)

  const job = processingJob()
  const processing = processingSnapshot(before, { jobs: [job] })
  const replaced = nextProcessing(processing, { events: 1, jobs: { [job.id]: 1 } }, (read) => ({
    ...read,
    jobs: read.jobs.map((each) => ({ ...each, attempt_number: '2' })),
  }))
  assert.strictEqual(BigInt(replaced.cursor.sequence), BigInt(processing.cursor.sequence) + 1n)
  assert.strictEqual(BigInt(replaced.jobs[0].revision), BigInt(job.revision) + 1n)
  assert.strictEqual(replaced.jobs[0].attempt_number, '2')
  assert.strictEqual(replaced.capture_revision, processing.capture_revision)
})

test('a Processing read refuses a job on a subject the batch does not hold', () => {
  assert.throws(
    () => processingSnapshot(captureSnapshot(), { jobs: [processingJob()] }),
    /job .* subject/,
  )
})

test('a Processing step that edits Capture takes the Capture read after the same events', () => {
  const lots = twoLots()
  const processing = processingSnapshot(lots, { jobs: [processingJob()] })
  // An answer: its Capture edit and `processing_changed` in one transaction (`processing/questions/answers.service.ts`).
  const capture = nextCapture(lots, { events: 2, batch: 1 }, (read) => ({
    ...read,
    title: 'Answered',
  }))
  const answered = nextProcessing(processing, { events: 2, jobs: { [TEST_IDS.job]: 1 }, capture })
  assert.strictEqual(answered.capture_revision, capture.revision)
  assert.deepEqual(answered.cursor, capture.cursor)
  assert.throws(() => nextProcessing(processing, { events: 1, capture }), /processing_step_capture/)
  assert.throws(
    () =>
      nextProcessing(processing, { events: 2, capture }, (read) => ({
        ...read,
        capture_revision: lots.revision,
      })),
    /processing_step_owns_revisions/,
  )
})

test('a Processing step refuses a queue with no event, a Capture read that rewinds, and cancellation once archived', () => {
  const lots = twoLots()
  const empty = processingSnapshot(lots)
  // An unchanged read with no events is the valid control.
  assert.doesNotThrow(() => nextProcessing(empty, { events: 0 }))
  assert.throws(
    () => nextProcessing(empty, { events: 0 }, (read) => ({ ...read, jobs: [processingJob()] })),
    /processing_step_events: job .* queued without an event/,
  )

  const processing = processingSnapshot(lots, { jobs: [processingJob()] })
  // Right batch and cursor, but a revision older than the read it follows.
  const rewound = {
    ...nextCapture(lots, { events: 1 }),
    revision: String(BigInt(lots.revision) - 1n),
  }
  assert.notStrictEqual(rewound.revision, '1')
  assert.throws(
    () => nextProcessing(processing, { events: 1, capture: rewound }),
    /processing_step_capture/,
  )
  // A revision that rose with no event; the Capture builder refuses to make one, so it is built by hand.
  const risen = { ...lots, revision: String(BigInt(lots.revision) + 1n) }
  assert.throws(
    () => nextProcessing(processing, { events: 0, capture: risen }),
    /processing_step_capture/,
  )
  const archived = nextCapture(lots, { events: 1, batch: 1 }, (read) => ({
    ...read,
    archived: true,
  }))
  assert.throws(
    () => nextProcessing(processing, { events: 1, capture: archived }),
    /can be cancelled on an archived batch/,
  )
  assert.throws(
    () =>
      nextProcessing(processing, { events: 1, capture: archived }, (read) => ({
        ...read,
        jobs: read.jobs.map((job) => ({ ...job, can_cancel: false, chat_eligible: true })),
      })),
    /takes messages on an archived batch/,
  )
  assert.doesNotThrow(() =>
    nextProcessing(processing, { events: 1, capture: archived }, (read) => ({
      ...read,
      jobs: read.jobs.map((job) => ({ ...job, state: 'superseded' as const, can_cancel: false })),
    })),
  )
  assert.strictEqual(
    processingProblem(processingSnapshot(lots), archived),
    "batch, revision, archive and cursor are not the Capture read's",
  )
})

test('a step that edits the batch must raise it; an observation moves only the cursor', () => {
  const lots = twoLots()
  assert.throws(
    () => nextCapture(lots, { events: 0 }, (read) => ({ ...read, title: 'Renamed' })),
    /capture_step_edit_unraised/,
  )
  assert.throws(
    () => nextCapture(lots, { events: 1 }, (read) => ({ ...read, title: 'Renamed' })),
    /capture_step_edit_unraised/,
  )
  assert.doesNotThrow(() =>
    nextCapture(lots, { events: 1, batch: 1 }, (read) => ({ ...read, title: 'Renamed' })),
  )
  assert.doesNotThrow(() =>
    nextCapture(lots, { events: 1 }, (read) => ({ ...read, observations: [...read.observations] })),
  )
})

test('an unclaimed job may keep questions from an earlier attempt', () => {
  // Only the job's own fields are checked here; the question stands in for a retained one.
  const question = {} as ProcessingJobDto['questions'][number]
  const waiting = {
    id: TEST_IDS.job,
    subject_id: TEST_IDS.lot,
    stage: 'research' as const,
    revision: '2',
    state: 'unclaimed' as const,
    can_cancel: true,
    proposals: [],
    questions: [question],
  }
  assert.strictEqual(jobsProblem([waiting]), undefined)
})

test('a Capture step compares content, not key order, and a new observation needs an event', () => {
  const lots = twoLots()
  const reordered = (read: CaptureSnapshotDto) =>
    Object.fromEntries(Object.entries(read).reverse()) as CaptureSnapshotDto
  assert.doesNotThrow(() => nextCapture(lots, { events: 1 }, reordered))
  const observation = {
    id: testId('b', 1),
    model: 'part' as const,
    pk: '7',
    target_context_id: TEST_IDS.targetContext,
    label: 'Resistor',
    observed_at: lots.updated_at,
  }
  const observe = (read: CaptureSnapshotDto): CaptureSnapshotDto => ({
    ...read,
    observations: [...read.observations, observation] as CaptureSnapshotDto['observations'],
  })
  // An observation's time is written as the repository writes it.
  assert.throws(
    () =>
      nextCapture(lots, { events: 1 }, (read) => ({
        ...read,
        observations: [{ ...observation, observed_at: 'not-a-date' }],
      })),
    /observed_at not-a-date is not an ISO time/,
  )
  assert.throws(
    () => nextCapture(lots, { events: 0 }, observe),
    /capture_step_observation_unpublished/,
  )
  assert.doesNotThrow(() => nextCapture(lots, { events: 1 }, observe))
  // Each inventory observation publishes its own event.
  const second = { ...observation, id: testId('b', 2), pk: '8' }
  const observeTwo = (read: CaptureSnapshotDto): CaptureSnapshotDto => ({
    ...read,
    observations: [...read.observations, observation, second] as CaptureSnapshotDto['observations'],
  })
  assert.throws(() => nextCapture(lots, { events: 1 }, observeTwo), /the step needs 2 events/)
  assert.doesNotThrow(() => nextCapture(lots, { events: 2 }, observeTwo))
  // An evidence observation is a revisioned edit, so it needs a batch raise; the rename test is the
  // raised control for the same content rule.
  const evidence = (read: CaptureSnapshotDto): CaptureSnapshotDto => ({
    ...read,
    evidence_observations: [
      {
        id: testId('e', 1),
        evidence_version_id: testId('e', 2),
        page: 1,
        region: { kind: 'lines', from_line: 1, to_line: 1 },
        readings: { markings: ['R1'] },
        visible_count: null,
        status: 'active',
        supersedes_observation_id: null,
        origin: 'operator',
        agent_session_id: null,
        operator_edited: false,
        revision: '1',
        lot_id: null,
        suggested_lot_ids: [],
      },
    ],
  })
  assert.throws(() => nextCapture(lots, { events: 1 }, evidence), /capture_step_edit_unraised/)
  assert.doesNotThrow(() => nextCapture(lots, { events: 1, batch: 1 }, evidence))
  // Raising only an existing evidence observation's revision is an edit too.
  const withEvidence = nextCapture(lots, { events: 1, batch: 1 }, evidence)
  const rerevised = (read: CaptureSnapshotDto): CaptureSnapshotDto => ({
    ...read,
    evidence_observations: read.evidence_observations.map((row) => ({ ...row, revision: '3' })),
  })
  assert.throws(
    () => nextCapture(withEvidence, { events: 1 }, rerevised),
    /capture_step_edit_unraised/,
  )
  assert.doesNotThrow(() => nextCapture(withEvidence, { events: 1, batch: 1 }, rerevised))
  // An edit and an observation in one step publish an event each.
  const both = (read: CaptureSnapshotDto): CaptureSnapshotDto => ({
    ...observe(read),
    title: 'Renamed',
  })
  assert.throws(() => nextCapture(lots, { events: 1, batch: 1 }, both), /the step needs 2 events/)
  assert.doesNotThrow(() => nextCapture(lots, { events: 2, batch: 1 }, both))
  // A batch raise is an edit's event even when the edit leaves the content as it was.
  assert.throws(
    () => nextCapture(lots, { events: 1, batch: 1 }, observe),
    /the step needs 2 events/,
  )
  assert.doesNotThrow(() => nextCapture(lots, { events: 2, batch: 1 }, observe))
})

test('a Processing read refuses an unclaimed job with attempt fields, and a live attempt once archived', () => {
  const lots = twoLots()
  const unclaimed = { ...processingJob(), state: 'unclaimed' as const }
  assert.throws(
    () => processingSnapshot(lots, { jobs: [unclaimed] }),
    /has no attempt but carries attempt_id/,
  )
  const { attempt_id, input_sha256, attempt_number, qualification, ...waiting } = unclaimed
  ;(void attempt_id, void input_sha256, void attempt_number, void qualification)
  assert.doesNotThrow(() => processingSnapshot(lots, { jobs: [waiting] }))
  // Its own inputs can keep it waiting; a claimed row's blockers are others.
  const blocked = { ...waiting, blocked_code: 'unsupported_processing_input' as const }
  const bare = { ...waiting, blocked_code: 'retained_evidence_required' as const }
  // A new-Part decision queues both stages, which the read lists by stage.
  const bothStages = (job: typeof blocked | typeof bare) => [
    { ...job, id: testId('9', 1), stage: 'images' as const },
    job,
  ]
  const partId = testId('3', 1)
  // What queues one lot: its Check again, that search's settlement, then its Match decision.
  const matched = 3
  // `add_part`, one `lot` edit linking each lot, then the attachment's upload, preparation and choice.
  const linked = nextCapture(
    lots,
    { events: 6 + matched, batch: 3, lots: { [lotA]: 1, [lotB]: 1 } },
    (read) => ({
      ...read,
      parts: [{ id: partId, label: 'Shared', revision: '1', choice: { mode: 'unset' as const } }],
      lots: read.lots.map((lot) => ({ ...lot, part_subject_id: partId })),
    }),
  )
  assert.doesNotThrow(() => processingSnapshot(linked, { jobs: bothStages(blocked) }))
  assert.doesNotThrow(() => processingSnapshot(linked, { jobs: bothStages(bare) }))
  assert.throws(
    () => processingSnapshot(lots, { jobs: [{ ...waiting, blocked_code: 'media_not_ready' }] }),
    /is unclaimed but blocked by media_not_ready/,
  )
  assert.throws(
    () => processingJob({ blocked_code: 'retained_evidence_required' }),
    /is queued but blocked by retained_evidence_required/,
  )
  // An unclaimed row says whether it can be cancelled, which is exactly while the batch is live.
  assert.throws(
    () => processingSnapshot(lots, { jobs: [{ ...waiting, can_cancel: false }] }),
    /is unclaimed with can_cancel false/,
  )
  assert.throws(
    () => processingSnapshot(lots, { jobs: [{ ...waiting, session_state: 'running' as const }] }),
    /has no attempt but carries session_state/,
  )
  // A claimed row names its attempt in full.
  const { input_sha256: _input, ...partial } = processingJob()
  void _input
  assert.throws(
    () => processingSnapshot(lots, { jobs: [partial] }),
    /is queued with no input_sha256/,
  )
  // A claimed row says so too, from the builder on.
  assert.throws(() => processingJob({ can_cancel: undefined }), /can_cancel/)
  // A step with no Capture read still checks each job's shape.
  const claimed = processingSnapshot(lots, { jobs: [processingJob()] })
  assert.throws(
    () =>
      nextProcessing(claimed, { events: 1 }, (read) => ({
        ...read,
        jobs: read.jobs.map((job) => ({ ...job, state: 'unclaimed' as const })),
      })),
    /has no attempt but carries attempt_id/,
  )
  const archived = nextCapture(lots, { events: 1, batch: 1 }, (read) => ({
    ...read,
    archived: true,
  }))
  assert.throws(
    () => processingSnapshot(archived, { jobs: [processingJob({ can_cancel: false })] }),
    /is queued on an archived batch, not superseded/,
  )
  assert.doesNotThrow(() =>
    processingSnapshot(archived, { jobs: [{ ...waiting, can_cancel: false }] }),
  )
})

test('a Processing step keeps its batch', () => {
  const read = processingSnapshot(twoLots())
  assert.throws(
    () => nextProcessing(read, { events: 0 }, (each) => ({ ...each, batch_id: testId('1', 9) })),
    /processing_step_owns_revisions/,
  )
})

test('a bootstrap without a database refuses a history from its overrides', () => {
  assert.throws(
    () => bootstrapReply({ history_id: TEST_IDS.history }, { database: false }),
    /history_id with no database/,
  )
  assert.throws(
    () =>
      bootstrapReply({ history_id: TEST_IDS.history, media_enabled: true }, { database: false }),
    /history_id with no database/,
  )
  assert.doesNotThrow(() => bootstrapReply({ media_enabled: true }))
})

test('a new attempt on a job raises the job under an event', () => {
  const lots = twoLots()
  const failed = processingSnapshot(lots, {
    jobs: [processingJob({ state: 'failed', can_cancel: false })],
  })
  const retry = (read: ProcessingSnapshotDto): ProcessingSnapshotDto => ({
    ...read,
    jobs: read.jobs.map((job) => ({
      ...job,
      state: 'queued' as const,
      attempt_id: testId('3', 9),
      attempt_number: '2',
      can_cancel: true,
    })),
  })
  assert.throws(
    () => nextProcessing(failed, { events: 0 }, retry),
    /processing_step_attempt_unraised/,
  )
  assert.throws(
    () => nextProcessing(failed, { events: 1 }, retry),
    /processing_step_attempt_unraised/,
  )
  const replaced = nextProcessing(failed, { events: 1, jobs: { [TEST_IDS.job]: 1 } }, retry)
  assert.strictEqual(replaced.jobs[0].attempt_id, testId('3', 9))
})

test('a step owns revisions and the cursor: a change that sets one, or a step naming an unknown subject, throws', () => {
  const before = twoLots()
  assert.throws(
    () => nextCapture(before, { events: 1 }, (read) => ({ ...read, revision: '99' })),
    /capture_step_owns_revisions/,
  )
  assert.throws(
    () =>
      nextCapture(before, { events: 1 }, (read) => ({
        ...read,
        cursor: { ...read.cursor, sequence: '99' },
      })),
    /capture_step_owns_revisions/,
  )
  assert.throws(
    () => nextCapture(before, { events: 1, lots: { [TEST_IDS.job]: 1 } }),
    /capture_step_unknown_lot/,
  )
  assert.throws(
    () => nextCapture(before, { events: -1 }),
    /CaptureStep refuses the built value: \/events/,
  )
  assert.throws(
    () => nextProcessing(processingSnapshot(before), { events: 1, jobs: { [TEST_IDS.job]: 1 } }),
    /processing_step_unknown_job/,
  )
  // A valid control for the same shapes.
  assert.doesNotThrow(() => nextCapture(before, { events: 0 }))
})

test('Records come from projectRecords, so an empty batch still counts each record type', () => {
  const capture = captureSnapshot()
  const records = batchRecords(capture)
  assert.deepEqual(
    records,
    projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture,
      processing: undefined,
      lotGroups: null,
    }),
  )
  assert.ok(records.counts.length > 0)
})

test('a live frame names the cursor of the read it reports', () => {
  const after = nextCapture(twoLots(), { events: 1, batch: 1 })
  const frame = liveChanged(after, ['capture'])
  assert.strictEqual(frame.type, 'changed')
  assert.ok(frame.type === 'changed')
  assert.strictEqual(frame.batch_id, after.id)
  assert.deepEqual({ stream_id: frame.stream_id, sequence: frame.sequence }, after.cursor)

  const ready = liveReady([after], { truncated: true })
  assert.ok(ready.type === 'ready')
  assert.deepEqual(ready.cursors, [{ ...after.cursor, batch_id: after.id }])
})

test('a continued attempt is checked against the contract', () => {
  assert.throws(
    () => continued({ ...sessionAttempt(), number: 0 }, { current: true }),
    /SessionHistoryAttempt/,
  )
})

test('a session attempt takes its continuation from the shared vectors', () => {
  const attempt = sessionAttempt({ state: 'failed', session_state: 'failed' })
  assert.deepEqual(continued(attempt, { current: true }).continuation, {
    action: 'fresh',
    needs: [],
    stopped: 'failed',
  })
  assert.deepEqual(continued(attempt, { current: false }).continuation, {
    action: 'replaced',
    needs: [],
  })
  assert.deepEqual(
    continuationFor({ session_state: 'failed', attempt_state: 'failed', current: false }),
    { action: 'replaced', needs: [] },
  )
})

test('a view the vectors do not list throws, naming the table to extend', () => {
  assert.throws(
    () => continuationFor({ session_state: 'queued', attempt_state: 'queued', current: false }),
    /no continuation vector for .*"session_state":"queued".*vectors\/continuation\.ts/,
  )
})

test('successStatus gives each client route the success status the OpenAPI document declares', () => {
  const document = JSON.parse(
    readFileSync(new URL('../../generated/openapi.json', import.meta.url), 'utf8'),
  ) as { paths: Record<string, Record<string, { responses?: Record<string, unknown> }>> }
  for (const { method, template } of clientRoutes()) {
    const responses = document.paths[template]?.[method.toLowerCase()]?.responses ?? {}
    const declared = Object.keys(responses).filter((status) => status.startsWith('2'))
    assert.deepEqual(declared, [String(successStatus(method, template))], `${method} ${template}`)
  }
})
