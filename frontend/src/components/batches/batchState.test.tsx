import { render, screen } from '@testing-library/react'
import type { InboxWorkflowDto, RoundNeedDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import { AddedBar, BatchState, evidenceLine, stageLine } from './batchState'

const approved: InboxWorkflowDto = {
  lots: 2,
  ready: 0,
  needs_review: 0,
  blocked: 0,
  approved: 2,
  open_questions: 0,
  active_jobs: 0,
  latest_round: null,
  thumbnail: null,
  possible_duplicates: 0,
}

/** A batch whose latest round is in `state`, and what its rounds need of the operator. */
function rounds(state: string, need?: RoundNeedDto) {
  const latest_round = {
    run_id: '40000000-0000-4000-8000-000000000004',
    round_number: '2',
    state,
    confirmed_stock: 0,
  }
  return { latest_round, ...(need ? { round_need: need } : {}) }
}

describe('BatchState', () => {
  it('calls a batch complete only once its last round settled complete', () => {
    const { container, rerender } = render(
      <>
        <BatchState workflow={{ ...approved, ...rounds('settled_complete') }} />
        <AddedBar workflow={{ ...approved, ...rounds('settled_complete') }} />
      </>,
    )
    expect(screen.getByText('Complete')).toBeInTheDocument()
    expect(container.querySelector('[data-complete]')).toHaveAttribute('data-complete', 'true')

    rerender(
      <>
        <BatchState workflow={approved} />
        <AddedBar workflow={approved} />
      </>,
    )
    expect(screen.getByText('Approved')).toBeInTheDocument()
    expect(container.querySelector('[data-complete]')).toHaveAttribute('data-complete', 'false')
  })

  it('says when a round needs recovery or is still adding, whatever was approved', () => {
    const { rerender } = render(
      <BatchState workflow={{ ...approved, ...rounds('recovery_required', 'recover') }} />,
    )
    expect(screen.getByText('Needs recovery')).toBeInTheDocument()

    rerender(<BatchState workflow={{ ...approved, ...rounds('running') }} />)
    expect(screen.getByText('Working in InvenTree')).toBeInTheDocument()
  })
})

describe('BatchState of a round', () => {
  const shown = (workflow: Partial<InboxWorkflowDto>) => {
    const { container, unmount } = render(<BatchState workflow={{ ...approved, ...workflow }} />)
    const text = container.textContent
    unmount()
    return text
  }

  it('waits to be queued until somebody queues it, and works only after', () => {
    expect(shown(rounds('queued', 'queue'))).toContain('Waiting to be queued')
    expect(shown(rounds('queued'))).toContain('Working in InvenTree')
  })

  it('fills the bar only while a complete round has nothing found missing', () => {
    const recovering = rounds('settled_complete', 'recover')
    expect(shown(recovering)).toContain('Needs recovery')
    const { container } = render(<AddedBar workflow={{ ...approved, ...recovering }} />)
    expect(container.querySelector('[data-complete]')).toHaveAttribute('data-complete', 'false')
  })

  it('says changes weren’t made only while somebody has something to do about them', () => {
    const left = rounds('settled_incomplete', 'not_made')
    expect(shown(left)).toContain('Some changes weren’t made')
    expect(shown({ ...left, open_questions: 1 })).toContain('Some changes weren’t made')
    // What was left out is settled, which still isn't complete.
    expect(shown(rounds('settled_incomplete'))).toContain('Approved')
    const some = { approved: 1, ready: 1, ...rounds('settled_incomplete') }
    expect(shown(some)).toContain('Partly complete')
  })
})

describe('BatchState of several rounds', () => {
  it('says what an earlier round needs, and isn’t complete, though the latest one is', () => {
    const shown = (need?: RoundNeedDto) => {
      const workflow = { ...approved, ...rounds('settled_complete', need) }
      const { container, unmount } = render(
        <>
          <BatchState workflow={workflow} />
          <AddedBar workflow={workflow} />
        </>,
      )
      const bar = container.querySelector('[data-complete]')!.getAttribute('data-complete')
      const said = [container.textContent, bar]
      unmount()
      return said
    }

    expect(shown('not_made')).toEqual([
      expect.stringContaining('Some changes weren’t made'),
      'false',
    ])
    expect(shown('check')).toEqual([expect.stringContaining('Needs recovery'), 'false'])
    expect(shown()).toEqual([expect.stringContaining('Complete'), 'true'])
  })
})

describe('BatchState of a batch with several things to say', () => {
  const asks = (need: RoundNeedDto) => (workflow: InboxWorkflowDto) => workflow.round_need === need

  /** The order the page promises: the first that holds is said. */
  const ORDER: [string, (workflow: InboxWorkflowDto) => boolean][] = [
    ['Needs recovery', asks('recover')],
    ['Needs recovery', asks('check')],
    ['Some changes weren’t made', asks('not_made')],
    ['Processing', ({ active_jobs: jobs }) => jobs > 0],
    ['1 need you', ({ open_questions: open, approved: added }) => open > 0 && added < 2],
    ['Waiting to be queued', asks('queue')],
  ]
  const NEEDS = ['recover', 'check', 'not_made', 'queue', undefined] as const

  const mixes = NEEDS.flatMap((need) =>
    [0, 1].flatMap((active_jobs) =>
      [0, 1].flatMap((open_questions) =>
        [1, 2].map((added): InboxWorkflowDto => ({
          ...approved,
          ...rounds(need === 'queue' ? 'queued' : 'settled_complete', need),
          ...{ active_jobs, open_questions, approved: added },
        })),
      ),
    ),
  )

  it('says the first of them in one order, whatever else holds', () => {
    for (const workflow of mixes) {
      const { container, unmount } = render(<BatchState workflow={workflow} />)
      const first = ORDER.find(([, holds]) => holds(workflow))?.[0]
      const settled = workflow.approved < workflow.lots ? 'Partly complete' : 'Complete'
      expect(container.textContent, JSON.stringify(workflow)).toContain(first ?? settled)
      unmount()
    }
  })
})

describe('BatchState with a question left open', () => {
  it('says how the round went once every lot is approved, or when it needs recovery', () => {
    const asking = { ...approved, open_questions: 1 }
    const { rerender } = render(<BatchState workflow={asking} />)

    const says = (workflow: InboxWorkflowDto, text: string) => {
      rerender(<BatchState workflow={workflow} />)
      expect(screen.getByText(text)).toBeInTheDocument()
      expect(screen.queryByText('1 need you') !== null).toBe(text === '1 need you')
    }

    says(asking, 'Approved')
    says({ ...asking, ...rounds('settled_complete') }, 'Complete')
    says({ ...asking, ...rounds('running') }, 'Working in InvenTree')
    says({ ...asking, ...rounds('recovery_required', 'recover') }, 'Needs recovery')

    const partly = { ...asking, approved: 1 }
    says({ ...partly, ...rounds('settled_incomplete', 'recover') }, 'Needs recovery')
    says({ ...partly, ...rounds('settled_complete') }, '1 need you')
    says({ ...partly, ...rounds('running') }, '1 need you')
    says({ ...asking, approved: 0, ready: 1 }, '1 need you')
  })
})

describe('BatchThumbnail', () => {
  it('says whether a batch has no photos yet or its preview failed', async () => {
    const { BatchThumbnail } = await import('./BatchThumbnail')
    const { rerender } = render(<BatchThumbnail batchId="b" thumbnail={null} />)
    expect(screen.getByRole('img', { name: 'No photos yet' })).toBeInTheDocument()

    rerender(<BatchThumbnail batchId="b" thumbnail={{ preview_id: 'p', label: 'Packet' }} />)
    const image = screen.getByRole('img', { name: 'Packet' })
    image.dispatchEvent(new Event('error'))
    expect(await screen.findByRole('img', { name: 'Preview unavailable' })).toBeInTheDocument()
  })
})

describe('BatchState before any lot exists', () => {
  it('shows work or questions on a batch with no lots ahead of Draft', () => {
    const empty = { ...approved, lots: 0, approved: 0 }
    const { rerender } = render(<BatchState workflow={{ ...empty, active_jobs: 1 }} />)
    expect(screen.getByText('Processing')).toBeInTheDocument()

    rerender(<BatchState workflow={{ ...empty, open_questions: 2 }} />)
    expect(screen.getByText('2 need you')).toBeInTheDocument()

    rerender(<BatchState workflow={empty} />)
    expect(screen.getByText('Draft')).toBeInTheDocument()
  })
})

describe('stageLine', () => {
  const idle = { jobs: 0, ready: 0, running: 0 }

  const steps = (examine = idle, research = idle) => ({
    examine,
    research,
    images: idle,
  })

  it('says lots are being sorted while Examine runs, with how many it has found', () => {
    expect(
      stageLine({ ...approved, lots: 5, steps: steps({ jobs: 1, ready: 0, running: 1 }) }),
    ).toBe('Sorting into lots · 5 found so far')
    expect(
      stageLine({ ...approved, lots: 0, steps: steps({ jobs: 1, ready: 0, running: 1 }) }),
    ).toBe('Sorting into lots')
  })

  it('names a later running step with how many of its jobs are done', () => {
    expect(
      stageLine({
        ...approved,
        steps: steps({ jobs: 1, ready: 1, running: 0 }, { jobs: 5, ready: 3, running: 2 }),
      }),
    ).toBe('Research · 3 of 5')
  })

  it('says nothing when no step runs or the read has no step counts', () => {
    expect(stageLine({ ...approved, steps: steps({ jobs: 1, ready: 1, running: 0 }) })).toBeNull()
    expect(stageLine(approved)).toBeNull()
  })
})

describe('evidenceLine', () => {
  it('counts photos, documents and other files, leaving out what there is none of', () => {
    expect(evidenceLine({ ...approved, evidence: { photos: 4, documents: 1, other: 0 } })).toBe(
      '4 photos · 1 document',
    )
    expect(evidenceLine({ ...approved, evidence: { photos: 1, documents: 0, other: 2 } })).toBe(
      '1 photo · 2 other files',
    )
    expect(
      evidenceLine({ ...approved, evidence: { photos: 0, documents: 0, other: 0 } }),
    ).toBeNull()
    expect(evidenceLine(approved)).toBeNull()
  })
})
