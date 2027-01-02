import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { deferred } from '#/test/deferred'
import { installOperatorReviewTest } from '#/test/operator-review'
import { banner, instructions, lots, mountFollowed, splitBatch } from '#/test/followed-batch'

installOperatorReviewTest()
afterEach(() => sessionStorage.clear())

test('Processing takes a lot an agent adds while it is open', async () => {
  const page = mountFollowed()
  const field = await instructions()
  await waitFor(() => expect(field).toBeEnabled())
  expect((await lots(3)).length).toBeGreaterThan(0)

  await page.agentAddsLot()
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(banner()).not.toBeInTheDocument()
  expect(field).toBeEnabled()
})

test('nothing is called changed while the newer batch is still being read', async () => {
  const page = mountFollowed()
  await lots(3)
  const read = deferred<CaptureSnapshotDto>()
  page.client.read.mockReturnValueOnce(read.promise)
  await page.agentAddsLot({ waitForCapture: false })
  // Its review is here first.
  await waitFor(() => expect(page.operator.read).toHaveBeenCalledTimes(2))
  expect(page.client.read).toHaveBeenCalledTimes(2)
  expect(banner()).not.toBeInTheDocument()

  await act(async () => read.resolve(page.saved()))
  expect((await lots(4)).length).toBeGreaterThan(0)
})

test('a session drawer stays open when Processing takes a newer batch', async () => {
  const user = userEvent.setup()
  const page = mountFollowed('processing/research')
  await user.click(await screen.findByRole('button', { name: /^Open session: Research/ }))
  const drawer = screen.getByRole('dialog', { name: /^Research/ })

  await page.agentAddsLot()
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(drawer).toBeInTheDocument()
})

test('a newer batch waits for a save with no answer, which is sent again as it was', async () => {
  const user = userEvent.setup()
  const page = mountFollowed()
  const reply = deferred<CaptureSnapshotDto>()
  page.client.edit.mockReturnValueOnce(reply.promise)
  await user.click(await screen.findByRole('button', { name: 'Archive batch' }))

  await page.agentAddsLot()
  expect((await lots(4)).length).toBeGreaterThan(0)
  await act(async () => reply.reject(new Error('offline')))
  expect(await screen.findByText(/Save not confirmed/)).toBeVisible()

  page.client.edit.mockReturnValueOnce(new Promise(() => {}))
  await user.click(screen.getByRole('button', { name: 'Archive batch' }))
  const [first, again] = page.client.edit.mock.calls
  expect(again).toEqual(first)
})

test('a save whose reply lands after a newer read leaves the newer batch to follow', async () => {
  const user = userEvent.setup()
  const page = mountFollowed('processing/overview', { ...splitBatch, archived: true })
  const reply = deferred<CaptureSnapshotDto>()
  page.client.edit.mockReturnValueOnce(reply.promise)
  await user.click(await screen.findByRole('button', { name: 'Resume archived batch' }))
  const resumed = page.resumes()
  await page.agentAddsLot()

  await act(async () => reply.resolve(resumed))
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: 'Archive batch' })).toBeVisible()
  await waitFor(() => expect(banner()).not.toBeInTheDocument())
})

test('a read that recovers leaves an unconfirmed save to be sent again as it was', async () => {
  const user = userEvent.setup()
  const page = mountFollowed()
  page.client.edit.mockRejectedValueOnce(new Error('offline'))
  await user.click(await screen.findByRole('button', { name: 'Archive batch' }))
  expect(await screen.findByText(/Save not confirmed/)).toBeVisible()
  page.client.read.mockRejectedValueOnce(new Error('offline'))
  await page.readAgain('capture')
  const retry = await screen.findByRole('button', { name: 'Try now' })
  const reads = page.client.read.mock.calls.length
  page.addLotUnread()
  await user.click(retry)
  await waitFor(() => expect(page.client.read.mock.calls.length).toBeGreaterThan(reads))
  await waitFor(() => expect(retry).not.toBeInTheDocument())

  expect(screen.getByText(/Save not confirmed/)).toBeVisible()
  page.client.edit.mockReturnValueOnce(new Promise(() => {}))
  await user.click(screen.getByRole('button', { name: 'Archive batch' }))
  const [first, again] = page.client.edit.mock.calls
  expect(again).toEqual(first)
})

test('a read that recovers after a move to Processing leaves its drawer open', async () => {
  const user = userEvent.setup()
  const page = mountFollowed('review/records')
  await screen.findByRole('button', { name: 'Archive batch' })
  const read = deferred<CaptureSnapshotDto>()
  page.client.read.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(read.promise)
  await page.readAgain('capture')
  await user.click(await screen.findByRole('button', { name: 'Try now' }))

  page.show('processing/research')
  await user.click(await screen.findByRole('button', { name: /^Open session: Research/ }))
  const drawer = screen.getByRole('dialog', { name: /^Research/ })
  page.addLotUnread()
  await act(async () => read.resolve(page.saved()))
  await page.readAgain('operator-review')
  expect((await lots(4)).length).toBeGreaterThan(0)
  expect(drawer).toBeInTheDocument()
})

test('a Capture read after a save leaves the drawer open on Processing', async () => {
  const user = userEvent.setup()
  const page = mountFollowed('capture')
  const field = await screen.findByRole('textbox', { name: /instructions/i })
  await waitFor(() => expect(field).toBeEnabled())
  const read = deferred<CaptureSnapshotDto>()
  vi.mocked(page.operator.instruct).mockImplementationOnce(async () => {
    page.client.read.mockReturnValueOnce(read.promise)
    return page.instructs('Keep packets apart.')
  })
  await user.type(field, 'Keep packets apart.')
  await user.tab()
  await waitFor(() => expect(page.client.read).toHaveBeenCalledTimes(2))

  page.show('processing/research')
  await user.click(await screen.findByRole('button', { name: /^Open session: Research/ }))
  const drawer = screen.getByRole('dialog', { name: /^Research/ })
  await act(async () => read.resolve(page.saved()))
  await page.readAgain('operator-review')
  expect(drawer).toBeInTheDocument()

  page.show('processing/overview')
  expect(await instructions()).toHaveValue('Keep packets apart.')
})
