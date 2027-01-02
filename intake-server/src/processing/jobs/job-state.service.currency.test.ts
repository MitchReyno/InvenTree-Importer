import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { sealed } from '#/processing/model.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { fakeProcessingRead } from '#test/support/fake-processing-read.ts'
import { sessionPrincipal } from '#test/support/session-principals.ts'
import { currentJobState, endedJobs, inputCurrency, type SelectedJob } from './job-state.service.ts'

describe('input currency', () => {
  const available = { available: true as const, batchScoped: true as const }

  function sealedJob(capture: CaptureSnapshotDto, changes: Partial<SelectedJob> = {}) {
    const subjectId = capture.lots[0].id
    const input = sessionPrincipal({ capture })
    const attemptId = randomUUID()
    return {
      id: randomUUID(),
      subjectId,
      state: 'queued',
      attemptState: 'queued',
      attemptId,
      currentAttemptId: attemptId,
      inputBytes: input.inputBytes,
      inputDigest: input.inputDigest,
      ...changes,
    } as SelectedJob
  }

  const config = (profileId: ProcessingConfig['profileId']) => ({ profileId }) as ProcessingConfig

  test('a job on its current attempt is current, and one whose attempt was replaced reads superseded', () => {
    const capture = manualInputFixture()
    const job = sealedJob(capture)

    const currency = inputCurrency(
      config('synthetic-session/1'),
      job,
      capture,
      available,
      new Set(),
    )

    assert.deepEqual(currency, { current: true })
    assert.strictEqual(currentJobState(job, currency), 'queued')
    const replaced = { ...job, currentAttemptId: randomUUID() }
    const stale = inputCurrency(
      config('synthetic-session/1'),
      replaced,
      capture,
      available,
      new Set(),
    )
    assert.deepEqual(stale, { current: false })
    assert.strictEqual(currentJobState(replaced, stale), 'superseded')
  })

  test('an archived batch has no current job', () => {
    const capture = manualInputFixture()
    const job = sealedJob(capture)

    const currency = inputCurrency(
      config('synthetic-session/1'),
      job,
      { ...capture, archived: true },
      available,
      new Set(),
    )

    assert.deepEqual(currency, { current: false })
  })

  test('a queued attempt whose first turn another handler version queued is blocked', () => {
    const capture = manualInputFixture()
    const scripted = config('synthetic-session/1')
    const queued = sealedJob(capture)

    assert.deepEqual(
      inputCurrency(scripted, queued, capture, available, new Set([queued.attemptId])),
      { current: true, blockedCode: 'worker_version_conflict' },
    )
    assert.deepEqual(inputCurrency(scripted, queued, capture, available, new Set()), {
      current: true,
    })
  })

  test('a queued attempt sealed for another profile is blocked, and a running one is not', () => {
    const capture = manualInputFixture()
    const queued = sealedJob(capture)

    assert.deepEqual(
      inputCurrency(config('native-agent/3'), queued, capture, available, new Set()),
      {
        current: true,
        blockedCode: 'worker_version_conflict',
      },
    )
    const running = { ...queued, state: 'running', attemptState: 'running' } as SelectedJob
    assert.deepEqual(
      inputCurrency(config('native-agent/3'), running, capture, available, new Set()),
      {
        current: true,
      },
    )
  })

  test('unavailable media blocks the job with its own code, whatever else holds', () => {
    const capture = manualInputFixture()
    const unavailable = { available: false as const, blockedCode: 'media_not_ready' as const }
    const expected = { current: false, blockedCode: 'media_not_ready' as const }

    // Alone, each of these gives another answer: a current job, and a version conflict.
    const current = sealedJob(capture)
    assert.deepEqual(
      inputCurrency(config('synthetic-session/1'), current, capture, unavailable, new Set()),
      expected,
    )
    assert.deepEqual(
      inputCurrency(config('native-agent/3'), current, capture, unavailable, new Set()),
      expected,
    )
  })

  test('media over a limit blocks the job and leaves its state, unless the batch is archived', () => {
    const capture = manualInputFixture()
    const over = { available: false as const, blockedCode: 'media_input_capacity' as const }
    for (const state of ['ready', 'failed', 'running'] as const) {
      const job = sealedJob(capture, { state, attemptState: state })
      const states = [capture, { ...capture, archived: true }].map((read) => {
        const currency = inputCurrency(config('native-agent/3'), job, read, over, new Set())
        assert.strictEqual(currency.blockedCode, 'media_input_capacity')
        return currentJobState(job, currency)
      })
      assert.deepEqual(states, [state, 'superseded'])
    }
  })

  test('an input that is not a session input is refused', () => {
    const capture = manualInputFixture()
    const other = sealed({ schema_version: 'bench-intake-input/3' })
    const job = sealedJob(capture, { inputBytes: other.bytes, inputDigest: other.digest })

    assert.throws(
      () => inputCurrency(config('synthetic-session/1'), job, capture, available, new Set()),
      /^invalid_contract$/,
    )
  })
})

describe('a wait that ended', () => {
  test('a failed wait reads as superseded in an archived batch', async () => {
    const setup = await fakeProcessingRead()
    const { client, letGo } = setup
    const { job: failed } = LOTS[0]!
    letGo(failed, 'failed')
    const states = async (archived: boolean) =>
      (await endedJobs(client, { id: BATCH, archived })).map(({ state }) => state)

    assert.deepEqual(await states(false), ['failed'])
    assert.deepEqual(await states(true), ['superseded'])

    // The third lot waits for its first session, so the membership the fixture gives it goes.
    // Once archived, its failed wait says nothing.
    const { job: waiting } = LOTS[2]!
    setup.tables.processing_attempt_lot = setup
      .find('processing_attempt_lot', {})
      .filter(({ job_id }) => job_id !== waiting)
    letGo(waiting, 'failed')
    assert.deepEqual(await states(false), ['failed', 'failed'])
    assert.deepEqual(await states(true), ['superseded'])
  })
})
