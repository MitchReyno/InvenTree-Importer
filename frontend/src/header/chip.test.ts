import type { HeaderWorkDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { describe, expect, it } from 'vitest'
import { headerRead, importRun, settledMatchWork } from '#/test/header-work'
import { chipView } from './chip'
import { openBatchView } from './openBatch'

const batch = testId('b', 1)
const other = testId('b', 2)
const none = {
  jobs: 0,
  ready: 0,
  running: 0,
  waiting: 0,
  queued: 0,
  questions: 0,
  failed: 0,
  ready_lots: 0,
}

/** A counted batch of one lot whose Research has these jobs. */
function counted(id: string, research: Partial<typeof none> = {}) {
  return {
    batch_id: id,
    paused: false,
    lots: 1,
    steps: { examine: none, research: { ...none, ...research }, images: none },
    match_work: settledMatchWork,
  }
}

type ProcessingWork = Extract<HeaderWorkDto['work'][number], { kind: 'processing' }>

/** One of the other batch's listed Research jobs. */
function job(n: number, state: 'queued' | 'waiting_for_user' | 'running' | 'interrupted') {
  return {
    kind: 'processing',
    id: testId('f', n),
    batch_id: other,
    attempt_id: testId('9', n),
    stage: 'research',
    state,
    input_current: true,
    blocked_code: null,
    steps: [{ stage: 'research', state }],
    steps_complete: true,
  } as ProcessingWork
}

/** The chip for a read, inside `batchId` or outside any batch. */
function chip(read: Partial<HeaderWorkDto>, batchId?: string, fresh = true) {
  const { data, view } = opened(read, batchId, fresh)
  return chipView({ data, batchId, view, fresh })
}

function headline(read: Partial<HeaderWorkDto>) {
  return opened(read).view.summary.headline
}

function opened(read: Partial<HeaderWorkDto>, batchId?: string, fresh = true) {
  const data = headerRead({
    actor_id: testId('e', 1),
    target_id: testId('e', 2),
    target_context_id: testId('e', 3),
    observed_at: '2026-12-11T10:00:00Z',
    work: [],
    active_sessions: [],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
    batch_steps: [],
    ...read,
  })
  const view = openBatchView({
    data,
    batchId,
    countsFromAttention: false,
    unavailable: false,
    fresh,
  })
  return { data, view }
}

describe('chipView', () => {
  it('draws the import run its headline names and counts the batch’s Processing beside it', () => {
    const run = importRun({ id: testId('d', 1), batch_id: batch, state: 'running' })
    const shown = chip(
      { work: [run], batch_steps: [counted(batch, { jobs: 1, queued: 1 })] },
      batch,
    )

    expect(shown.subject).toEqual({ batchId: batch, run })
    expect(shown.segments.map((step) => step.label)).toEqual(['Approval', 'Dispatch', 'Inventory'])
    expect([shown.running, shown.progress, shown.more]).toEqual([true, '', 1])
  })

  it('draws a counted batch with no job listed, with its progress', () => {
    const shown = chip({ batch_steps: [counted(other, { jobs: 1, running: 1 })] })

    expect(shown.subject).toEqual({ batchId: other })
    expect(shown.segments.map((step) => step.state)).toContain('working')
    expect([shown.running, shown.agents, shown.more]).toEqual([true, false, 0])
    expect(shown.progress).toBe('Research: 0 of 1')
  })

  it.each([
    ['a question', { waiting: 1 }, 'waiting_for_you', 'Research waiting for you · 1'],
    ['a running agent', { running: 1 }, 'working', 'Research working'],
    ['a queued job', { queued: 1 }, 'queued', 'Research queued'],
  ])('outside a batch, shows %s beside a failed job of the same stage', (_, own, state, words) => {
    const read = { batch_steps: [counted(other, { jobs: 2, failed: 1, ...own })] }
    const shown = chip(read)

    expect(shown.segments[1].state).toBe(state)
    expect(headline(read)).toBe(words)
  })

  it.each([
    ['queued', 'queued'],
    ['a question', 'waiting_for_user'],
  ] as const)('says a paused batch the read left uncounted is paused, with %s', (_, state) => {
    const read = {
      work: [job(1, state)],
      paused_batches: [{ batch_id: other, title: 'Heyyy' }],
    }
    const shown = chip(read)

    expect(headline(read)).toBe('Research paused')
    expect(shown.subject).toEqual({ batchId: other })
    expect(shown.segments[1].state).toBe('paused')
  })

  it('leaves an uncounted batch’s failed job out of the bars outside a batch', () => {
    const lost = { ...job(2, 'interrupted'), resume_unavailable: true as const }
    const read = { work: [lost, job(1, 'running')] }
    const shown = chip(read)

    expect(headline(read)).toBe('Research working')
    expect([shown.segments[1].state, shown.running]).toEqual(['working', true])
  })

  it('draws nothing for an idle open batch, and counts the batch at work elsewhere', () => {
    const shown = chip(
      { batch_steps: [counted(batch), counted(other, { jobs: 1, queued: 1 })] },
      batch,
    )

    expect([shown.subject, shown.segments, shown.more]).toEqual([undefined, [], 1])
  })

  it('shows and counts nothing from a read that isn’t current', () => {
    const shown = chip({ batch_steps: [counted(batch, { jobs: 1, running: 1 })] }, batch, false)

    expect([shown.subject, shown.segments, shown.more]).toEqual([undefined, [], 0])
  })
})
