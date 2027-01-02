import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { BatchAttentionDto, HeaderWorkDto } from '@invimport/contracts'
import { useServerScope } from '#/context'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import { headerRead, importRun } from '#/test/header-work'
import { fixtureScope, render } from '#/test/render'
import { settledMatchWork } from '#/test/header-work'
import type { AgentsRead } from '#/processing/types'
import { ActivityPopover } from './ActivityPopover'

type Session = HeaderWorkDto['active_sessions'][number]
type StepCounts = HeaderWorkDto['batch_steps'][number]['steps']['examine']

const batch = 'b0000000-0000-4000-8000-000000000001'
const other = 'b0000000-0000-4000-8000-000000000002'
const none: StepCounts = {
  jobs: 0,
  ready: 0,
  running: 0,
  waiting: 0,
  queued: 0,
  questions: 0,
  failed: 0,
  ready_lots: 0,
}

function uuid(n: number) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

function job(stage: string, state: HeaderWorkDto['work'][number]['state'], n: number) {
  return {
    kind: 'processing' as const,
    id: uuid(n),
    batch_id: batch,
    attempt_id: uuid(n),
    stage,
    state,
    input_current: true,
    blocked_code: null,
    steps: [{ stage, state }],
    steps_complete: false,
  } as HeaderWorkDto['work'][number]
}

function session(stage: Session['stage'], n: number, overrides: Partial<Session> = {}): Session {
  return {
    attempt_id: uuid(n),
    batch_id: batch,
    job_id: uuid(n),
    stage,
    state: 'running',
    selection: null,
    actual_model: null,
    progress: 'responding',
    occupies_lane: true,
    session_state: 'running',
    latest_status: null,
    current: true,
    ...overrides,
  }
}

/** Examine waits on two questions, Research runs on 7 of 12, Images on 9 of 12. */
function workingBatch(overrides: Partial<HeaderWorkDto> = {}): HeaderWorkDto {
  return {
    actor_id: fixtureScope.actorId,
    target_id: fixtureScope.targetId,
    target_context_id: fixtureScope.targetContextId,
    observed_at: new Date().toISOString(),
    work: [
      job('research', 'running', 1),
      job('research', 'running', 2),
      job('images', 'running', 3),
    ],
    active_sessions: [
      session('research', 1, {
        latest_status: { text: 'Reading the TI datasheet', at: '2026-11-23T02:30:00.000Z' },
      }),
      session('research', 2, {
        latest_status: { text: 'Checking the reel label', at: '2026-11-23T02:40:00.000Z' },
      }),
      session('images', 3, {
        latest_status: { text: 'Cropping the packet photo', at: '2026-11-23T02:35:00.000Z' },
      }),
    ],
    batch_steps: [
      {
        batch_id: batch,
        paused: false,
        lots: 12,
        steps: {
          examine: { ...none, jobs: 1, ready: 1, questions: 2 },
          research: { ...none, jobs: 12, ready: 7, running: 2, ready_lots: 7 },
          images: { ...none, jobs: 12, ready: 9, running: 1, ready_lots: 9 },
        },
        match_work: settledMatchWork,
      },
    ],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
    ...overrides,
  }
}

type PopoverOptions = {
  /** Whether the attention read is the newer source of counts; follows `attention` if unset. */
  countsFromAttention?: boolean
  /** The open batch's capture read hasn't given its title. */
  untitled?: boolean
  fresh?: boolean
  /** Whether the reads behind the bars started after the last live hint; follows `fresh` if unset. */
  moving?: boolean
  current?: boolean
  agents?: Partial<AgentsRead>
  attention?: BatchAttentionDto
  /** Answers the header work read; the first answer is `data`. */
  read?: () => Promise<HeaderWorkDto>
}

let invalidateWork: () => Promise<void> = async () => {}

let noteHint: () => void = () => {}

let cacheOther: (data: HeaderWorkDto) => Promise<unknown> = async () => undefined

