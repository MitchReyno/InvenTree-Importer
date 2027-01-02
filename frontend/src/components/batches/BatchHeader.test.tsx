import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import { fireEvent, act, render, screen, within } from '@testing-library/react'
import type { BatchAttentionDto, CaptureSnapshotDto } from '@invimport/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { archiveBatch, batchActions } from '#/test/archive-batch'
import { stubIntersectionObserver, stubPhoneViewport } from '#/test/viewport'
import { BatchHeader } from './BatchHeader'
import { CompactStatusContext } from '#/context'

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

const batchId = 'b0000000-0000-4000-8000-000000000001'
const batch = {
  id: batchId,
  title: 'Mouser 3381-22 + bench bag',
  archived: false,
  lots: [],
  parts: [],
} as unknown as CaptureSnapshotDto

const attention: BatchAttentionDto = {
  batch_id: batchId,
  revision: '3',
  processing: { questions: 3, failed: 0, running: 0, lots: 0, paused: false, steps: noSteps },
  review: { to_check: 8, changed_after_review: 2, needs_answer: 0, to_decide: 3, records: 46 },
  changes: { ready: 6, failed: 1, uncertain: 1, to_queue: 0, runs: 1 },
  items: [],
  items_truncated: false,
}

function precedes(first: Element, second: Element) {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)
}

function header(route: Parameters<typeof BatchHeader>[0]['route'], unusedFiles?: number) {
  return render(
    <BatchHeader
      standing="current"
      batch={batch}
      route={route}
      attention={attention}
      unusedFiles={unusedFiles}
      activeLotCount={8}
      busy={false}
      onArchive={vi.fn(async () => true)}
    />,
  )
}

