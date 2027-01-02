import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { batchActions } from '#/test/archive-batch'
import { a, b, installOperatorReviewTest, otherPart, partId } from '#/test/operator-review'
import { mountFollowed, splitBatch } from '#/test/followed-batch'

installOperatorReviewTest()

/** The first lot's Part comparison, with another existing Part chosen. */
async function choosePart() {
  // The lot split earlier keeps its Part, and is no longer one the choice reaches.
  const page = mountFollowed(`review/lots/${a}`, {
    ...splitBatch,
    lots: splitBatch.lots.map((lot) => (lot.retired ? { ...lot, part_subject_id: partId } : lot)),
    observations: [
      ...splitBatch.observations,
      {
        ...splitBatch.observations.find(({ id }) => id === otherPart)!,
        id: 'd0000000-0000-4000-8000-000000000033',
        pk: '33',
      },
    ],
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Compare matches' }))
  await user.click(screen.getByRole('radio', { name: /#31/ }))

  return {
    page,
    user,
    use: () => user.click(screen.getByRole('button', { name: /^Use #31 for/ })),
    chosen() {
      const { choice } = page.saved().parts[0]
      return choice.mode === 'set' ? choice.value.pk : choice.mode
    },
  }
}

test('a Part chosen from the comparison is saved once another client has changed the batch', async () => {
  const { page, use, chosen } = await choosePart()
  page.addLotUnread()
  await page.readAgain('manual')
  await page.readAgain('operator-review')
  await use()
  await waitFor(() => expect(chosen()).toBe('31'))
})

test('a Part chosen for lots that have changed since says so, and is saved on the next press', async () => {
  const { page, use, chosen } = await choosePart()
  page.splits(b)
  await page.readAgain('manual')
  await use()
  // The page's own message is behind the dialog.
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/The lots sharing it changed since you began/)).toBeVisible()
  expect(chosen()).toBe('29')
  await use()
  await waitFor(() => expect(chosen()).toBe('31'))
})

test('a Part choice told of a change can be discarded, and the dialog closed', async () => {
  const { page, user, use, chosen } = await choosePart()
  page.splits(b)
  await use()
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/The lots sharing it changed since you began/)).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Discard Part choice' }))
  await user.click(dialog.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(chosen()).toBe('29')
})

test('a Part comparison stays as it was shown until the choice is saved or discarded', async () => {
  const { page, user, use, chosen } = await choosePart()
  page.readsPartAgain(otherPart, '100 Ω resistor, 5%')
  page.splits(b)
  await use()
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/The lots sharing it changed since you began/)).toBeVisible()
  expect(dialog.getByRole('radio', { name: /#31/ })).toBeChecked()
  await user.click(dialog.getByRole('radio', { name: /#33/ }))
  expect(dialog.getByText(/The lots sharing it changed since you began/)).toBeVisible()
  expect(dialog.queryByText(/5%/)).not.toBeInTheDocument()
  await user.click(dialog.getByRole('radio', { name: /#31/ }))
  await use()
  await waitFor(() => expect(chosen()).toBe('31'))
  expect(page.saved().parts[0].choice).toMatchObject({ value: { observation_id: otherPart } })
})

test('a Part choice with no answer says in the dialog that it may not be saved', async () => {
  const { page, use } = await choosePart()
  page.client.edit.mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await use()
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/^Save not confirmed/)).toBeVisible()
})

test('a Part choice that others save ahead of every time is kept, and the dialog says so', async () => {
  const { page, use, chosen } = await choosePart()
  const send = page.client.edit.getMockImplementation()!
  page.client.edit.mockImplementation((...sent) => {
    page.addLotUnread()
    return send(...sent)
  })
  const opened = Number(page.saved().revision)
  await use()
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/Check it and save again/)).toBeVisible()
  // Sent once, then again on each of three newer batches.
  expect(page.client.edit.mock.calls.map(([, sent]) => Number(sent.expected_revision))).toEqual([
    opened,
    opened + 1,
    opened + 2,
    opened + 3,
  ])
  fireEvent.click(screen.getByRole('button', { ...batchActions, hidden: true }))
  const archive = { name: 'Archive batch', hidden: true }
  expect(await screen.findByRole('menuitem', archive)).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(screen.getByRole('button', { ...batchActions, hidden: true }))
  expect(chosen()).toBe('29')

  page.client.edit.mockImplementation(send)
  await use()
  await waitFor(() => expect(chosen()).toBe('31'))
})

test('a Part comparison says when the review can’t be read, and reads it again', async () => {
  const { page, user, use, chosen } = await choosePart()
  vi.mocked(page.operator.read).mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await page.readAgain('operator-review')
  const dialog = within(screen.getByRole('dialog'))
  expect(await dialog.findByText(/review can’t be read right now/)).toBeVisible()
  expect(dialog.getByRole('button', { name: /^Use #31 for/ })).toBeDisabled()

  await user.click(dialog.getByRole('button', { name: 'Try now' }))
  await waitFor(() => expect(dialog.queryByText(/can’t be read/)).not.toBeInTheDocument())
  await use()
  await waitFor(() => expect(chosen()).toBe('31'))
})
