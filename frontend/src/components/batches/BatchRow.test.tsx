import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { validate, type InboxWorkflowDto } from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { BatchRow } from './BatchRow'
import type { InboxBatch } from './batchState'

const step = { jobs: 0, ready: 0, running: 0 }

function show(
  workflow?: Partial<InboxWorkflowDto> | null,
  row: Partial<InboxBatch> = {},
  pending = false,
) {
  const full: InboxWorkflowDto | null | undefined = workflow && {
    lots: 2,
    ready: 0,
    needs_review: 2,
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
  // The row reads only these of a listed batch.
  const batch = {
    id: H.batch,
    title: 'Bench bag',
    archived: false,
    updated_at: '2026-11-02T12:00:00.000Z',
    workflow: full,
    ...row,
  } as InboxBatch
  render(<BatchRow batch={batch} enrichmentPending={pending} />)

  const text = (part: 'meta' | 'state') =>
    document.getElementById(`${H.batch}-${part}`)!.textContent

  return { meta: text('meta'), state: text('state') }
}

test('the whole row opens the batch, named by its title', () => {
  show({})
  expect(screen.getByRole('link', { name: 'Bench bag' })).toHaveAttribute(
    'href',
    batchHref(H.batch, { tab: 'capture' }),
  )
})

test('lots, files and duplicates are counted', () => {
  const { meta, state } = show({
    lots: 1,
    evidence: { photos: 4, documents: 1, other: 0 },
    possible_duplicates: 1,
  })
  expect(meta).toMatch(/^1 lot · /)
  expect(state).toBe('–In review4 photos · 1 document1 possible duplicate')
})

test('more than one is plural, and none is not said', () => {
  expect(show({ possible_duplicates: 2 })).toEqual({
    meta: expect.stringMatching(/^2 lots · /),
    state: '–In review2 possible duplicates',
  })
})

test('a running step says so in place of the lots', () => {
  const steps = { examine: step, research: { jobs: 5, ready: 3, running: 1 }, images: step }
  const { meta } = show({ active_jobs: 1, steps }, { archived: true })
  expect(meta).toMatch(/^Archived · Research · 3 of 5 · /)
})

test('counts still being read hold their place, and ones that won’t come don’t', () => {
  show(undefined, {}, true)

  const state = () => document.getElementById(`${H.batch}-state`)!

  expect(state().childElementCount).toBe(1)
  expect(state()).toHaveTextContent('')
})

test('without counts the row says only when it changed', () => {
  const { meta, state } = show()
  expect(state).toBe('')
  expect(meta).not.toContain('lot')
  expect(document.getElementById(`${H.batch}-state`)!.childElementCount).toBe(0)
})

test('a batch that can’t be read says so, even while the list refreshes, and still opens', () => {
  const { meta, state } = show(null, {}, true)
  expect(state).toBe('×Can’t be read')
  expect(meta).not.toContain('lot')
  expect(screen.getByRole('img', { name: 'Preview unavailable' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Bench bag' })).toBeInTheDocument()
})
