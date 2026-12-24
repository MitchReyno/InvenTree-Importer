import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { LotFlagDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { flagsClient, problemFlag, suggestionFlag } from '#/test/lot-flags'
import { a, b, batchId, installOperatorReviewTest, renderReview } from '#/test/operator-review'

installOperatorReviewTest()

const problem = problemFlag(a)

const openLot = (lot: string, settle = '') =>
  history.replaceState(null, '', `#${batchId}/review/lots/${lot}${settle}`)

const question = {
  id: 'c0000000-0000-4000-8000-0000000000c1',
  job_id: 'c0000000-0000-4000-8000-0000000000c2',
  attempt_id: 'c0000000-0000-4000-8000-0000000000c3',
  input_sha256: 'c'.repeat(64),
  revision: '1',
  state: 'open',
  subject_id: a,
  schema_version: 'bench-intake-question/2',
  fields: ['identity'],
  reason: 'Torn label.',
  steps: [
    {
      id: 'package',
      prompt: 'Which package is it?',
      assumption: '0603, as the reel says.',
      answer: { kind: 'text' },
    },
  ],
}

function show(flags: LotFlagDto[], questions: object[] = []) {
  const { client, held, processing } = flagsClient(batchId, flags)
  client.read.mockResolvedValue({
    batch_id: batchId,
    capture_revision: '12',
    jobs: questions.length
      ? [{ id: question.job_id, stage: 'research', subject_id: a, proposals: [], questions }]
      : [],
  } as unknown as ProcessingSnapshotDto)
  return { client, held, ...renderReview({ processing }) }
}

const follow = (hash: string) =>
  act(async () => {
    location.hash = hash
    await vi.waitFor(() => expect(location.hash).toBe(hash))
  })

const flagged = () => screen.findByRole('region', { name: 'Flagged by agents' })

test('a lot’s flags show with its decision, and follow the lot being shown', async () => {
  openLot(a)
  const user = userEvent.setup()
  show([problem, suggestionFlag(b)])
  expect(within(await flagged()).getByText(problem.text)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Show Packet B' }))
  expect(within(await flagged()).queryByText(problem.text)).toBeNull()
  expect(within(await flagged()).getByRole('button', { name: 'Dismiss' })).toBeVisible()
})

test('a typed reason guards the lot, so moving on does not drop it', async () => {
  openLot(a)
  const user = userEvent.setup()
  const { onDirtyChange } = show([problem])
  await user.click(within(await flagged()).getByRole('button', { name: 'Resolve' }))
  await user.type(screen.getByRole('textbox', { name: 'How did you settle it?' }), 'Checked')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await user.click(screen.getByRole('button', { name: 'Show Packet B' }))
  expect(screen.getByText(/Save or explicitly discard local edits/)).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'How did you settle it?' })).toHaveValue('Checked')
})

test('a question that holds the lot says it can’t be approved until it is answered', async () => {
  openLot(a)
  show([], [{ ...question, blocks_approval: true }])
  const line = await screen.findByRole('group', { name: 'This lot: Holds approval' })
  expect(within(line).getByText('Which package is it?')).toBeVisible()
  expect(
    screen.getByText('This lot can’t be approved until you answer the Research agent’s question.'),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'Answer here' })).toBeVisible()
})

test('a question asked on an assumption holds nothing', async () => {
  openLot(a)
  show([], [question])
  expect(await screen.findByText(/has an open question about this lot/)).toBeVisible()
  expect(screen.queryByText(/can’t be approved until/)).toBeNull()
})

test('a link to a lot’s problem opens that lot at it, from another lot', async () => {
  openLot(a)
  show([problemFlag(b)])
  await screen.findByRole('checkbox', { name: 'Select Packet A' })

  await follow(`#${batchId}/review/lots/${b}?settle=problem`)

  await waitFor(() =>
    expect(screen.getByRole('region', { name: 'Flagged by agents' })).toHaveFocus(),
  )
  // The link is spent, so nothing takes focus again and the same link works a second time.
  await waitFor(() => expect(location.hash).toBe(`#${batchId}/review/lots/${b}`))
})

test('a link to the question that holds a lot opens the lot at it', async () => {
  openLot(a, '?settle=question')
  show([problem], [{ ...question, blocks_approval: true }])
  const line = await screen.findByRole('group', { name: 'This lot: Holds approval' })
  await waitFor(() => expect(line.parentElement).toHaveFocus())
})

test('a link to a question answered meanwhile takes no focus later', async () => {
  openLot(a, '?settle=question')
  show([])
  await waitFor(() => expect(location.hash).toBe(`#${batchId}/review/lots/${a}`))
})

test('a link to another lot opens it, unless something is unsaved', async () => {
  openLot(a)
  const user = userEvent.setup()
  show([problem])
  await user.click(within(await flagged()).getByRole('button', { name: 'Resolve' }))
  await user.type(screen.getByRole('textbox', { name: 'How did you settle it?' }), 'Checked')
  await follow(`#${batchId}/review/lots/${b}`)
  expect(screen.getByRole('textbox', { name: 'How did you settle it?' })).toHaveValue('Checked')
})