/** The popover over a header work read held in the query cache, as the masthead holds it. */
function WithWorkRead({ data, options }: { data: HeaderWorkDto; options: PopoverOptions }) {
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const key = serverQueryKey(scope, 'header-work', batch)
  const read = useQuery({
    queryKey: key,
    queryFn: freshReads(queryClient).track(key, options.read ?? (async () => data)),
  })
  invalidateWork = () => queryClient.invalidateQueries({ queryKey: key })
  noteHint = () => freshReads(queryClient).noteHint()
  // A read another header scope left in the cache, as after moving between pages.
  cacheOther = (other) => {
    const otherKey = serverQueryKey(scope, 'header-work', 'all')
    return queryClient.fetchQuery({
      queryKey: otherKey,
      queryFn: freshReads(queryClient).track(otherKey, async () => other),
    })
  }
  if (!read.data) {
    return null
  }

  return (
    <ActivityPopover
      data={data}
      batchId={batch}
      batchTitle={options.untitled ? undefined : 'Heyyy'}
      attention={options.attention}
      unavailable={false}
      fresh={options.fresh ?? !read.isError}
      current={options.current}
      moving={options.moving ?? options.fresh ?? true}
      countsFromAttention={options.countsFromAttention ?? options.attention !== undefined}
    />
  )
}

async function popover(data: HeaderWorkDto, options: PopoverOptions = {}) {
  const result = render(<WithWorkRead data={data} options={options} />, {
    clients: options.agents ? { agents: options.agents as AgentsRead } : {},
  })
  await screen.findAllByRole('region')
  return result
}

function rows(group: HTMLElement) {
  return within(within(group).getByRole('list', { name: 'Stages' })).getAllByRole('link')
}

