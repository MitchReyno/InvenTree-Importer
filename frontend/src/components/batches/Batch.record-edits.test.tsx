import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { partName } from '#/edits/part-text'
import { deferred } from '#/test/deferred'
import { applied, mountFollowed } from '#/test/followed-batch'
import { batchId, installOperatorReviewTest } from '#/test/operator-review'
import { pickerText, pickOption } from '#/test/picker'
import { open, partA, readBatch } from '#/test/records-stage'

installOperatorReviewTest()
afterEach(() => sessionStorage.clear())

const name = partName(partA)
const ORIGINAL = name.read(readBatch)!

const lost = () => new TypeError('Failed to fetch')

const field = () => screen.getByLabelText('Name')

const button = (label: string) => screen.getByRole('button', { name: label })

const unsaved = () => screen.queryByText(/Save or discard this record’s changes/)

/** Review › Records on Part A, with `typed` in its name. */
async function typing(typed: string) {
  const page = mountFollowed('review/records', { ...readBatch, id: batchId })
  const user = userEvent.setup()
  await open(user, /^Parts/, ORIGINAL)
  await user.clear(field())
  await user.type(field(), typed)

  /** Another client saves the name, unread until the page asks. */
  const theirs = (value: string) =>
    page.change((read) => applied(read, name.change(value, name.read(read)!, read)), partA)

  const reads = async () => {
    await page.readAgain('capture')
    await page.readAgain('records')
  }

  return {
    page,
    user,
    theirs,
    reads,
    savedName: () => name.read(page.saved()),
    save: () => user.click(button('Save name')),
    leave: () => user.click(screen.getByRole('button', { name: /^Companies/ })),
  }
}

test('a name is saved without a question when only other values changed meanwhile', async () => {
  const { page, save, reads, savedName } = await typing('Mine')
  page.addLotUnread()
  await reads()
  expect(field()).toBeEnabled()
  await save()
  await waitFor(() => expect(savedName()).toBe('Mine'))
  expect(screen.queryByRole('button', { name: 'Keep mine' })).toBeNull()
})

test('a name changed elsewhere is replaced only once the operator keeps theirs', async () => {
  const { user, theirs, reads, save, savedName } = await typing('Mine')
  theirs('Theirs')
  await reads()
  expect(button('Save name')).toBeDisabled()
  await user.click(button('Keep mine'))
  await save()
  await waitFor(() => expect(savedName()).toBe('Mine'))
})

test('a save over a name changed elsewhere, unread, is refused and then asked about', async () => {
  const { user, theirs, save, savedName } = await typing('Mine')
  theirs('Theirs')
  await save()
  expect(await screen.findByText(/now Theirs/)).toBeVisible()
  expect(field()).toHaveValue('Mine')
  expect(savedName()).toBe('Theirs')
  await user.click(button('Use the saved one'))
  expect(field()).toHaveValue('Theirs')
  await user.type(field(), ' too')
  expect(screen.queryByRole('button', { name: /^Load current values/ })).toBeNull()
})

test('a save whose answer was lost can be tried again, and is saved once', async () => {
  const { page, user, save, savedName } = await typing('Mine')
  page.client.edit.mockRejectedValueOnce(lost())
  await save()
  expect(await screen.findByText(/Not known whether the name was saved/)).toBeVisible()
  expect(button('Save name')).toBeDisabled()
  await user.click(button('Try again'))
  await waitFor(() => expect(savedName()).toBe('Mine'))
  const [first, second] = page.client.edit.mock.calls
  expect(second).toEqual(first)
})

test('discarding after a lost answer shows what was saved', async () => {
  const { page, user, save, leave } = await typing('Mine')
  page.client.edit.mockImplementationOnce(async (...sent) => {
    await page.edits(...sent)
    throw lost()
  })
  await save()
  await screen.findByText(/Not known whether/)
  await leave()
  await user.click(button('Discard changes'))
  await waitFor(() => expect(screen.queryByText(/Not known whether/)).toBeNull())
  expect(field()).toHaveValue('Mine')
  expect(unsaved()).toBeNull()
})

test('nothing is discarded while a lost answer can’t be read', async () => {
  const { page, user, save, leave } = await typing('Mine')
  page.client.edit.mockRejectedValueOnce(lost())
  await save()
  await screen.findByText(/Not known whether/)
  await leave()
  page.client.read.mockRejectedValueOnce(lost())
  await user.click(button('Discard changes'))
  await screen.findByText(/Couldn’t load the latest values/)
  expect(field()).toHaveValue('Mine')
  expect(screen.getByText(/Not known whether/)).toBeVisible()
})

test('discarding waits for a running save', async () => {
  const { page, user, save, leave, savedName } = await typing('Mine')
  const held = deferred<void>()
  page.client.edit.mockImplementationOnce(async (...sent) => {
    await held.promise
    return page.edits(...sent)
  })
  await save()
  await leave()
  await user.click(button('Discard changes'))
  expect(field()).toHaveValue('Mine')
  await act(async () => held.resolve())
  await waitFor(() => expect(savedName()).toBe('Mine'))
  await waitFor(() => expect(field()).toHaveValue('Mine'))
  expect(unsaved()).toBeNull()
})

test('a name another tab puts back is shown', async () => {
  const { save, reads, theirs, savedName } = await typing('Mine')
  await save()
  await waitFor(() => expect(savedName()).toBe('Mine'))
  theirs(ORIGINAL)
  await reads()
  expect(field()).toHaveValue(ORIGINAL)
})

test('leaving asks nothing once another tab has saved the same name', async () => {
  const { reads, theirs, leave } = await typing('Mine')
  theirs('Mine')
  await reads()
  await leave()
  expect(unsaved()).toBeNull()
  expect(screen.getByRole('region', { name: 'Companies' })).toBeVisible()
})

test('the notice for values that can’t be read names the edit, and drops it', async () => {
  const { page, user } = await typing('Mine')
  page.client.read.mockRejectedValue(lost())
  await page.readAgain('capture')
  const notice = await screen.findByText(/Your unsaved changes to/)
  expect(within(notice).getByText(`${ORIGINAL} · name`)).toBeVisible()
  await user.click(button('Discard my changes'))
  await waitFor(() => expect(field()).toHaveValue(ORIGINAL))
})

test('a save refused for another reason offers the current values once', async () => {
  const { page, user, save } = await typing('Mine')
  page.client.edit.mockRejectedValueOnce(new IntakeRequestError(409, 'capture_capacity'))
  await save()
  await user.click(await screen.findByRole('button', { name: /^Load current values/ }))
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: /^Load current values/ })).toBeNull(),
  )
  expect(field()).toHaveValue('Mine')
  expect(button('Save name')).toBeEnabled()
})

test('what was said of an unanswered save goes once a read shows it was saved', async () => {
  const { page, user, save, reads } = await typing('Mine')
  page.client.edit.mockImplementationOnce(async (...sent) => {
    await page.edits(...sent)
    throw lost()
  })
  await save()
  await screen.findByText(/Not known whether/)
  await pickOption(user, 'Move to category', 'Capacitors')
  await user.click(screen.getByRole('checkbox', { name: 'Drop Composition' }))
  await user.click(button('Save category'))
  expect(await screen.findByText(/An earlier save is unconfirmed/)).toBeVisible()
  await reads()
  await waitFor(() => expect(screen.queryByText(/An earlier save is unconfirmed/)).toBeNull())
  expect(screen.queryByText(/Not known whether/)).toBeNull()
  expect(pickerText('Move to category')).toBe('Capacitors')
})
