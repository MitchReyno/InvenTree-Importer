import { screen } from '@testing-library/react'
import { imageSizes } from '@invimport/contracts/media'
import { expect, test } from 'vitest'
import { validate, type InboxWorkflowDto } from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import type { InboxBatch } from './batchState'
import { ContinueCard } from './ContinueCard'

function show(workflow?: Partial<InboxWorkflowDto> | null, pending = false) {
  const full: InboxWorkflowDto | null | undefined = workflow && {
    lots: 0,
    ready: 0,
    needs_review: 0,
    blocked: 0,
    approved: 0,
    open_questions: 0,
    active_jobs: 0,
    latest_round: null,
    thumbnail: null,
    possible_duplicates: 0,
    ...workflow,
  }
  if (full) {
    validate('InboxWorkflow', full)
  }
  // The card reads only these of a listed batch.
  const batch = {
    id: H.batch,
    title: 'Bench bag',
    archived: false,
    updated_at: '2026-11-02T12:00:00.000Z',
    workflow: full,
  } as InboxBatch
  render(<ContinueCard batch={batch} enrichmentPending={pending} />)

  return screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])
}

const open = ['Open batch', batchHref(H.batch, { tab: 'capture' })]
const questions = batchHref(H.batch, { tab: 'processing', step: 'overview' })

const lots = (filter = '') => batchHref(H.batch, { tab: 'review', view: 'lots' }, filter)

const ready = batchHref(H.batch, { tab: 'changes', view: 'ready' })

test.each<[string, Partial<InboxWorkflowDto>, string[][]]>([
  ['its question', { open_questions: 1, lots: 4 }, [['Open 1 question', questions]]],
  [
    'its questions, beside the lots ready to add',
    { open_questions: 3, lots: 4, ready: 2 },
    [
      ['Open 3 questions', questions],
      ['Add 2 ready lots', ready],
    ],
  ],
  [
    'its questions, beside the one lot ready to add',
    { open_questions: 3, lots: 4, ready: 1 },
    [
      ['Open 3 questions', questions],
      ['Add 1 ready lot', ready],
    ],
  ],
  [
    'the lots still to check',
    { lots: 4, needs_review: 1 },
    [['Review 1 lot', lots('?filter=needs_review')]],
  ],
  ['its lots, once all are checked', { lots: 4, ready: 4 }, [['Review 4 lots', lots()]]],
  ['Capture, before it has lots', {}, [['Continue Capture', open[1]]]],
])('a batch picks up at %s', (_where, workflow, resume) => {
  expect(show(workflow)).toEqual([open, ...resume])
})

test('the card says what needs the operator and what is running', () => {
  show({ open_questions: 2, active_jobs: 1, lots: 4 })
  expect(screen.getByRole('region', { name: 'Bench bag' })).toHaveTextContent('2 need you')
  expect(screen.getByText('Processing')).toBeVisible()
})

test('and neither when there is nothing', () => {
  show({ lots: 4 })
  expect(screen.queryByText(/need you/)).toBeNull()
  expect(screen.queryByText('Processing')).toBeNull()
})

test('until its counts are read, the batch can only be opened', () => {
  expect(show(undefined, true)).toEqual([open])
  expect(screen.getByText(/Last activity/)).toBeVisible()
})

test('a running step says how far it has got', () => {
  const step = { jobs: 0, ready: 0, running: 0 }
  show({
    lots: 4,
    steps: {
      examine: step,
      research: { jobs: 4, ready: 1, running: 1 },
      images: step,
    },
  })
  expect(screen.getByText(/ · 1 of 4$/)).toBeVisible()
})

test('a batch that can’t be read says so and only opens', () => {
  expect(show(null, true)).toEqual([open])
  expect(screen.getByText('Can’t be read')).toBeVisible()
  expect(screen.getByText(/what it needs next isn’t known/)).toBeVisible()
  expect(screen.queryByLabelText('Batch counts')).toBeNull()
})

test('its photo opens larger', () => {
  show({
    thumbnail: {
      preview_id: H.evidence,
      label: 'Bench bag photo',
      width: 400,
      height: 300,
      sizes: imageSizes(400, 300),
    },
  })
  expect(screen.getByRole('button', { name: 'Enlarge: Bench bag photo' })).toBeVisible()
})