describe('ActivityPopover stage rows', () => {
  it('gives an uncounted batch its three rows', async () => {
    await popover(
      workingBatch({
        work: [],
        active_sessions: [],
        batch_steps: [],
        paused_batches: [{ batch_id: batch, title: 'Heyyy' }],
      }),
    )
    const links = rows(screen.getByRole('region', { name: 'Heyyy · Processing' }))

    expect(links.map((link) => link.querySelector('b')?.textContent)).toEqual([
      'Examine',
      'Research',
      'Images',
    ])
  })

  it('shows the open batch’s rows from its Match work alone, with no agent job or session', async () => {
    const quiet = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
    const hold = { choice: 1, other: 0 }
    await popover(
      workingBatch({
        work: [],
        active_sessions: [],
        batch_steps: [
          {
            batch_id: batch,
            paused: false,
            lots: 1,
            steps: { examine: none, research: none, images: none },
            match_work: {
              examine: { ...quiet, questions: 1, unsettled: 1 },
              research: quiet,
              open_questions: 1,
              held: { research: hold, images: hold },
            },
          },
        ],
      }),
    )
    const links = rows(screen.getByRole('region', { name: 'Heyyy · Processing' }))

    expect(links[0]).toHaveTextContent('1 lot needs you to choose a match')
    expect(links[0].getAttribute('href')).toBe(`#${batch}/processing/match`)
  })

  it('shows Match work within Examine and Research, with no row of its own', async () => {
    const quiet = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
    await popover(
      workingBatch({
        work: [job('research', 'running', 1)],
        // An Images session queued for its next turn still lists its last line.
        active_sessions: [
          session('images', 3, {
            latest_status: { text: 'Cropping the packet photo', at: '2026-11-23T02:35:00.000Z' },
          }),
        ],
        batch_steps: [
          {
            batch_id: batch,
            paused: false,
            lots: 12,
            steps: {
              examine: { ...none, jobs: 1, ready: 1 },
              research: { ...none, jobs: 1, running: 1, ready_lots: 3 },
              images: { ...none, ready_lots: 3 },
            },
            match_work: {
              examine: { ...quiet, questions: 2, searching: 1, unsettled: 3 },
              research: { ...quiet, searching: 1, unsettled: 1 },
              open_questions: 2,
              held: { research: { choice: 2, other: 0 }, images: { choice: 2, other: 0 } },
            },
          },
        ],
      }),
    )
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    const links = rows(group)

    expect(links.map((link) => link.querySelector('span')?.textContent)).toEqual([
      'Examine · 12 lots formed · 2 questions · ?Waiting for you',
      'Research · 3 of 12 lots · ⟳1 working',
      'Images · 3 of 12 lots · …Queued',
    ])
    // Rows whose state comes from Match open Processing › Match; Research's agent keeps its step.
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      ['match', 'research', 'match'].map((step) => `#${batch}/processing/${step}`),
    )
    expect(links[0]).toHaveTextContent('2 lots need you to choose a match')
    expect(links[2]).toHaveTextContent('2 lots held for a match choice')
    // The held row says why it links to Match, not the session's older line.
    expect(links[2]).not.toHaveTextContent('Cropping the packet photo')
    // The heading counts Match's questions with the agents' when only the header read counts.
    expect(within(group).getByText('Waiting for you · 2')).toBeInTheDocument()
  })

  it('shows one row per stage with its count, state and status line, each opening its step', async () => {
    await popover(workingBatch())
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    const links = rows(group)

    expect(links.map((link) => link.querySelector('span')?.textContent)).toEqual([
      'Examine · 12 lots formed · 2 questions · ?Waiting for you',
      'Research · 7 of 12 lots · ⟳2 working',
      'Images · 9 of 12 lots · ⟳1 working',
    ])
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      ['examine', 'research', 'images'].map((step) => `#${batch}/processing/${step}`),
    )
    // Each row's status line: the stage's newest agent line, or a plain reason.
    expect(links[1]).toHaveTextContent('Checking the reel label')
    expect(links[2]).toHaveTextContent('Cropping the packet photo')
    expect(links[0]).toHaveTextContent('2 questions waiting for your answer')
  })

  it('gives a finished stage whose cancelled attempt still holds a slot a reason, and shows the slot', async () => {
    const data = workingBatch({
      work: [job('research', 'cancelled', 1)],
      active_sessions: [
        session('research', 1, {
          state: 'cancelled',
          session_state: 'cancelled',
          latest_status: { text: 'Stopping mid-search', at: '2026-11-23T02:50:00.000Z' },
        }),
      ],
    })
    data.batch_steps![0].steps.research = { ...none, jobs: 12, ready: 12, ready_lots: 12 }
    await popover(data)
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    const research = rows(group)[1]

    expect(research).toHaveTextContent('Every lot is done')
    expect(research).not.toHaveTextContent('Stopping mid-search')
    expect(group).toHaveTextContent('Physical lane occupied')
  })

  it('shows a stage outside the bounded session list with a reason rather than an agent line', async () => {
    const data = workingBatch({ active_sessions: [], sessions_truncated: true })
    await popover(data)
    const research = rows(screen.getByRole('region', { name: 'Heyyy · Processing' }))[1]

    expect(research).toHaveTextContent('An agent is working on this step')
  })

  it('shows a stage the read does not count with its known state and no invented count', async () => {
    await popover(workingBatch({ batch_steps: [] }))
    const links = rows(screen.getByRole('region', { name: 'Heyyy · Processing' }))

    expect(links[1]).toHaveTextContent('Working')
    expect(links[1]).not.toHaveTextContent(/ of /)
    expect(links[1]).toHaveTextContent('Checking the reel label')
  })

  it('draws the rows still from a stale read, and animates only working stages from a fresh one', async () => {
    const { container, unmount } = await popover(workingBatch())

    const animated = () =>
      [...container.querySelectorAll('[data-animated="true"]')].map((node) =>
        node.getAttribute('data-state'),
      )

    expect(animated()).toEqual(['working', 'working'])
    unmount()
    const stale = await popover(workingBatch(), { fresh: false })
    expect(stale.container.querySelectorAll('[data-animated="true"]')).toHaveLength(0)
  })

  it('reads Examine waiting on questions as waiting for you with nothing animated', async () => {
    const data = workingBatch({
      work: [job('examine', 'waiting_for_user', 5)],
      active_sessions: [
        session('examine', 5, {
          state: 'waiting_for_user',
          session_state: 'waiting_input',
          occupies_lane: false,
        }),
      ],
    })
    data.batch_steps![0].steps = {
      examine: { ...none, jobs: 1, waiting: 1, questions: 2 },
      research: none,
      images: none,
    }
    const { container } = await popover(data, {
      attention: {
        batch_id: batch,
        revision: '3',
        processing: {
          questions: 2,
          failed: 0,
          running: 0,
          lots: 12,
          paused: false,
          steps: data.batch_steps![0].steps,
        },
        review: { to_check: 0, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 0 },
        changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
        items: [],
        items_truncated: false,
      },
    })

    expect(container.querySelector('[data-state="waiting_for_you"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-animated="true"]')).toHaveLength(0)
  })
})

