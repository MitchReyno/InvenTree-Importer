import { describe, expect, it } from 'vitest'
import type { CaptureSnapshotDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { lotStepWord, lotSteps, stepSummary } from './lot-steps'

const digest = 'a'.repeat(64)

const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`

type Job = ProcessingSnapshotDto['jobs'][number]
type Lot = CaptureSnapshotDto['lots'][number]

const diodes = id(90)
const resistors = id(91)
const part = id(80)

function job(n: number, subject: string | null, stage: string, state: string): Job {
  return {
    id: id(n),
    subject_id: subject,
    stage,
    revision: '1',
    state,
    attempt_id: id(n + 40),
    input_sha256: digest,
    attempt_number: '1',
    qualification: 'fixture_only',
    can_cancel: !['ready', 'failed', 'cancelled', 'superseded'].includes(state),
    proposals: [],
    questions: [],
  } as Job
}

function lot(lotId: string, label: string, partId: string | null = null): Lot {
  return { id: lotId, label, part_subject_id: partId } as Lot
}

const lots = [lot(resistors, 'Resistors'), lot(diodes, 'GE S2CN1 diodes', part)]

describe('lotSteps', () => {
  it('gives each lot its Research and Images state, Not started without a job', () => {
    const rows = lotSteps(
      [
        job(1, null, 'examine', 'ready'),
        job(2, resistors, 'research', 'ready'),
        job(3, resistors, 'images', 'running'),
      ],
      lots,
    )

    expect(rows.map((row) => row.label)).toEqual(['GE S2CN1 diodes', 'Resistors'])
    const resistorSteps = rows[1].steps
    expect(resistorSteps.research).toMatchObject({ state: 'done', job: { id: id(2) } })
    expect(resistorSteps.images.state).toBe('working')
    expect(rows[0].steps.images).toEqual({
      state: 'not_started',
      job: null,
      partId: null,
      hasOutput: false,
    })
  })

  it('puts a Part’s job under each of its lots, shared through the Part', () => {
    const rows = lotSteps([job(4, part, 'research', 'waiting_for_user')], lots)
    const diodeRow = rows.find((row) => row.lotId === diodes)!

    expect(diodeRow.steps.research).toMatchObject({
      state: 'waiting_for_you',
      job: { id: id(4) },
      partId: part,
    })
    expect(rows.find((row) => row.lotId === resistors)!.steps.research.state).toBe('not_started')
  })

  it('prefers the lot’s own job to its Part’s, and a current attempt to a replaced one', () => {
    const rows = lotSteps(
      [
        job(5, part, 'images', 'ready'),
        job(6, diodes, 'images', 'superseded'),
        job(7, diodes, 'images', 'failed'),
      ],
      lots,
    )

    expect(rows.find((row) => row.lotId === diodes)!.steps.images).toMatchObject({
      state: 'failed',
      job: { id: id(7) },
      partId: null,
    })
  })

  it('counts a job with candidates as output before it is done', () => {
    const researching = {
      ...job(9, resistors, 'research', 'waiting_for_user'),
      proposals: [{ id: id(70) }],
    } as Job
    const cell = lotSteps([researching], lots).find((row) => row.lotId === resistors)!.steps
      .research

    expect(cell).toMatchObject({ state: 'waiting_for_you', hasOutput: true })
  })

  it('reads queued work in a paused batch as paused', () => {
    const rows = lotSteps([job(8, resistors, 'research', 'queued')], lots, { paused: true })

    expect(rows.find((row) => row.lotId === resistors)!.steps.research.state).toBe('paused')
  })
})

describe('stepSummary', () => {
  it('counts the distinct lots a step covers and their states', () => {
    const rows = lotSteps(
      [
        job(1, null, 'examine', 'ready'),
        job(2, resistors, 'research', 'ready'),
        job(3, resistors, 'images', 'ready'),
      ],
      lots,
    )

    expect(stepSummary('research', rows, [])).toEqual({ text: '1 lot · 1 done', state: 'done' })
  })

  it('counts each lot once, whether its own job or its Part’s covers it', () => {
    const rows = lotSteps(
      [job(2, resistors, 'research', 'running'), job(4, part, 'research', 'failed')],
      lots,
    )

    expect(stepSummary('research', rows, [])).toEqual({
      text: '2 lots · 1 working · 1 failed',
      state: 'failed',
    })
  })

  it('counts lots formed for Examine, which runs once for the batch', () => {
    const rows = lotSteps([], lots)

    expect(stepSummary('examine', rows, [job(1, null, 'examine', 'ready')])).toEqual({
      text: '2 lots formed',
      state: 'done',
    })
  })

  it('gives Examine its lead’s session state, paused with the batch, over another job’s', () => {
    // The lead's job reads ready while its session is still queued: the session's state counts.
    const lead = { ...job(1, null, 'examine', 'ready'), session_state: 'queued' } as Job
    const other = job(2, resistors, 'examine', 'failed')

    expect(stepSummary('examine', lotSteps([], lots), [lead, other], { paused: true })).toEqual({
      text: '2 lots formed',
      state: 'paused',
    })
  })

  it('says when a step has no work yet', () => {
    expect(stepSummary('images', lotSteps([], lots), [])).toEqual({
      text: 'No work yet',
      state: 'not_started',
      absent: true,
    })
  })
})

describe('lotStepWord', () => {
  it('says a lot queued without a session yet waits for one, and paused stays Paused', () => {
    const waiting = { ...job(4, resistors, 'research', 'unclaimed'), attempt_id: undefined }
    const [, resistorRow] = lotSteps([waiting, job(5, resistors, 'images', 'queued')], lots)

    expect(lotStepWord(resistorRow.steps.research)).toBe('Waiting for a session')
    expect(lotStepWord(resistorRow.steps.images)).toBe('Queued')
    const [, pausedRow] = lotSteps([waiting], lots, { paused: true })
    expect(lotStepWord(pausedRow.steps.research)).toBe('Paused')
  })
})
