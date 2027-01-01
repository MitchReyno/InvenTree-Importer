import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { captureNote } from '@invimport/contracts/testing'
import { createWriteGate, type WriteGate } from '#/lifecycle/write-gate'
import { deferred } from '#/test/deferred'
import { mountFollowed } from '#/test/followed-batch'
import { a, b, installOperatorReviewTest } from '#/test/operator-review'

installOperatorReviewTest()

/** Two lots selected in the Table, with a quantity typed for both. */
async function typeBulk(gate?: WriteGate) {
  const page = mountFollowed('review/lots', undefined, undefined, gate)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet A' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet B' }))
  await user.selectOptions(screen.getByLabelText('Quantity'), 'set')
  await user.type(screen.getByLabelText('Exact pieces for every selected lot'), '12')

  return {
    page,
    user,
    preview: () => user.click(screen.getByRole('button', { name: 'Preview bulk edit' })),
    apply: async () => user.click(await screen.findByRole('button', { name: 'Apply to 2 lots' })),
    quantities: () =>
      page
        .saved()
        .lots.filter(({ id }) => id === a || id === b)
        .map(({ quantity }) => (quantity.mode === 'set' ? quantity.value : quantity.mode)),
  }
}

const NOT_APPLIED = /The batch changed, so nothing was applied/

test('a bulk edit typed before another client’s change is previewed and applied after it', async () => {
  const { page, preview, apply, quantities } = await typeBulk()
  page.addLotUnread()
  await page.readAgain('manual')
  await page.readAgain('operator-review')
  await preview()
  await apply()
  await waitFor(() => expect(quantities()).toEqual(['12', '12']))
})

test('a batch that moves on after a preview shows what the change does now before it is applied', async () => {
  const { page, preview, apply, quantities } = await typeBulk()
  const before = quantities()
  await preview()
  await screen.findByRole('button', { name: 'Apply to 2 lots' })
  page.change(
    (read) => ({
      ...read,
      lots: read.lots.map((lot) =>
        lot.id === b ? { ...lot, quantity: { mode: 'set' as const, value: '7' } } : lot,
      ),
    }),
    b,
  )
  await apply()
  const note = await screen.findByText(NOT_APPLIED)
  expect(note).toHaveTextContent('Changed since you began: Packet B.')
  expect(quantities()).toEqual([before[0], '7'])

  await apply()
  await waitFor(() => expect(quantities()).toEqual(['12', '12']))
})

test('a lot given a note since a change was previewed is named as changed', async () => {
  const { page, preview, apply } = await typeBulk()
  await preview()
  await screen.findByRole('button', { name: 'Apply to 2 lots' })
  // A note raises the batch's revision, not its lot's (`capture/capture.service.ts`).
  page.change((read) => {
    const note = { subject_id: b, actor_id: read.actor_id, created_at: read.updated_at }
    return { ...read, notes: [...read.notes, captureNote(note)] }
  })
  await apply()
  expect(await screen.findByText(NOT_APPLIED)).toHaveTextContent(
    'Changed since you began: Packet B.',
  )
})

test('a bulk edit discarded while it is previewed asks for no newer batch', async () => {
  const { page, user, preview } = await typeBulk()
  const answer = deferred<never>()
  vi.mocked(page.operator.bulkEdit).mockReturnValueOnce(answer.promise)
  await preview()
  await user.click(screen.getByRole('button', { name: 'Discard bulk edits' }))
  page.addLotUnread()
  const reads = page.client.read.mock.calls.length
  await act(async () => answer.reject(new IntakeRequestError(412, 'revision_conflict')))
  expect(page.client.read).toHaveBeenCalledTimes(reads)
  expect(screen.getByLabelText('Quantity')).toBeEnabled()
})