describe('ActivityPopover with counts newer than the session list', () => {
  it('says Working for a newer Match search over an older read’s queued job', async () => {
    // The header read has one job queued; attention since has Check again searching InvenTree.
    const queued = job('research', 'queued', 1)
    const quiet = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
    await popover(workingBatch({ work: [queued], active_sessions: [] }), {
      attention: {
        batch_id: batch,
        revision: '5',
        processing: {
          questions: 0,
          failed: 0,
          running: 0,
          lots: 12,
          paused: false,
          steps: {
            examine: { ...none, jobs: 1, ready: 1 },
            research: none,
            images: none,
          },
          match_work: {
            examine: { ...quiet, searching: 1, unsettled: 1 },
            research: quiet,
            open_questions: 0,
            held: { research: { choice: 0, other: 1 }, images: { choice: 0, other: 1 } },
          },
        },
        review: { to_check: 0, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 0 },
        changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
        items: [],
        items_truncated: false,
      },
    })

    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    expect(group.firstElementChild).toHaveTextContent('Working')
  })

  it('gives the heading no Working pill once the newer counts show every stage done', async () => {
    // The older header read still lists Research running; attention since counts it done.
    const data = workingBatch({ work: [job('research', 'running', 1)] })
    const done = { ...none, jobs: 1, ready: 1, ready_lots: 12 }
    await popover(data, {
      attention: {
        batch_id: batch,
        revision: '4',
        processing: {
          questions: 0,
          failed: 0,
          running: 0,
          lots: 12,
          paused: false,
          steps: {
            examine: { ...none, jobs: 1, ready: 1 },
            research: done,
            images: done,
          },
        },
        review: { to_check: 0, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 0 },
        changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
        items: [],
        items_truncated: false,
      },
    })

    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    // The heading holds the title alone: no pill beside it.
    expect(group.firstElementChild).toHaveTextContent(/^Heyyy$/)
  })

  it('takes a row’s pause and status line only from the read its counts came from', async () => {
    // The header read still says paused and Research is checking a reel; the newer attention
    // read has the batch resumed with Research running.
    const data = workingBatch({
      paused_batches: [{ batch_id: batch, title: 'Heyyy' }],
    })
    data.batch_steps![0].paused = true
    const steps = {
      examine: { ...none, jobs: 1, ready: 1 },
      research: { ...none, jobs: 12, running: 1, ready_lots: 7 },
      images: none,
    }
    await popover(data, {
      attention: {
        batch_id: batch,
        revision: '4',
        processing: { questions: 0, failed: 0, running: 1, lots: 12, paused: false, steps },
        review: { to_check: 0, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 0 },
        changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
        items: [],
        items_truncated: false,
      },
    })
    const research = rows(screen.getByRole('region', { name: 'Heyyy · Processing' }))[1]

    expect(research).toHaveTextContent('1 working')
    expect(research).toHaveTextContent('An agent is working on this step')
    expect(research).not.toHaveTextContent('Checking the reel label')
  })

  it('gives a stage the counts call done its reason, not an older session line', async () => {
    const data = workingBatch()
    data.batch_steps![0].steps.research = { ...none, jobs: 12, ready: 12, ready_lots: 12 }
    await popover(data)
    const research = rows(screen.getByRole('region', { name: 'Heyyy · Processing' }))[1]

    expect(research).toHaveTextContent('Every lot is done')
    expect(research).not.toHaveTextContent('Checking the reel label')
  })

  it('counts the heading questions from the same read as the rows', async () => {
    const data = workingBatch()
    const steps = data.batch_steps![0].steps
    // An older attention read still has two open questions; the newer header read has three.
    const older: BatchAttentionDto = {
      batch_id: batch,
      revision: '3',
      processing: { questions: 2, failed: 0, running: 3, lots: 12, paused: false, steps },
      review: { to_check: 0, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 0 },
      changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
      items: [],
      items_truncated: false,
    }
    data.batch_steps![0].steps = {
      ...steps,
      examine: { ...none, jobs: 1, ready: 1, questions: 1 },
      images: { ...none, jobs: 1, waiting: 1, questions: 2 },
    }
    await popover(data, { attention: older, countsFromAttention: false })
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    const links = rows(group)

    expect(within(group).getByText('Waiting for you · 3')).toBeInTheDocument()
    expect(group).not.toHaveTextContent('Waiting for you · 2')
    expect(links[0]).toHaveTextContent('12 lots formed · 1 question')
    expect(links[2]).toHaveTextContent('2 questions waiting for your answer')
  })
})

