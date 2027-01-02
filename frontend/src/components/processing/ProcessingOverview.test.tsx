import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { BatchAttentionDto } from '@invimport/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { ProcessingSource } from '#/processing/source'
import type { LotSteps } from '#/processing/lot-steps'
import { InstructionField } from './InstructionField'
import { ProcessingOverview } from './ProcessingOverview'

const b = 'b0000000-0000-4000-8000-000000000001'

const step = (name: 'examine' | 'research' | 'images', label: string, jobs = 0) => ({
  step: name,
  label,
  jobs,
  queued: 0,
  running: 0,
  waiting: 0,
  ready: 0,
  failed: 0,
  questions: 0,
  readyLots: 0,
  lots: 0,
})

const source: ProcessingSource = {
  steps: [
    { ...step('examine', 'Examine', 3), ready: 2, running: 1, questions: 1 },
    { ...step('research', 'Research', 1), failed: 1 },
    step('images', 'Images'),
  ],
  questions: [
    {
      id: 'q1',
      jobId: 'j1',
      step: 'examine',
      subject: 'Packet A',
      title: 'Is the last letter a P?',
      kind: 'in words',
      assumption: 'Assuming ATmega328P',
      lotId: 'l1',
    },
  ],
  sessions: [],
  lead: null,
  jobsOn: () => [],
}

const noSteps = {
  examine: {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  },
  research: {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  },
  images: {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  },
}

/** The batch attention read: no agent questions, two Review decisions, so the header says 2. */
const attention: BatchAttentionDto = {
  batch_id: b,
  revision: '3',
  processing: { questions: 0, failed: 0, running: 0, lots: 0, paused: false, steps: noSteps },
  review: { to_check: 0, changed_after_review: 0, needs_answer: 0, to_decide: 2, records: 2 },
  changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
  items: [
    {
      key: 'decision:r1',
      group: 'decision',
      tab: 'review',
      title: 'Choose the 1N4148 part',
      detail: 'Two records match',
      route: `${b}/review/records/part/r1`,
    },
    {
      key: 'decision:r2',
      group: 'decision',
      tab: 'review',
      title: 'Choose the BC547 part',
      detail: null,
      route: `${b}/review/records/part/r2`,
    },
  ],
  items_truncated: false,
}

const diodes = 'a0000000-0000-4000-8000-00000000000a'

const lots: LotSteps[] = [
  {
    lotId: diodes,
    label: 'GE S2CN1 diodes',
    steps: {
      research: { state: 'done', job: { id: 'j2' } as never, partId: null, hasOutput: true },
      images: { state: 'working', job: { id: 'j3' } as never, partId: 'p1', hasOutput: false },
    },
  },
]

/** The same batch once its question is answered, so both reads hold none. */
const noQuestions = { ...source, questions: [] }

function overview(overrides: Partial<Parameters<typeof ProcessingOverview>[0]> = {}) {
  return render(
    <ProcessingOverview
      batchId={b}
      source={source}
      instructions={<p>Instructions slot</p>}
      onOpenSession={vi.fn()}
      activity={[]}
      attention={attention}
      attentionStanding="current"
      lots={lots}
      standing="current"
      {...overrides}
    />,
  )
}

