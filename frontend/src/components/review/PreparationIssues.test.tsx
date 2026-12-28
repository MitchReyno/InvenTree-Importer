import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { validate, type PreparationIssuePageDto } from '@invimport/contracts'
import { a, batch } from '#/test/operator-review'
import { render } from '#/test/render'
import { PreparationIssues } from './PreparationIssues'

const page = (n: number) => `c4000000-0000-4000-8000-00000000000${n}`

const GONE = '3f000000-0000-4000-8000-00000000000f'

const issue = (message: string, code = 'quantity_required', lot_id: string | null = a) => ({
  code,
  message,
  lot_id,
  run_id: null,
})

// The server fills a page with 40 before it starts another; these are cut short.
const PAGES: Record<string, PreparationIssuePageDto> = {
  [page(1)]: {
    kind: 'groups',
    groups: [
      { lot_id: null, code: 'batch_archived', count: 1, details: page(3) },
      { lot_id: a, code: 'quantity_required', count: 2, details: page(2) },
    ],
    next: page(4),
  },
  [page(2)]: { kind: 'details', issues: [issue('Set a quantity.')], next: page(5) },
  [page(3)]: {
    kind: 'details',
    issues: [issue('Resume this batch before reviewing or approving.', 'batch_archived', null)],
    next: null,
  },
  [page(4)]: {
    kind: 'groups',
    groups: [{ lot_id: GONE, code: 'lot_not_found', count: 1, details: page(6) }],
    next: null,
  },
  [page(6)]: {
    kind: 'details',
    issues: [
      issue('The selected physical lot does not belong to this batch.', 'lot_not_found', GONE),
    ],
    next: null,
  },
  [page(5)]: { kind: 'details', issues: [issue('Count it again.')], next: null },
}
Object.values(PAGES).forEach((value) => validate('PreparationIssuePage', value))

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

test('reasons are read only as they are opened, and more only when asked for', async () => {
  const read = vi.fn(async (id: string) => PAGES[id])
  render(<PreparationIssues pageId={page(1)} batch={batch} read={read} />)
  expect(screen.getByText('Loading issues…')).toBeVisible()
  const quantity = await screen.findByRole('button', { name: 'Packet A · quantity required (2)' })
  expect(read.mock.calls).toEqual([[page(1)]])

  await userEvent.click(quantity)
  expect(await screen.findByText('Set a quantity.')).toBeVisible()
  await press('Show more issues')
  expect(await screen.findByText('Count it again.')).toBeVisible()
  // Opening one reason closes the other, and pressing it again closes it.
  await press('Batch · batch archived (1)')
  expect(await screen.findByText('Resume this batch before reviewing or approving.')).toBeVisible()
  expect(screen.queryByText('Set a quantity.')).toBeNull()
  await press('Batch · batch archived (1)')
  expect(screen.queryByText('Resume this batch before reviewing or approving.')).toBeNull()

  await press('Show more reasons')
  expect(await screen.findByRole('button', { name: `${GONE} · lot not found (1)` })).toBeVisible()
  expect(screen.queryByRole('button', { name: /^Show more/ })).toBeNull()
})

test('a read that failed can be tried again', async () => {
  const read = vi.fn(async (id: string) => PAGES[id]).mockRejectedValueOnce(new Error('offline'))
  render(<PreparationIssues pageId={page(3)} batch={batch} read={read} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Retry loading issues' }))

  expect(await screen.findByText('Resume this batch before reviewing or approving.')).toBeVisible()
})