describe('ActivityPopover stage rows for sessions alone', () => {
  it('gives a batch whose work was cut from the list its stage rows, from its sessions', async () => {
    await popover(
      workingBatch({
        work: [],
        batch_steps: [],
        active_sessions: [session('research', 1), session('images', 2, { current: false })],
        work_truncated: true,
      }),
    )
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    const links = rows(group)

    expect(links).toHaveLength(3)
    expect(links[1]).toHaveTextContent('Working')
    // An earlier attempt that is not its job's current one says nothing about its stage.
    expect(links[2]).toHaveTextContent('Not started')
    expect(links[1]).not.toHaveTextContent('of 12 lots')
  })
})

describe('ActivityPopover Resume', () => {
  const pausedCounts = (archived: boolean) => {
    const quiet = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
    return workingBatch({
      work: [],
      active_sessions: [],
      // The header leaves an archived batch out of its paused list.
      paused_batches: [],
      batch_steps: [
        {
          batch_id: batch,
          paused: true,
          ...(archived ? { batch_archived: true as const } : {}),
          lots: 1,
          steps: {
            examine: { ...none, jobs: 1, ready: 1 },
            research: none,
            images: none,
          },
          match_work: {
            examine: { ...quiet, questions: 1, unsettled: 1 },
            research: quiet,
            open_questions: 1,
            held: { research: { choice: 1, other: 0 }, images: { choice: 1, other: 0 } },
            ...(archived ? { archived_batch: true as const } : {}),
          },
        },
      ],
    })
  }

  it('asks a paused, archived batch to be resumed from its page, with no Resume that does nothing', async () => {
    await popover(pausedCounts(true))
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })

    expect(within(group).queryByRole('button', { name: 'Resume' })).toBeNull()
    expect(group).toHaveTextContent(
      'Resume archived batch from its page, then resume its agents here',
    )
  })

  it('disables Resume for a paused batch the header read doesn’t list as paused', async () => {
    await popover(pausedCounts(false))
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })

    expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled()
    expect(group).toHaveTextContent('The workflow read doesn’t list this batch as paused.')
    expect(group).not.toHaveTextContent('archived')
  })

  it.each([false, true])(
    'says what a pause and a waiting session hold back only from a current read, archived: %s',
    async (archived) => {
      const waiting = { ...session('research', 1), session_state: 'waiting_input' as const }
      const data = {
        ...pausedCounts(archived),
        active_sessions: [{ ...waiting, occupies_lane: false }],
      }
      const claims = /starts new work|holds no slot/
      const { unmount } = await popover(data)
      expect(screen.getByRole('region', { name: 'Heyyy · Processing' })).toHaveTextContent(claims)
      unmount()

      await popover(data, { current: false })
      const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
      expect(group).not.toHaveTextContent(claims)
      expect(group).toHaveTextContent('Paused')
      expect(group).toHaveTextContent('Waiting for your input')
      expect(screen.getByText('Updating…')).toBeVisible()
    },
  )

  it.each([
    ['queued', 'Queued; physical lane not held by this session'],
    ['responding', 'No physical occupancy reported'],
  ] as const)(
    'says a %s session holds no slot only from a current read',
    async (progress, claim) => {
      const data = workingBatch({
        active_sessions: [{ ...session('research', 1), progress, occupies_lane: false }],
      })
      const { unmount } = await popover(data)
      expect(screen.getByRole('region', { name: 'Heyyy · Processing' })).toHaveTextContent(claim)
      unmount()

      await popover(data, { current: false })
      expect(screen.getByRole('region', { name: 'Heyyy · Processing' })).not.toHaveTextContent(
        claim,
      )
    },
  )

  it('says when more batches wait than the read counts, with the way to them', async () => {
    await popover(workingBatch({ waiting_truncated: true }))

    expect(screen.getByText(/More batches have work waiting than are listed here/)).toBeVisible()
    expect(screen.getByRole('link', { name: 'Batches' })).toHaveAttribute('href', '#')
  })

  it('offers Resume on a paused batch, keeps a running turn working, and resumes through the pause route', async () => {
    const user = userEvent.setup()
    const pause = vi.fn(async () => ({ batch_id: batch, paused: false }))
    const data = workingBatch({
      work: [job('research', 'running', 1)],
      // Research's turn still runs; no Images turn is running.
      active_sessions: [session('research', 1)],
      paused_batches: [{ batch_id: batch, title: 'Heyyy' }],
    })
    data.batch_steps![0].paused = true
    data.batch_steps![0].steps.research = { ...none, jobs: 12, running: 1, ready_lots: 7 }
    data.batch_steps![0].steps.images = { ...none, jobs: 12, ready: 6, ready_lots: 6 }
    await popover(data, { agents: { pause } })
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    const links = rows(group)

    expect(group).toHaveTextContent('No session starts new work until you resume.')
    expect(links[1]).toHaveTextContent('1 working')
    expect(links[2]).toHaveTextContent('Paused')
    expect(links[2]).toHaveTextContent('Paused at 6 of 12 lots')
    expect(group.querySelector('[data-state="paused"] i')).toHaveStyle({ width: '50%' })
    await user.click(within(group).getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(pause).toHaveBeenCalledWith(batch, false))
  })

  it('lists a batch paused with no jobs, the open one included, by its name', async () => {
    const data = workingBatch({
      work: [],
      active_sessions: [],
      batch_steps: [],
      paused_batches: [
        { batch_id: batch, title: 'Heyyy' },
        { batch_id: other, title: 'Resistor tray' },
      ],
      paused_truncated: true,
    })
    // Without the batch screen's title, the open batch takes its name from the paused list.
    await popover(data, { agents: { pause: vi.fn() }, untitled: true })

    for (const name of ['Heyyy · Processing', 'Resistor tray · Processing']) {
      const group = screen.getByRole('region', { name })
      expect(within(group).getByRole('button', { name: 'Resume' })).toBeEnabled()
    }
    expect(screen.getByText(/More batches are paused than are listed here/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Agents' })).toHaveAttribute('href', '#agents')
  })

  it('makes Resume unavailable while the work read is stale, and sends nothing', async () => {
    const user = userEvent.setup()
    const pause = vi.fn()
    const data = workingBatch({ paused_batches: [{ batch_id: batch, title: 'Heyyy' }] })
    data.batch_steps![0].paused = true
    await popover(data, { fresh: false, agents: { pause } })
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    const resume = within(group).getByRole('button', { name: 'Resume' })

    expect(resume).toBeDisabled()
    expect(group).toHaveTextContent('Resume waits for a current workflow read.')
    await user.click(resume)
    expect(pause).not.toHaveBeenCalled()
  })

  it('keeps Resume unavailable while a live update refresh is landing, and sends nothing', async () => {
    const user = userEvent.setup()
    const pause = vi.fn(async () => ({ batch_id: batch, paused: false }))
    const data = workingBatch({ paused_batches: [{ batch_id: batch, title: 'Heyyy' }] })
    data.batch_steps![0].paused = true

    let release: (value: HeaderWorkDto) => void = () => {}

    let reads = 0
    await popover(data, {
      agents: { pause },
      read: () => {
        reads += 1
        if (reads === 1) {
          return Promise.resolve(data)
        }
        return new Promise((resolve) => {
          release = resolve
        })
      },
    })
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    const resume = within(group).getByRole('button', { name: 'Resume' })
    await waitFor(() => expect(resume).not.toHaveAttribute('aria-disabled'))

    // A live hint arrives: the read shown started before it, so Resume waits.
    act(() => noteHint())
    expect(resume).toHaveAttribute('aria-disabled', 'true')
    expect(resume).toHaveAccessibleDescription('Updating…')
    await user.click(resume)
    expect(pause).not.toHaveBeenCalled()

    // The hint's refresh is held: still waiting until it lands.
    act(() => {
      void invalidateWork()
    })
    await waitFor(() => expect(reads).toBe(2))
    expect(resume).toHaveAttribute('aria-disabled', 'true')
    await act(async () => release(data))
    await waitFor(() => expect(resume).not.toHaveAttribute('aria-disabled'))
    await user.click(resume)
    await waitFor(() => expect(pause).toHaveBeenCalledWith(batch, false))
  })

  it('says a Resume whose reply was lost is unconfirmed, and reads the batch again', async () => {
    const user = userEvent.setup()
    const pause = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const data = workingBatch({ paused_batches: [{ batch_id: batch, title: 'Heyyy' }] })
    data.batch_steps![0].paused = true
    const read = vi.fn(async () => data)
    await popover(data, { agents: { pause }, read })
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })

    await user.click(within(group).getByRole('button', { name: 'Resume' }))

    expect(
      await within(group).findByText(
        "Resume wasn't confirmed; the batch shows as paused until the next read says otherwise.",
      ),
    ).toBeInTheDocument()
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  })

  it('waits only on the work read it shows, not one another page left in the cache', async () => {
    const user = userEvent.setup()
    const pause = vi.fn(async () => ({ batch_id: batch, paused: false }))
    const data = workingBatch({ paused_batches: [{ batch_id: batch, title: 'Heyyy' }] })
    data.batch_steps![0].paused = true
    await popover(data, { agents: { pause } })
    await act(async () => {
      await cacheOther(data)
    })
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    const resume = within(group).getByRole('button', { name: 'Resume' })

    act(() => noteHint())
    expect(resume).toHaveAttribute('aria-disabled', 'true')
    // Only the shown read refreshes; the other page's read stays older than the hint.
    await act(async () => {
      await invalidateWork()
    })
    await waitFor(() => expect(resume).not.toHaveAttribute('aria-disabled'))
    await user.click(resume)
    await waitFor(() => expect(pause).toHaveBeenCalledWith(batch, false))
  })

  it('keeps saying a lost Resume is unconfirmed when the read after it also fails', async () => {
    const user = userEvent.setup()
    const pause = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const data = workingBatch({ paused_batches: [{ batch_id: batch, title: 'Heyyy' }] })
    data.batch_steps![0].paused = true
    let reads = 0
    await popover(data, {
      agents: { pause },
      read: async () => {
        reads += 1
        if (reads > 1) {
          throw new Error('work_read_failed')
        }
        return data
      },
    })
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })

    await user.click(within(group).getByRole('button', { name: 'Resume' }))

    await waitFor(() =>
      expect(group).toHaveTextContent('Resume waits for a current workflow read.'),
    )
    expect(within(group).getByRole('alert')).toHaveTextContent("Resume wasn't confirmed")
  })

  it('sends nothing when the shown read has gone stale by the press, before the page says so', async () => {
    const user = userEvent.setup()
    const pause = vi.fn(async () => ({ batch_id: batch, paused: false }))
    const data = workingBatch({
      paused_batches: [{ batch_id: batch, title: 'Heyyy' }],
      // Past the freshness limit, though the page hasn't re-rendered to say so yet.
      observed_at: new Date(Date.now() - 120_000).toISOString(),
    })
    data.batch_steps![0].paused = true
    await popover(data, { agents: { pause }, fresh: true })
    const group = screen.getByRole('region', { name: 'Heyyy · Processing' })
    const resume = within(group).getByRole('button', { name: 'Resume' })
    await waitFor(() => expect(resume).not.toHaveAttribute('aria-disabled'))

    await user.click(resume)

    expect(pause).not.toHaveBeenCalled()
  })
})

describe('an import that needs somebody after it finished', () => {
  it.each([
    ['queued', 'not_made', 'Import · inventory · Some changes weren’t made'],
    ['settled_incomplete', 'not_made', 'Import · inventory · Some changes weren’t made'],
    ['settled_complete', 'check', 'Import · inventory · Waiting for you'],
  ] as const)(
    '%s says why beside its pill, never that it failed or is done',
    async (state, need, line) => {
      const run = importRun({ id: uuid(1), batch_id: batch, state, round_need: need })
      await popover(headerRead(workingBatch({ work: [run], active_sessions: [], batch_steps: [] })))
      const job = screen.getByRole('region', { name: /Import$/ })
      expect(within(job).getByText(line)).toBeVisible()
      expect(within(job).getByText('Waiting for you')).toBeVisible()
      expect(within(job).queryByText(/Failed|Done/)).toBeNull()
    },
  )
})
