import type { ComponentProps } from 'react'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { HeaderWorkDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { WORK_STATE } from '#/components/ui'
import { HEADER_FRESH_MS } from '#/header/observations'
import { headerRead, importRun, settledMatchWork, type ImportRun } from '#/test/header-work'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope, render } from '#/test/render'
import { ActivityIndicator } from './ActivityIndicator'

const READ_AT = '2026-11-06T09:00:00.000Z'
const NOW = Date.parse(READ_AT) + 1000
const batch = testId('b', 1)

/** A read of one import run in each state, each in a batch of its own, the first in `batch`. */
const read = (...states: ImportRun['state'][]): HeaderWorkDto =>
  headerRead({
    actor_id: fixtureScope.actorId,
    target_id: fixtureScope.targetId,
    target_context_id: fixtureScope.targetContextId,
    observed_at: READ_AT,
    work: states.map((state, index) =>
      importRun({ id: testId('a', index + 1), batch_id: testId('b', index + 1), state }),
    ),
    active_sessions: [],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
    batch_steps: [],
  })

type Steps = HeaderWorkDto['batch_steps'][number]['steps']

const noJobs = {
  jobs: 0,
  ready: 0,
  running: 0,
  waiting: 0,
  queued: 0,
  questions: 0,
  failed: 0,
  ready_lots: 0,
}

/**
 * A read counting the open batch's jobs at each step. The server lists those jobs too
 * (`processingHeaderWork`), but a counted batch's pill takes its words from the counts.
 */
const counted = (steps: Partial<Steps>): HeaderWorkDto =>
  headerRead({
    ...read(),
    batch_steps: [
      {
        batch_id: batch,
        paused: false,
        lots: 1,
        steps: {
          examine: noJobs,
          research: noJobs,
          images: noJobs,
          ...steps,
        },
        match_work: settledMatchWork,
      },
    ],
  })

/** Renders the pill over the read that supplied its data, as the header's own query does. */
async function show(props: Partial<ComponentProps<typeof ActivityIndicator>> = {}) {
  const onOpenChange = vi.fn()
  const shown = { data: read(), ...props }
  const cache = createServerQueryClient()
  const queryKey = serverQueryKey(fixtureScope, 'header-work', shown.batchId ?? 'all')
  freshReads(cache).attach()
  if (shown.data) {
    await cache.fetchQuery({
      queryKey,
      queryFn: freshReads(cache).track(queryKey, async () => shown.data),
    })
  }
  const { container } = render(
    <ActivityIndicator
      unavailable={false}
      now={NOW}
      open={false}
      onOpenChange={onOpenChange}
      {...shown}
    />,
    { cache },
  )

  /** The word a phone shows in place of the headline. */
  const short = () => container.querySelector('[data-short]')?.getAttribute('data-short')

  return { container, onOpenChange, short }
}

const steps = (container: HTMLElement) => container.querySelectorAll('[data-state]:not(button)')

const pill = () => screen.getByRole('button', { name: 'Workflow activity' })

test('an idle batch says so', async () => {
  const { short } = await show({ batchId: batch })
  expect(screen.getByRole('status')).toHaveTextContent('This batch · no agents working')
  expect(short()).toBe('Idle')
})

test('outside a batch the read can’t prove the app idle, so it isn’t called that', async () => {
  const { short } = await show()
  expect(screen.getByRole('status')).toHaveTextContent('Agent activity')
  expect(short()).toBe('Active')
  expect(screen.queryByText('Application-wide')).toBeNull()
})

test('before the first read a placeholder holds the word’s place', async () => {
  const { container, short } = await show({ data: undefined })
  expect(container.querySelector('[data-reading]')).toBeInTheDocument()
  expect(short()).toBeUndefined()
})

test('a failed read is unavailable, whatever it last said', async () => {
  const { short } = await show({ data: read('running'), unavailable: true })
  expect(screen.getByRole('status')).toHaveTextContent('Status unavailable')
  expect(short()).toBe('Unavailable')
})

test('an old read is stale', async () => {
  const { short } = await show({ now: Date.parse(READ_AT) + HEADER_FRESH_MS + 1 })
  expect(short()).toBe('Stale')
})

test('running work shows its steps, and describes the pill', async () => {
  const { container } = await show({ data: read('running') })
  expect(steps(container).length).toBeGreaterThan(0)
  expect(pill()).toHaveAccessibleDescription(/import/i)
  expect(screen.getByText('Application-wide')).toBeVisible()
})

test('a failure keeps its word on a phone, beside the spinner of what still runs', async () => {
  const { container, short } = await show({
    batchId: batch,
    data: counted({
      research: { ...noJobs, jobs: 1, failed: 1 },
      images: { ...noJobs, jobs: 1, running: 1 },
    }),
  })
  expect(short()).toBe('Research · 1')
  expect(pill()).toHaveAccessibleDescription(/^Research failed · 1/)
  expect(container.querySelector('[data-worded]')).toHaveAttribute('data-worded', 'true')
})

test('other jobs are counted beside the one named', async () => {
  await show({ data: read('running', 'queued', 'queued') })
  expect(pill()).toHaveAccessibleDescription(/2 more jobs/)
})

test('a phone hears each step’s state, which it can’t see named', async () => {
  await show({ data: read('running'), layout: 'phone' })
  expect(pill()).toHaveAccessibleDescription(/: \w+, /)
})

test('the condensed copy announces nothing and draws no steps', async () => {
  const { container } = await show({ data: read('running'), layout: 'condensed' })
  expect(screen.queryByRole('status')).toBeNull()
  expect(steps(container)).toHaveLength(0)
})

test('one other job is counted as one', async () => {
  await show({ data: read('running', 'queued') })
  expect(pill()).toHaveAccessibleDescription(/ 1 more job$/)
})

test('a lone job isn’t said to have others', async () => {
  await show({ data: read('running') })
  expect(pill()).not.toHaveAccessibleDescription(/more/)
})

test.each<[string, HeaderWorkDto, keyof typeof WORK_STATE]>([
  ['a failure', read('recovery_required'), 'failed'],
  [
    'a wait',
    counted({ research: { ...noJobs, jobs: 1, waiting: 1, questions: 1 } }),
    'waiting_for_you',
  ],
])('%s shows its own glyph, and no spinner', async (_case, data, state) => {
  const { container } = await show({ data, batchId: batch })
  const marks = [...container.querySelectorAll('button > [aria-hidden="true"]')]
  expect(marks.map((mark) => mark.textContent)).toContain(WORK_STATE[state].glyph)
  expect(container.querySelector('[data-worded]')).toBeNull()
})

test('running work shows a spinner in its word’s place', async () => {
  const { container } = await show({ data: read('running') })
  expect(container.querySelector('[data-worded]')).toHaveAttribute('data-worded', 'false')
})

test('the phone’s pill always carries the agents mark', async () => {
  const bar = await show()
  expect(bar.container.querySelector('[data-ai-mark]')).toBeNull()
  const phone = await show({ layout: 'phone' })
  expect(phone.container.querySelector('[data-ai-mark]')).toBeInTheDocument()
})

test('the pill opens its details', async () => {
  const { onOpenChange } = await show()
  await userEvent.click(pill())
  expect(onOpenChange).toHaveBeenCalledWith(true)
})