describe('BatchHeader', () => {
  it('counts Processing by its questions only; a failed step shows a cross, not a count', () => {
    render(
      <BatchHeader
        standing="current"
        batch={batch}
        route={{ tab: 'processing', step: 'overview' }}
        attention={{
          ...attention,
          processing: {
            questions: 3,
            failed: 1,
            running: 0,
            lots: 0,
            paused: false,
            steps: {
              ...noSteps,
              research: {
                questions: 0,
                failed: 1,
                jobs: 0,
                ready: 0,
                running: 0,
                waiting: 0,
                queued: 0,
                ready_lots: 0,
              },
            },
          },
          items: [],
        }}
        activeLotCount={8}
        busy={false}
        onArchive={vi.fn(async () => true)}
      />,
    )
    const tabs = within(screen.getByRole('navigation', { name: 'Batch' }))
    const steps = within(screen.getByRole('navigation', { name: 'Processing steps' }))

    expect(tabs.getByRole('link', { name: 'Processing, 3 questions' })).toBeInTheDocument()
    // Overview carries no count: the pill and the Processing tab already show the questions.
    expect(steps.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page')
    expect(steps.getByRole('link', { name: 'Research, failed' })).toHaveTextContent('×')
  })

  it('marks each step running or done with an icon, and counts its progress or questions', () => {
    render(
      <BatchHeader
        standing="current"
        batch={batch}
        route={{ tab: 'processing', step: 'research' }}
        attention={{
          ...attention,
          processing: {
            questions: 1,
            failed: 0,
            running: 2,
            lots: 0,
            paused: false,
            steps: {
              ...noSteps,
              examine: {
                questions: 1,
                failed: 0,
                jobs: 3,
                ready: 3,
                running: 0,
                waiting: 0,
                queued: 0,
                ready_lots: 0,
              },
              research: {
                questions: 0,
                failed: 0,
                jobs: 12,
                ready: 7,
                running: 2,
                waiting: 0,
                queued: 0,
                ready_lots: 0,
              },
            },
          },
          items: [],
        }}
        activeLotCount={8}
        busy={false}
        onArchive={vi.fn(async () => true)}
      />,
    )
    const tabs = within(screen.getByRole('navigation', { name: 'Batch' }))
    const steps = within(screen.getByRole('navigation', { name: 'Processing steps' }))

    expect(tabs.getByRole('link', { name: 'Processing, working, 1 question' })).toBeInTheDocument()
    const examine = steps.getByRole('link', { name: 'Examine, done, 1 question' })
    expect(examine).toHaveTextContent('✓')
    expect(examine.querySelector('[data-tone="warn"]')).toHaveTextContent('1')
    const research = steps.getByRole('link', { name: 'Research, working, 7 of 12 ready' })
    expect(research.querySelector('[data-tone="default"]')).toHaveTextContent('7/12')
    expect(steps.getByRole('link', { name: 'Images' })).toBeInTheDocument()
  })

  it.each([
    ['current', 'Nothing needs you', undefined],
    ['updating', undefined, 'Updating…'],
    ['unavailable', undefined, 'Status unavailable'],
  ] as const)(
    'says nothing needs you only when its counts are current: %s',
    (standing, none, said) => {
      render(
        <BatchHeader
          standing={standing}
          batch={batch}
          route={{ tab: 'capture' }}
          attention={attention}
          activeLotCount={8}
          busy={false}
          onArchive={vi.fn(async () => true)}
        />,
      )
      expect(screen.queryByText('Nothing needs you')?.textContent).toBe(none)
      expect(screen.queryByText(/Updating…|Status unavailable/)?.textContent).toBe(said)
    },
  )

  it('says when the attention read is unavailable instead of showing nothing to do', () => {
    render(
      <BatchHeader
        standing="current"
        batch={batch}
        route={{ tab: 'capture' }}
        attention={undefined}
        attentionUnavailable
        activeLotCount={8}
        busy={false}
        onArchive={vi.fn(async () => true)}
      />,
    )

    expect(screen.getByText('Needs you unavailable')).toBeInTheDocument()
  })

  it('gives each tab one count: Capture none, Processing its questions, Review lots to check, Changes lots ready', () => {
    header({ tab: 'capture' }, 1)
    const nav = screen.getByRole('navigation', { name: 'Batch' })
    const tabs = within(nav)

    expect(tabs.getByRole('link', { name: 'Capture' })).toHaveAttribute('aria-current', 'page')
    const processing = tabs.getByRole('link', { name: 'Processing, 3 questions' })
    expect(processing).toHaveAttribute('href', `#${batchId}/processing/overview`)
    expect(processing.querySelector('[data-tone="warn"]')).toHaveTextContent('3')
    const review = tabs.getByRole('link', { name: 'Review, 8 to check' })
    expect(review.querySelector('[data-tone="default"]')).toHaveTextContent('8')
    const changes = tabs.getByRole('link', { name: 'Changes, 6 ready to add' })
    expect(changes).toHaveAttribute('href', `#${batchId}/changes/ready`)
    expect(changes.querySelector('[data-tone="ok"]')).toHaveTextContent('6')
    for (const tab of tabs.getAllByRole('link')) {
      expect(tab.querySelectorAll('[data-tone]').length).toBeLessThanOrEqual(1)
    }
    // Counts are numbers, never phrases such as "8 to check".
    expect(nav).not.toHaveTextContent(/to check|to decide|ready/)
    expect(tabs.queryByRole('link', { name: /Approve|Results/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: /views|steps/ })).not.toBeInTheDocument()
  })

  it('shows a hidden screen that needs the operator in the second row', () => {
    header({ tab: 'review', view: 'lots' })
    const views = within(screen.getByRole('navigation', { name: 'Review views' }))

    expect(views.getByRole('link', { name: 'Lots, 8 lots' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    const records = views.getByRole('link', { name: 'Records, 3 to decide' })
    expect(records).toHaveAttribute('href', `#${batchId}/review/records`)
    expect(records.querySelector('[data-tone="warn"]')).toHaveTextContent('3')
    // The Map's count needs the media read, which this render does not give.
    expect(views.getByRole('link', { name: 'Map' })).toHaveAttribute(
      'href',
      `#${batchId}/review/map`,
    )
  })

  it('lists the Processing steps and the Changes views', () => {
    const { unmount } = header({ tab: 'processing', step: 'examine' })
    const steps = within(screen.getByRole('navigation', { name: 'Processing steps' }))
    expect(steps.getAllByRole('link').map((link) => link.textContent?.replace(/\d.*/, ''))).toEqual(
      ['Overview', 'Examine', 'Research', 'Images', 'Match'],
    )
    expect(steps.getByRole('link', { name: /^Examine/ })).toHaveAttribute('aria-current', 'page')
    unmount()

    header({ tab: 'changes', view: 'added' })
    const views = within(screen.getByRole('navigation', { name: 'Changes views' }))
    const added = views.getByRole('link', { name: 'Added, 2 need attention' })
    expect(added).toHaveAttribute('aria-current', 'page')
    expect(added.querySelector('[data-tone="bad"]')).toHaveTextContent('2')
    expect(views.getByRole('link', { name: 'Ready to add, 6 ready to add' })).toBeInTheDocument()
  })

  it('counts Match’s questions and searches on its step', () => {
    render(
      <BatchHeader
        standing="current"
        batch={batch}
        route={{ tab: 'processing', step: 'match' }}
        attention={{
          ...attention,
          processing: { ...attention.processing, match: { questions: 2, searching: 1 } },
        }}
        activeLotCount={8}
        busy={false}
        onArchive={vi.fn(async () => true)}
      />,
    )
    const steps = within(screen.getByRole('navigation', { name: 'Processing steps' }))
    const step = steps.getByRole('link', { name: 'Match, working, 2 questions' })
    expect(step).toHaveAttribute('href', `#${batchId}/processing/match`)
    expect(step).toHaveAttribute('aria-current', 'page')
  })

  it('counts the Map by its unused files and gives Capture no count', () => {
    const { unmount } = header({ tab: 'review', view: 'map' }, 1)
    const tabs = within(screen.getByRole('navigation', { name: 'Batch' }))
    const views = within(screen.getByRole('navigation', { name: 'Review views' }))

    expect(tabs.getByRole('link', { name: 'Capture' })).toBeInTheDocument()
    expect(views.getByRole('link', { name: 'Map, 1 unused file' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    unmount()

    // No count while lineage is unknown, as with none unused: the Map shows no badge.
    header({ tab: 'review', view: 'map' })
    expect(
      within(screen.getByRole('navigation', { name: 'Review views' })).getByRole('link', {
        name: 'Map',
      }),
    ).toBeInTheDocument()
  })

  it('puts a short summary beside the title and the tabs on their own row under it', () => {
    header({ tab: 'capture' })
    const title = screen.getByRole('heading', { level: 1, name: batch.title })
    const summary = screen.getByText('8 lots · 6 ready to add')

    expect(precedes(title, summary)).toBe(true)
    expect(precedes(summary, screen.getByRole('navigation', { name: 'Batch' }))).toBe(true)
    // The title appears once: as the heading.
    expect(screen.getAllByText(batch.title)).toHaveLength(1)
  })

  it('offers a way back to Batches above the title at phone width, where the masthead drops its trail', () => {
    header({ tab: 'capture' })

    // Shown only below bp-compact, which jsdom cannot match, so it has no computed name here.
    const back = screen.getByText('Batches', { exact: false, selector: 'a' })
    expect(back).toHaveAttribute('href', '#')
    expect(back.compareDocumentPosition(screen.getByRole('heading', { level: 1 }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })
})

describe('BatchHeader at phone width', () => {
  let restore = () => undefined as void

  beforeEach(() => {
    restore = stubPhoneViewport()
  })

  afterEach(() => {
    restore()
    vi.unstubAllGlobals()
  })

  const waiting: BatchAttentionDto = {
    ...attention,
    items: Array.from({ length: 5 }, (_, index) => ({
      key: `q${index}`,
      group: 'question' as const,
      tab: 'processing' as const,
      title: `Question ${index}`,
      detail: null,
      route: `${batchId}/processing/examine/q${index}`,
    })),
  }

  function phoneHeader() {
    return render(
      <CompactStatusContext.Provider value={<button type="button">Compact status</button>}>
        <BatchHeader
          standing="current"
          batch={batch}
          route={{ tab: 'processing', step: 'overview' }}
          attention={waiting}
          activeLotCount={8}
          busy={false}
          onArchive={vi.fn(async () => true)}
        />
      </CompactStatusContext.Provider>,
    )
  }

  it('condenses to one row of back, title, need-you count, status and menu once the header scrolls away', () => {
    const observer = stubIntersectionObserver()
    phoneHeader()
    expect(screen.queryByRole('region', { name: 'Batch, condensed' })).toBeNull()

    act(() => observer.scroll(false))
    const row = screen.getByRole('region', { name: 'Batch, condensed' })
    expect(within(row).getByRole('link', { name: 'Back to batches' })).toHaveAttribute('href', '#')
    expect(within(row).getByText(batch.title)).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: '5 need you' })).toHaveTextContent('5')
    expect(within(row).getByRole('button', { name: 'Compact status' })).toBeInTheDocument()
    // The sub-tabs stay below it, named apart from the full row's, which keeps the current page.
    const copy = within(row).getByRole('navigation', { name: 'Processing steps, condensed' })
    expect(within(copy).queryByRole('link', { current: 'page' })).toBeNull()
    expect(within(copy).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'data-current',
      'true',
    )
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(2)

    act(() => observer.scroll(true))
    expect(screen.queryByRole('region', { name: 'Batch, condensed' })).toBeNull()
  })

  it('never condenses on a desktop', () => {
    restore()
    const observer = stubIntersectionObserver()
    phoneHeader()

    expect(observer.observed).toHaveLength(0)
    act(() => observer.scroll(false))
    expect(screen.queryByRole('region', { name: 'Batch, condensed' })).toBeNull()
  })
})

describe('BatchHeader condensed row focus and scrolling', () => {
  let restore = () => undefined as void

  beforeEach(() => {
    restore = stubPhoneViewport()
  })

  afterEach(() => {
    restore()
    vi.unstubAllGlobals()
    document.documentElement.style.scrollPaddingTop = ''
  })

  function phone() {
    return render(
      <BatchHeader
        standing="current"
        batch={batch}
        route={{ tab: 'processing', step: 'research' }}
        attention={{
          ...attention,
          items: [
            {
              key: 'q1',
              group: 'question',
              tab: 'processing',
              title: 'Which Part?',
              detail: null,
              route: `${batchId}/processing/research/q1`,
            },
          ],
        }}
        activeLotCount={8}
        busy={false}
        onArchive={vi.fn(async () => true)}
      />,
    )
  }

  it('keeps focused content clear of the row while it shows', () => {
    const observer = stubIntersectionObserver()
    phone()

    act(() => observer.scroll(false))
    expect(document.documentElement.style.scrollPaddingTop).not.toBe('')
    act(() => observer.scroll(true))
    expect(document.documentElement.style.scrollPaddingTop).toBe('')
  })

  it('hands focus to the same control in the full header before the row goes', () => {
    const observer = stubIntersectionObserver()
    phone()
    act(() => observer.scroll(false))
    const row = screen.getByRole('region', { name: 'Batch, condensed' })

    within(row)
      .getByRole('link', { name: /^Research/ })
      .focus()
    act(() => observer.scroll(true))
    const full = within(screen.getByRole('navigation', { name: 'Processing steps' }))
    expect(full.getByRole('link', { name: /^Research/ })).toHaveFocus()

    act(() => observer.scroll(false))
    within(screen.getByRole('region', { name: 'Batch, condensed' }))
      .getByRole('button', { name: '1 need you' })
      .focus()
    act(() => observer.scroll(true))
    expect(document.activeElement).toHaveTextContent('1 need you')
    expect(screen.queryByRole('region', { name: 'Batch, condensed' })).toBeNull()
  })
})

describe('archiving from the header', () => {
  const shown = (archived: boolean, onArchive = vi.fn(async () => true), busy = false) => (
    <BatchHeader
      standing="current"
      batch={batch}
      archived={archived}
      route={{ tab: 'capture' }}
      attention={attention}
      activeLotCount={8}
      busy={busy}
      onArchive={onArchive}
    />
  )

  /** As `Batch` does: busy while saving, and changed before the command answers. */
  function Saving({ until }: { until: () => Promise<void> }) {
    const [archived, setArchived] = useState(false)
    const [busy, setBusy] = useState(false)
    const change = vi.fn(async () => {
      setBusy(true)
      await until()
      setArchived(!archived)
      setBusy(false)
      return true
    })
    return shown(archived, change, busy)
  }

  it('keeps Archive in the menu and Resume in view, each taking the focus the other held', async () => {
    const user = userEvent.setup()

    let save = () => {}

    render(<Saving until={() => new Promise((resolve) => (save = resolve))} />)
    expect(screen.queryByText('Archive batch')).toBeNull()

    await archiveBatch(user)
    await act(async () => save())
    const resume = screen.getByRole('button', { name: 'Resume archived batch' })
    expect(resume).toHaveFocus()
    expect(screen.queryByRole('button', batchActions)).toBeNull()

    expect(fireEvent.keyDown(resume, { key: 'Enter', repeat: true })).toBe(false)
    await user.keyboard('{Enter}')
    await act(async () => save())
    expect(screen.getByRole('button', batchActions)).toHaveFocus()
  })

  it('takes no focus when the batch is archived elsewhere', () => {
    const view = render(shown(false))
    view.rerender(shown(true))
    expect(document.body).toHaveFocus()
  })

  it('takes no focus from a change made elsewhere after its own was refused', async () => {
    const user = userEvent.setup()
    const refused = vi.fn(async () => false)
    const view = render(shown(false, refused))
    await archiveBatch(user)
    act(() => (document.activeElement as HTMLElement).blur())

    view.rerender(shown(true, refused))
    expect(document.body).toHaveFocus()
  })

  it('archives nothing while another change is being saved', async () => {
    const user = userEvent.setup()
    const onArchive = vi.fn(async () => true)
    render(shown(false, onArchive, true))
    await archiveBatch(user)
    expect(onArchive).not.toHaveBeenCalled()
  })
})
