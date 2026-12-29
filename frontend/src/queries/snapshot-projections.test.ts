import { describe, expect, it } from 'vitest'
import { validate, type ProcessingSnapshotDto } from '@invimport/contracts'
import {
  captureLot,
  captureSnapshot,
  nextCapture,
  processingJob,
  processingSnapshot,
  TEST_IDS,
} from '@invimport/contracts/testing'
import { SNAPSHOT_KINDS, WITHHELD_ID } from './snapshot-projections'

const id = (n: number) => `20000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const SESSION = id(0xdead)

const capture = nextCapture(captureSnapshot(), { events: 1, batch: 1 }, (read) => ({
  ...read,
  lots: [captureLot(), captureLot({ id: id(2) }), captureLot({ id: id(3) })],
}))

describe('the processing projection', () => {
  const project = (read: ProcessingSnapshotDto) => {
    const shown = SNAPSHOT_KINDS.processing.project(read)
    validate('ProcessingSnapshot', shown)

    return shown
  }

  const job = (n: number, attempt_id: string, subject_id: string) =>
    processingJob({ id: id(n), subject_id, attempt_id })

  it('stands in for each attempt, the same one for jobs that share a session', () => {
    const jobs = [
      job(11, SESSION, TEST_IDS.lot),
      job(12, SESSION, id(2)),
      job(13, id(0xbeef), id(3)),
    ]
    const shown = project(processingSnapshot(capture, { jobs }))
    const [first, second, third] = shown.jobs.map((each) => each.attempt_id)

    expect(first).toBe(second)
    expect(third).not.toBe(first)
    expect([first, third]).not.toContain(WITHHELD_ID)
    expect(JSON.stringify(shown)).not.toContain(SESSION)
    expect(JSON.stringify(shown)).not.toContain(id(0xbeef))
  })

  it('gives an unclaimed job no attempt, and says a pause only when there is one', () => {
    const jobs = [processingJob({ state: 'unclaimed' })]
    const shown = project(processingSnapshot(capture, { jobs }))

    expect(shown.jobs[0]).not.toHaveProperty('attempt_id')
    expect(shown).not.toHaveProperty('paused')
    expect(project(processingSnapshot(capture, { paused: true })).paused).toBe(true)
  })
})

describe('the batch projection', () => {
  it('keeps the lots without the sessions that made them', () => {
    const made = nextCapture(captureSnapshot(), { events: 1, batch: 1 }, (read) => ({
      ...read,
      lots: [captureLot({ origin: 'agent', agent_session_id: SESSION })],
    }))
    const shown = SNAPSHOT_KINDS.batch.project(made)
    validate('CaptureSnapshot', shown)

    expect(shown.lots).toHaveLength(1)
    expect(shown.lots[0]).toMatchObject({ origin: 'agent', agent_session_id: null })
    expect(shown.title).toBe(made.title)
  })
})
