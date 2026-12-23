import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { canonicalMedia } from '#/media/encoding.service.ts'
import { sha256 } from '#/db/authority.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { processingSubjectScope, sealed } from '#/processing/model.ts'
import { sessionLotInputManifest } from '#/processing/session-input.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'
import { currentJobState, inputCurrency, type SelectedJob } from './job-state.service.ts'

describe('input currency', () => {
  const available = { available: true as const, batchScoped: true as const }

  function sealedJob(capture: CaptureSnapshotDto, changes: Partial<SelectedJob> = {}) {
    const subjectId = capture.lots[0].id
    const manifest = canonicalMedia({
      version: 'media-inputs/3',
      context: { groups: [], evidenceNotes: [] },
      batchId: capture.id,
      subjectIds: processingSubjectScope(capture, subjectId),
      evidence: [],
      attachments: [],
      versions: [],
    })
    const media = { manifest, sha256: sha256(Buffer.from(manifest)).toString('hex') }
    const input = sealed(
      sessionLotInputManifest(capture, subjectId, 'research', media, {
        id: 'synthetic-session/1',
        web: { public_pages: false, prefer_datasheets: false },
      }),
    )
    const attemptId = randomUUID()
    return {
      id: randomUUID(),
      subjectId,
      state: 'queued',
      attemptState: 'queued',
      attemptId,
      currentAttemptId: attemptId,
      inputBytes: input.bytes,
      inputDigest: input.digest,
      ...changes,
    } as SelectedJob
  }

  const config = (profileId: ProcessingConfig['profileId']) => ({ profileId }) as ProcessingConfig

  test('a job on its current attempt is current, and one whose attempt was replaced reads superseded', () => {
    const capture = manualInputFixture()
    const job = sealedJob(capture)

    const currency = inputCurrency(config('synthetic-session/1'), job, capture, available)

    assert.deepEqual(currency, { current: true })
    assert.strictEqual(currentJobState(job, currency), 'queued')
    const replaced = { ...job, currentAttemptId: randomUUID() }
    const stale = inputCurrency(config('synthetic-session/1'), replaced, capture, available)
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
    )

    assert.deepEqual(currency, { current: false })
  })

  test('a queued attempt sealed for another profile is blocked, and a running one is not', () => {
    const capture = manualInputFixture()
    const queued = sealedJob(capture)

    assert.deepEqual(inputCurrency(config('native-agent/2'), queued, capture, available), {
      current: true,
      blockedCode: 'worker_version_conflict',
    })
    const running = { ...queued, state: 'running', attemptState: 'running' } as SelectedJob
    assert.deepEqual(inputCurrency(config('native-agent/2'), running, capture, available), {
      current: true,
    })
  })

  test('unavailable media blocks the job with its own code, whatever else holds', () => {
    const capture = manualInputFixture()
    const unavailable = { available: false as const, blockedCode: 'media_not_ready' as const }
    const expected = { current: false, blockedCode: 'media_not_ready' as const }

    // Alone, each of these gives another answer: a current job, and a version conflict.
    const current = sealedJob(capture)
    assert.deepEqual(
      inputCurrency(config('synthetic-session/1'), current, capture, unavailable),
      expected,
    )
    assert.deepEqual(
      inputCurrency(config('native-agent/2'), current, capture, unavailable),
      expected,
    )
  })

  test('an input that is not a session input is refused', () => {
    const capture = manualInputFixture()
    const other = sealed({ schema_version: 'bench-intake-input/3' })
    const job = sealedJob(capture, { inputBytes: other.bytes, inputDigest: other.digest })

    assert.throws(
      () => inputCurrency(config('synthetic-session/1'), job, capture, available),
      /^invalid_contract$/,
    )
  })
})