test('a bulk edit discarded while a newer batch is read leaves the next one to itself', async () => {
  const { page, user, preview, apply, quantities } = await typeBulk()
  const reread = deferred<CaptureSnapshotDto>()
  page.addLotUnread()
  page.client.read.mockReturnValueOnce(reread.promise)
  await preview()
  await user.click(screen.getByRole('button', { name: 'Discard bulk edits' }))
  await user.selectOptions(screen.getByLabelText('Quantity'), 'set')
  await user.type(screen.getByLabelText('Exact pieces for every selected lot'), '9')

  const answer = deferred<void>()
  const send = vi.mocked(page.operator.bulkEdit).getMockImplementation()!
  vi.mocked(page.operator.bulkEdit).mockImplementationOnce(async (...sent) => {
    await answer.promise
    return send(...sent)
  })
  await preview()
  await act(async () => reread.resolve(page.saved()))
  expect(screen.getByLabelText('Quantity')).toBeDisabled()
  await act(async () => answer.resolve())
  await apply()
  await waitFor(() => expect(quantities()).toEqual(['9', '9']))
})

type Page = Awaited<ReturnType<typeof typeBulk>>['page']

/** An approval shows as an issue of its lot (`manualWorkspace` in `review/manual.service.ts`). */
function approves(page: Page, id: string) {
  const read = vi.mocked(page.manual.workspace).getMockImplementation()!
  const code = 'original_contribution_already_approved'
  const issues = [{ code, message: 'Already approved.', lot_id: id, run_id: null }]
  vi.mocked(page.manual.workspace).mockImplementation(async (...asked) => {
    const workspace = await read(...asked)
    const lots = workspace.lots.map((lot) => (lot.lot_id === id ? { ...lot, issues } : lot))
    return { ...workspace, lots }
  })
  page.addLotUnread()
}

test.each([
  ['approved', approves],
  ['split', (page: Page, id: string) => page.splits(id)],
])('a lot %s while a bulk edit is typed takes no part in it', async (_, settle) => {
  const { page, user, preview, quantities } = await typeBulk()
  const [, before] = quantities()

  const box = (name: string) => screen.getByRole('checkbox', { name })

  settle(page, b)
  await page.readAgain('manual')
  await waitFor(() => expect(box('Select Packet B')).toBeDisabled())

  const all = screen.getByRole('checkbox', { name: /all/i })
  await user.click(all)
  expect(all).toBeChecked()
  await user.click(all)
  expect(all).not.toBeChecked()

  await user.click(box('Select Packet A'))
  await preview()
  await user.click(await screen.findByRole('button', { name: /^Apply to 1 lot/ }))
  await waitFor(() => expect(quantities()).toEqual(['12', before]))
})

test('a lot reviewed after a preview is named before the change that undoes it is applied', async () => {
  const { page, preview, apply, quantities } = await typeBulk()
  // Its earlier review no longer holds.
  page.change((read) => read, a)
  const before = quantities()
  await preview()
  await screen.findByRole('button', { name: 'Apply to 2 lots' })

  const undone = () => screen.getByText('Reviews invalidated').parentElement

  expect(undone()).not.toHaveTextContent('Packet A')
  page.marksReviewed(a)
  await apply()
  expect(await screen.findByText(NOT_APPLIED)).toBeVisible()
  expect(undone()).toHaveTextContent('Packet A')
  expect(quantities()).toEqual(before)

  await apply()
  await waitFor(() => expect(quantities()).toEqual(['12', '12']))
})

test('a bulk edit that wasn’t applied says so after the selection changes', async () => {
  const { page, user, preview, apply } = await typeBulk()
  await preview()
  await screen.findByRole('button', { name: 'Apply to 2 lots' })
  page.addLotUnread()
  const reread = deferred<CaptureSnapshotDto>()
  page.client.read.mockReturnValueOnce(reread.promise)
  await apply()
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet B' }))
  await act(async () => reread.resolve(page.saved()))
  expect(screen.getByText(NOT_APPLIED)).toBeVisible()
  expect(screen.queryByRole('button', { name: /^Apply to/ })).not.toBeInTheDocument()

  await preview()
  expect(await screen.findByRole('button', { name: 'Apply to 1 lot' })).toBeEnabled()
  expect(screen.queryByText(NOT_APPLIED)).not.toBeInTheDocument()
})