describe('ProcessingOverview', () => {
  it('labels each step of the bar with its count, linking to its step page', () => {
    overview()
    const steps = screen.getByRole('list', { name: 'Steps' })

    expect(within(steps).getByRole('link', { name: 'Examine 2 of 3' })).toHaveAttribute(
      'href',
      `#${b}/processing/examine`,
    )
    expect(within(steps).getByRole('link', { name: 'Research 0 of 1' })).toHaveAttribute(
      'href',
      `#${b}/processing/research`,
    )
    expect(within(steps).getByRole('link', { name: 'Images' })).toBeInTheDocument()
    // Each step's state shows once: the bar and its links, with no line repeating it.
    expect(within(steps).queryByText(/ready|running|failed|No work yet/)).toBeNull()
    expect(screen.queryByText(/%/)).not.toBeInTheDocument()
  })

  it('lists Processing’s own items and counts the rest by tab, so together they match the header', () => {
    overview({
      source: noQuestions,
      attention: {
        ...attention,
        items: [
          ...attention.items,
          {
            key: 'failed:j3',
            group: 'failed_job',
            tab: 'processing',
            title: 'Images failed for Packet C',
            detail: null,
            route: `${b}/processing/images`,
          },
        ],
      },
    })
    const needs = screen.getByRole('region', { name: 'Needs you' })

    expect(within(needs).getAllByRole('listitem')).toHaveLength(1)
    expect(within(needs).getByText('Failed')).toBeVisible()
    expect(within(needs).getByText('1')).toBeVisible()
    // The rest opens at its first item.
    expect(within(needs).getByRole('link', { name: '2 more in Review' })).toHaveAttribute(
      'href',
      `#${b}/review/records/part/r1`,
    )
  })

  it('never says nothing needs the operator while another tab has items', () => {
    overview({ source: noQuestions })
    const needs = screen.getByRole('region', { name: 'Needs you' })

    expect(needs).toHaveTextContent('Nothing here needs you.')
    expect(within(needs).getByRole('link', { name: '2 in Review' })).toBeVisible()
  })

  it('puts agent questions first, with their step and the assumption in use', () => {
    overview({
      attention: {
        ...attention,
        items: [
          {
            key: 'failed:j3',
            group: 'failed_job',
            tab: 'processing',
            title: 'Images failed for Packet C',
            detail: null,
            route: `${b}/processing/images`,
          },
          {
            key: 'question:q1',
            group: 'question',
            tab: 'processing',
            title: 'Is the last letter a P?',
            detail: null,
            question: { steps: [{ kind: 'text', assumption: 'Assuming ATmega328P' }] },
            route: `${b}/processing/examine/q1`,
          },
        ],
      },
    })
    const needs = screen.getByRole('region', { name: 'Needs you' })
    const [first] = within(needs).getAllByRole('listitem')

    expect(
      within(first).getByRole('link', { name: 'Answer: Is the last letter a P?' }),
    ).toHaveAttribute('href', `#${b}/processing/examine/q1`)
    expect(within(first).getByText('Examine')).toBeInTheDocument()
    expect(within(first).getByText('Assuming ATmega328P')).toBeInTheDocument()
  })

  it('says when Needs you can’t list everything, without a number it doesn’t show', () => {
    overview({ attention: { ...attention, items_truncated: true } })

    expect(screen.getByRole('region', { name: 'Needs you' })).toHaveTextContent(
      'Not everything is listed here. Each tab shows its own.',
    )
  })

  it('says nothing needs the operator only from the attention read', () => {
    const { unmount } = overview({
      source: noQuestions,
      attention: { ...attention, items: [] },
    })
    expect(screen.getByRole('region', { name: 'Needs you' })).toHaveTextContent(
      'Nothing needs you.',
    )
    unmount()

    overview({ attention: undefined, source: noQuestions })
    const needs = screen.getByRole('region', { name: 'Needs you' })
    expect(needs).toHaveTextContent('Updating…')
    expect(needs).not.toHaveTextContent(/Nothing needs you|No open questions/)
  })

  it('says Needs you is partial when the attention read failed, keeping the agent questions', () => {
    const { unmount } = overview({ attention: undefined, attentionStanding: 'unavailable' })
    const needs = screen.getByRole('region', { name: 'Needs you' })
    expect(needs).toHaveTextContent('Review and Changes items are not listed')
    expect(
      within(needs).getByRole('link', { name: 'Answer: Is the last letter a P?' }),
    ).toBeVisible()
    expect(needs).not.toHaveTextContent('Updating…')
    unmount()

    overview({
      attention: undefined,
      attentionStanding: 'unavailable',
      source: { ...source, questions: [] },
    })
    const empty = screen.getByRole('region', { name: 'Needs you' })
    expect(empty).toHaveTextContent('Needs you is unavailable')
    expect(empty).not.toHaveTextContent(/Updating…|Nothing needs you/)
  })

  it('shows each lot’s Research and Images as state pills linking to that lot’s step', () => {
    overview()
    const table = screen.getByRole('table', { name: 'Lots' })
    const row = within(table).getByRole('row', { name: /GE S2CN1 diodes/ })

    expect(within(row).getByRole('link', { name: 'Research: Done' })).toHaveAttribute(
      'href',
      `#${b}/processing/research?lot=${diodes}`,
    )
    expect(within(row).getByRole('link', { name: 'Images: Working' })).toHaveAttribute(
      'href',
      `#${b}/processing/images?lot=${diodes}`,
    )
    expect(within(row).getAllByRole('link')).toHaveLength(2)
    expect(screen.queryByRole('region', { name: 'Pipeline' })).toBeNull()
  })

  it('claims no agent sessions when the source has none', () => {
    overview()

    expect(screen.queryByRole('region', { name: 'Agent sessions' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Open session/ })).not.toBeInTheDocument()
  })

  it('lists sessions with their step, subject and state, each opening its drawer', async () => {
    const onOpenSession = vi.fn()
    overview({
      source: {
        ...source,
        sessions: [
          {
            jobId: 'j2',
            step: 'research',
            subject: 'Packet B',
            lotId: null,
            state: 'waiting_input',
            status: 'Checking the datasheet',
          },
          {
            jobId: 'j3',
            step: 'images',
            subject: 'Packet C',
            lotId: null,
            state: 'running',
            status: null,
          },
        ],
      },
      onOpenSession,
    })
    const sessions = screen.getByRole('region', { name: 'Agent sessions' })
    // The heading is the touchpoint; the session rows are not marked.
    expect(
      within(sessions)
        .getByRole('heading', { name: 'Agent sessions' })
        .querySelector('[data-ai-mark]'),
    ).not.toBeNull()
    expect(within(sessions).getAllByRole('button')[0].querySelector('[data-ai-mark]')).toBeNull()

    const research = within(sessions).getByRole('button', {
      name: 'Open session: Research · Packet B',
    })
    // A neutral step chip, then the lot in bold, as on the canvas; the row is one target.
    expect(within(research).getByText('Research').closest('[data-tone]')).toHaveAttribute(
      'data-tone',
      'neutral',
    )
    expect(within(research).getByText('Packet B').tagName).toBe('B')
    expect(within(sessions).getByText('Checking the datasheet')).toBeInTheDocument()
    expect(within(sessions).getAllByRole('listitem')[1]).not.toHaveTextContent('Checking')
    expect(within(sessions).getByText('Waiting for you')).toBeInTheDocument()
    // Working takes the accent colour, as everywhere else.
    expect(within(sessions).getByText('Working').closest('[data-tone]')).toHaveAttribute(
      'data-tone',
      'acc',
    )
    await userEvent.click(
      within(sessions).getByRole('button', { name: 'Open session: Research · Packet B' }),
    )
    expect(onOpenSession).toHaveBeenCalledWith(
      'j2',
      expect.objectContaining({ href: expect.stringContaining('/sessions/j2') }),
    )
  })

  it('leaves the Review and Changes counts to the tabs, and offers no lot editing', () => {
    overview()

    expect(screen.queryByRole('navigation', { name: 'Elsewhere in this batch' })).toBeNull()
    expect(screen.queryByRole('link', { name: /to check|ready to add|not used/ })).toBeNull()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('leaves the count out when the list is only the first items', () => {
    overview({ attention: { ...attention, items_truncated: true } })
    const needs = screen.getByRole('region', { name: 'Needs you' })

    expect(within(needs).getByRole('heading', { name: 'Needs you' })).toBeVisible()
    expect(within(needs).queryByText(/^\d+$/)).toBeNull()
    // Two Review items came back, but more may have been left out, here or there.
    expect(within(needs).getByRole('link', { name: 'Open Review' })).toBeVisible()
    expect(needs).not.toHaveTextContent(/Nothing here needs you|2 in Review/)
  })

  it('says behind its help that closing the browser does not cancel saved work', async () => {
    const user = userEvent.setup()
    overview()
    const progress = screen.getByRole('region', { name: 'Progress' })

    expect(progress).not.toHaveTextContent('Closing this browser')
    await user.click(within(progress).getByRole('button', { name: 'About Processing' }))
    expect(screen.getByText(/Closing this browser does not cancel saved work/)).toBeVisible()
  })
})

describe('InstructionField', () => {
  it('saves the batch instructions explicitly against the batch revision', async () => {
    const instruct = vi.fn(async () => undefined)
    const onDirtyChange = vi.fn()
    render(
      <InstructionField
        text="Keep packets apart."
        revision="4"
        instruct={instruct}
        onDirtyChange={onDirtyChange}
      />,
    )
    const field = screen.getByLabelText('Instructions for the whole batch')
    await userEvent.type(field, ' Check date codes.')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    await userEvent.click(screen.getByRole('button', { name: 'Save instructions' }))
    expect(instruct).toHaveBeenCalledWith(
      { base: 'Keep packets apart.', text: 'Keep packets apart. Check date codes.' },
      '4',
      expect.any(String),
    )
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('keeps the draft and says so when the batch changed meanwhile', async () => {
    const instruct = vi.fn(async () => {
      throw new IntakeRequestError(412, 'revision_conflict')
    })
    render(<InstructionField text="" revision="4" instruct={instruct} onDirtyChange={vi.fn()} />)
    await userEvent.type(screen.getByLabelText('Instructions for the whole batch'), 'Keep apart')
    await userEvent.click(screen.getByRole('button', { name: 'Save instructions' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/changed since/)
    expect(screen.getByLabelText('Instructions for the whole batch')).toHaveValue('Keep apart')
  })

  it('waits for the saved instructions, then shows them without offering an empty save', async () => {
    const instruct = vi.fn(async () => undefined)
    const { rerender } = render(
      <InstructionField
        text={undefined}
        revision="4"
        instruct={instruct}
        onDirtyChange={vi.fn()}
      />,
    )
    expect(screen.getByLabelText('Instructions for the whole batch')).toBeDisabled()
    expect(screen.queryByText(/Reading the saved instructions/)).not.toBeInTheDocument()
    expect(screen.getByText('Loading')).toHaveAttribute('role', 'status')

    rerender(
      <InstructionField
        text="Keep packets apart."
        revision="5"
        instruct={instruct}
        onDirtyChange={vi.fn()}
      />,
    )
    expect(screen.getByLabelText('Instructions for the whole batch')).toHaveValue(
      'Keep packets apart.',
    )
    expect(screen.queryByRole('button', { name: 'Save instructions' })).toBeNull()
  })

  it('discards a draft back to the saved instructions and releases the guard', async () => {
    const onDirtyChange = vi.fn()
    render(
      <InstructionField
        text="Saved."
        revision="4"
        instruct={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    )
    await userEvent.type(screen.getByLabelText('Instructions for the whole batch'), ' Draft')
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }))

    expect(screen.getByLabelText('Instructions for the whole batch')).toHaveValue('Saved.')
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('says the saved instructions are unavailable instead of reading forever', () => {
    render(
      <InstructionField
        text={undefined}
        unavailable
        revision="4"
        instruct={vi.fn()}
        onDirtyChange={vi.fn()}
      />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('The saved instructions are unavailable')
    expect(screen.queryByText(/Reading the saved instructions/)).not.toBeInTheDocument()
  })

  it('gives the archive as the reason instructions cannot change', () => {
    render(
      <InstructionField
        text="Saved."
        revision="4"
        instruct={undefined}
        readOnlyReason="Resume the batch to change its instructions."
        onDirtyChange={vi.fn()}
      />,
    )

    expect(screen.getByText('Resume the batch to change its instructions.')).toBeInTheDocument()
    expect(screen.queryByText(/not available in this setup/)).not.toBeInTheDocument()
  })

  it('says where to set instructions when this setup cannot save them', () => {
    render(<InstructionField text="" revision="4" instruct={undefined} onDirtyChange={vi.fn()} />)

    expect(screen.getByLabelText('Instructions for the whole batch')).toBeDisabled()
    expect(screen.getByText(/not available in this setup/)).toBeInTheDocument()
  })

  it('says beside Save that saving reaches running agents and wakes finished ones', async () => {
    const user = userEvent.setup()
    render(<InstructionField text="" revision="4" instruct={vi.fn()} onDirtyChange={vi.fn()} />)

    // Until something is typed there is nothing to save, so the field stands alone.
    expect(screen.queryByText(/^Saving sends them/)).toBeNull()
    await user.type(screen.getByLabelText('Instructions for the whole batch'), 'Keep apart')

    expect(
      screen.getByText(
        "Saving sends them to the batch's agents: running ones pick them up as they work, and finished ones start again to apply them.",
      ),
    ).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'About batch instructions' }))
    expect(
      await screen.findByRole('dialog', { name: 'About batch instructions' }),
    ).toHaveTextContent('They do not approve inventory values.')
  })

  it('says when saved instructions could not reach the agents, and offers to send them again', async () => {
    const user = userEvent.setup()
    const deliver = vi.fn()
    const view = render(
      <InstructionField
        text="Keep packets apart."
        revision="5"
        instruct={vi.fn()}
        delivery={{ status: 'failed' }}
        deliver={deliver}
        onDirtyChange={vi.fn()}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Saved, but the agents could not be told yet.',
    )
    await user.click(screen.getByRole('button', { name: 'Send to the agents again' }))
    expect(deliver).toHaveBeenCalledOnce()
    view.rerender(
      <InstructionField
        text="Keep packets apart."
        revision="5"
        instruct={vi.fn()}
        delivery={{ status: 'sent', sessions: 2, woken: 1 }}
        deliver={deliver}
        onDirtyChange={vi.fn()}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent(
      'Sent to 2 sessions; 1 finished one is woken to apply it.',
    )
  })

  it('heads the progress card with who is working and draws the steps as one bar', () => {
    overview()
    const progress = screen.getByRole('region', { name: 'Progress' })
    expect(within(progress).getByRole('heading', { name: '1 agent working' })).toBeVisible()
    expect(within(progress).getByRole('list', { name: 'Steps' })).toBeVisible()
    expect(within(progress).getByText('Examine: working')).toBeInTheDocument()
    expect(within(progress).getByText('Research: failed')).toBeInTheDocument()
  })

  it('puts the batch sessions in an aside', () => {
    overview({
      source: {
        ...source,
        sessions: [
          {
            jobId: 'j3',
            step: 'images',
            subject: 'Packet C',
            lotId: null,
            state: 'running',
            status: null,
          },
        ],
      },
    })
    const aside = screen.getByRole('complementary')
    expect(within(aside).getByRole('region', { name: 'Agent sessions' })).toBeVisible()
    expect(within(aside).getByRole('region', { name: 'Instructions' })).toHaveTextContent(
      'Instructions slot',
    )
    expect(within(aside).getByRole('link', { name: 'All sessions, every batch' })).toHaveAttribute(
      'href',
      '#agents',
    )
  })

  it('shows the recent activity it is given in its own card', () => {
    overview({ activity: <p>Research proposed an identity</p> })
    expect(screen.getByRole('region', { name: 'Recent activity' })).toHaveTextContent(
      'Research proposed an identity',
    )
  })

  it('says how many agents work, and how many may', () => {
    overview({
      sessionLimit: 3,
      source: {
        ...source,
        sessions: [
          {
            jobId: 'j3',
            step: 'images',
            subject: 'C',
            lotId: null,
            state: 'running',
            status: null,
          },
        ],
      },
    })
    expect(screen.getByRole('region', { name: 'Progress' })).toHaveTextContent('1 agent working')
    expect(screen.getByRole('region', { name: 'Agent sessions' })).toHaveTextContent('limit 3')
  })

  it('pauses the batch sessions from the progress card, and says while they are paused', async () => {
    const pause = vi.fn(async () => undefined)
    const withSession = {
      ...source,
      sessions: [
        { jobId: 'j3', step: 'images', subject: 'C', lotId: null, state: 'running', status: null },
      ],
    } as typeof source
    const { unmount } = overview({ source: withSession, pause: { paused: false, change: pause } })
    const card = screen.getByRole('region', { name: 'Progress' })
    within(card).getByRole('button', { name: 'Pause all' }).click()
    await waitFor(() => expect(pause).toHaveBeenCalledWith(true))
    unmount()

    const held = overview({ source: withSession, pause: { paused: true, change: pause } })
    const paused = screen.getByRole('region', { name: 'Progress' })
    expect(paused).toHaveTextContent('Paused: no session starts new work until you resume.')
    expect(within(paused).getByRole('button', { name: 'Resume' })).toBeVisible()
    held.unmount()

    // Another tab may have resumed it since a read that can't be made again.
    overview({
      source: withSession,
      pause: { paused: true, change: pause },
      standing: 'unavailable',
    })
    expect(screen.getByRole('region', { name: 'Progress' })).not.toHaveTextContent(
      'no session starts new work',
    )
  })

  it('shows the sessions card with no rows only to say that they can’t be read', () => {
    const none = { ...source, sessions: [] }
    const { unmount } = overview({ source: none })
    expect(screen.queryByRole('region', { name: 'Agent sessions' })).toBeNull()
    unmount()

    overview({ source: none, sessionsStanding: 'unavailable' })
    expect(screen.getByRole('region', { name: 'Agent sessions' })).toHaveTextContent(
      'Status unavailable',
    )
  })

  it('calls only running work running', () => {
    overview({
      source: {
        ...source,
        steps: [
          { ...source.steps[0], jobs: 1, ready: 0, running: 0, queued: 1, questions: 0 },
          ...source.steps.slice(1),
        ],
      },
    })
    expect(screen.getByText('Examine: queued')).toBeInTheDocument()
  })

  it('describes each session row by its state and latest line', () => {
    overview({
      source: {
        ...source,
        sessions: [
          {
            jobId: 'j2',
            step: 'research',
            subject: 'Packet B',
            lotId: null,
            state: 'waiting_input',
            status: 'Checking the datasheet',
          },
        ],
      },
    })
    expect(
      screen.getByRole('button', { name: 'Open session: Research · Packet B' }),
    ).toHaveAccessibleDescription('Waiting for you Checking the datasheet')
  })

  it('draws the shared stage bar: paused stages hatched to their share, a running turn still working', () => {
    const { container } = overview({
      paused: true,
      source: {
        ...source,
        steps: [
          { ...source.steps[0], jobs: 1, ready: 1, running: 0, questions: 0 },
          { ...source.steps[1], jobs: 4, running: 1, failed: 0, readyLots: 1, lots: 4 },
          { ...source.steps[2], jobs: 4, ready: 3, readyLots: 3, lots: 4 },
        ],
      },
    })

    const bars = [...container.querySelectorAll<HTMLElement>('[data-animated]')]
    expect(bars.map((bar) => bar.dataset.state)).toEqual(['done', 'working', 'paused'])
    expect(bars[2].querySelector('i')).toHaveStyle({ width: '75%' })
    expect(bars.filter((bar) => bar.dataset.animated === 'true')).toHaveLength(1)
  })

  it('keeps every bar still while its read is not current', () => {
    const { container } = overview({ still: true })

    expect(container.querySelector('[data-state="working"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-animated="true"]')).toHaveLength(0)
  })
})

it.each([
  ['current', 'No agents working'],
  ['updating', 'Progress'],
  ['unavailable', 'Progress'],
] as const)('with no agent at work, a %s read’s headline is “%s”', (standing, headline) => {
  overview({ standing, source: { ...source, sessions: [], steps: [step('examine', 'Examine')] } })
  expect(screen.getByRole('heading', { name: headline })).toBeVisible()
})
