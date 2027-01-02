import { act } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { useBatchCommands, type BatchCommands } from '#/context'
import type { FormChange } from '#/edits/kinds'
import { deferred } from '#/test/deferred'
import { mountFollowed } from '#/test/followed-batch'
import { a, installOperatorReviewTest } from '#/test/operator-review'

const records = vi.hoisted(() => ({
  commands: undefined as BatchCommands | undefined,
  reload: undefined as (() => Promise<boolean>) | undefined,
}))

// Stands in for the record editors, which only see what a save resolves.
vi.mock('#/components/review/records/RecordsStage', () => ({
  RecordsStage: ({ reload }: { reload: () => Promise<boolean> }) => {
    records.commands = useBatchCommands()
    records.reload = reload
    return null
  },
}))

installOperatorReviewTest()
beforeEach(() => {
  records.commands = undefined
})
afterEach(() => sessionStorage.clear())

const labelled = (label: string): FormChange => ({ kind: 'lot', id: a, label })

const offline = () => new Error('offline')

const conflict = () => new IntakeRequestError(412, 'revision_conflict')

const refused = () => new IntakeRequestError(409, 'lot_retired')

async function openRecords() {
  const page = mountFollowed('review/records')
  await vi.waitFor(() => expect(records.commands).toBeDefined())

  const saves = (label: string) => act(() => records.commands!.editOrUnknown(labelled(label)))

  return { page, saves }
}

test.each([
  { name: 'lost', error: offline, outcome: null },
  { name: 'refused over a newer batch', error: conflict, outcome: false },
  { name: 'refused', error: refused, outcome: false },
])('a save whose answer is $name resolves $outcome', async ({ error, outcome }) => {
  const { page, saves } = await openRecords()
  page.client.edit.mockRejectedValueOnce(error())
  expect(await saves('Reel')).toBe(outcome)
})

test('a save held back by another unconfirmed one was not applied', async () => {
  const { page, saves } = await openRecords()
  page.client.edit.mockRejectedValueOnce(offline())
  expect(await saves('Reel')).toBeNull()
  expect(await saves('Tape')).toBe(false)
  expect(page.client.edit).toHaveBeenCalledOnce()
})

test('a save that can’t be sent was not applied', async () => {
  const { page, saves } = await openRecords()
  expect(await saves('')).toBe(false)
  expect(page.client.edit).not.toHaveBeenCalled()
})

test('a lost save stays unknown when a reload begun before it lands first', async () => {
  const { page } = await openRecords()
  const read = deferred<CaptureSnapshotDto>()
  const answer = deferred<CaptureSnapshotDto>()
  page.client.read.mockReturnValueOnce(read.promise)
  page.client.edit.mockReturnValueOnce(answer.promise)
  let reloaded: Promise<boolean> | undefined
  let saved: ReturnType<BatchCommands['editOrUnknown']> | undefined
  await act(async () => {
    reloaded = records.reload!()
  })
  await act(async () => {
    saved = records.commands!.editOrUnknown(labelled('Reel'))
  })
  await act(async () => {
    read.resolve(page.saved())
    await reloaded
  })
  await act(async () => {
    answer.reject(offline())
    await saved
  })
  expect(await saved).toBeNull()
})

test('other callers are told only that it was not confirmed', async () => {
  const { page } = await openRecords()
  page.client.edit.mockRejectedValueOnce(offline())
  expect(await act(() => records.commands!.edit(labelled('Reel')))).toBe(false)
})