test('a change sent again after a refusal is not called unapplied once its reply is lost', async () => {
  const { page, user, preview, apply } = await typeBulk()
  const send = vi.mocked(page.operator.bulkEdit)
  const real = send.getMockImplementation()!
  await preview()
  await screen.findByRole('button', { name: 'Apply to 2 lots' })
  page.addLotUnread()
  await apply()
  await screen.findByText(NOT_APPLIED)
  expect(screen.getByText(/Nothing has been saved/)).toBeVisible()
  send.mockImplementationOnce(async (...sent) => {
    await real(...sent)
    throw new IntakeRequestError(500, 'internal_error')
  })
  await apply()
  await screen.findByRole('button', { name: 'Retry exact bulk edit' })

  const expectNoClaim = () => {
    expect(screen.queryByText(NOT_APPLIED)).not.toBeInTheDocument()
    expect(screen.queryByText(/Nothing has been saved/)).not.toBeInTheDocument()
  }

  expectNoClaim()

  await user.click(screen.getByRole('button', { name: 'Discard unconfirmed bulk edit' }))
  expectNoClaim()
  expect(screen.queryByRole('button', { name: /^Apply to/ })).not.toBeInTheDocument()
  expect(screen.getByLabelText('Exact pieces for every selected lot')).toHaveValue('12')
})

test('lots can be selected again for a bulk edit once another client has changed the batch', async () => {
  const { page, user, preview, apply, quantities } = await typeBulk()
  page.addLotUnread()
  await page.readAgain('manual')
  await page.readAgain('operator-review')
  await user.click(screen.getByRole('button', { name: /^Clear/ }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet A' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet B' }))
  await preview()
  await apply()
  await waitFor(() => expect(quantities()).toEqual(['12', '12']))
})

test('a batch that never stops changing keeps the typed change and says to try again', async () => {
  const { page, preview, quantities } = await typeBulk()
  const before = quantities()
  const send = vi.mocked(page.operator.bulkEdit)
  const real = send.getMockImplementation()!
  send.mockImplementation((...sent) => {
    page.addLotUnread()
    return real(...sent)
  })
  await preview()
  expect(await screen.findByText(/The batch keeps changing/)).toBeVisible()
  expect(screen.getByLabelText('Exact pieces for every selected lot')).toHaveValue('12')
  expect(quantities()).toEqual(before)
})

test('an applied bulk edit whose reply is lost is confirmed by its retry, on any later batch', async () => {
  const { page, user, preview, apply, quantities } = await typeBulk()
  const send = vi.mocked(page.operator.bulkEdit)
  const real = send.getMockImplementation()!
  await preview()
  await screen.findByRole('button', { name: 'Apply to 2 lots' })
  send.mockImplementationOnce(async (...sent) => {
    await real(...sent)
    throw new IntakeRequestError(500, 'internal_error')
  })
  await apply()
  page.addLotUnread()
  await user.click(await screen.findByRole('button', { name: 'Retry exact bulk edit' }))
  await waitFor(() => expect(screen.getByLabelText('Quantity')).toHaveValue('keep'))
  expect(quantities()).toEqual(['12', '12'])
  expect(screen.queryByText(NOT_APPLIED)).not.toBeInTheDocument()
})

test('a change is not previewed again by itself once access has lapsed', async () => {
  const gate = createWriteGate()
  const { page, preview, apply } = await typeBulk(gate)
  await preview()
  await screen.findByRole('button', { name: 'Apply to 2 lots' })
  page.addLotUnread()
  page.client.read.mockImplementationOnce(async () => {
    gate.setAccess(false)
    gate.setAccess(true)
    return page.saved()
  })
  const sent = vi.mocked(page.operator.bulkEdit).mock.calls.length
  await apply()
  const said = await screen.findByText(NOT_APPLIED)
  expect(said).toHaveTextContent('can’t confirm your access')
  // The apply itself, and nothing after it.
  expect(page.operator.bulkEdit).toHaveBeenCalledTimes(sent + 1)

  await preview()
  expect(await screen.findByRole('button', { name: 'Apply to 2 lots' })).toBeEnabled()
})
