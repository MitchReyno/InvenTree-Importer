import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { captureNote } from '@invimport/contracts/testing'
import { createWriteGate, type WriteGate } from '#/lifecycle/write-gate'
import { deferred } from '#/test/deferred'
import { applied, mountFollowed, observedBatch, observedPhoto } from '#/test/followed-batch'
import { mediaClient } from '#/test/media-evidence'
import { a, b, batchId, installOperatorReviewTest } from '#/test/operator-review'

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

/** A split of the first lot, which has one observation, with both quantities typed. */
async function typeSplit(start = observedBatch) {
  const page = mountFollowed(`review/lots/${a}`, start)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Split lot…' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Split lot' }))
  await user.type(dialog.getByLabelText('New lot 1 quantity'), '3')
  await user.type(dialog.getByLabelText('New lot 2 quantity'), '5')

  return {
    page,
    user,
    dialog,
    preview: () => user.click(dialog.getByRole('button', { name: 'Preview impact' })),
    apply: async () => user.click(await dialog.findByRole('button', { name: 'Apply split lot' })),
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

test('a lot whose reading was moved on its photo since a split was previewed is named as changed', async () => {
  // Already to be looked at again, so moving the reading changes nothing of the lot itself.
  const { page, preview, apply } = await typeSplit({
    ...observedBatch,
    lots: observedBatch.lots.map((lot) =>
      lot.id === a ? { ...lot, reexamine: true, operator_edited: lot.origin === 'agent' } : lot,
    ),
  })
  await preview()
  await screen.findByRole('button', { name: 'Apply split lot' })
  const [reading] = page.saved().evidence_observations
  page.change((read) =>
    applied(read, {
      kind: 'observation',
      observation_id: reading.id,
      evidence_version_id: reading.evidence_version_id,
      region: { ...reading.region, x: 25 } as typeof reading.region,
    }),
  )
  await apply()
  expect(await screen.findByText(NOT_APPLIED)).toHaveTextContent(
    'Changed since you began: Packet A.',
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

test('a split typed before another client’s change is applied after it', async () => {
  const { page, preview, apply } = await typeSplit()
  page.addLotUnread()
  await page.readAgain('manual')
  await page.readAgain('operator-review')
  await preview()
  await apply()
  await waitFor(() => expect(page.saved().lots.find(({ id }) => id === a)?.retired).toBe(true))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a split says when the review can’t be read, and keeps what is typed', async () => {
  const { page, user, dialog, preview, apply } = await typeSplit()
  vi.mocked(page.operator.read).mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await page.readAgain('operator-review')
  expect(await dialog.findByText(/review can’t be read right now/)).toBeVisible()
  expect(dialog.getByRole('button', { name: 'Preview impact' })).toBeDisabled()

  await user.click(dialog.getByRole('button', { name: 'Try now' }))
  await waitFor(() => expect(dialog.queryByText(/can’t be read/)).not.toBeInTheDocument())
  expect(dialog.getByLabelText('New lot 1 quantity')).toHaveValue('3')
  await preview()
  await apply()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

test('a merge of lots chosen in the Table says when the review can’t be read', async () => {
  const page = mountFollowed('review/lots')
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet A' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Packet B' }))
  await user.click(screen.getByRole('button', { name: /^Merge/ }))
  const dialog = within(screen.getByRole('dialog'))
  const label = dialog.getByLabelText(/label/)
  await user.clear(label)
  await user.type(label, 'Both')
  vi.mocked(page.operator.read).mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await page.readAgain('operator-review')
  expect(await dialog.findByText(/review can’t be read right now/)).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Try now' }))
  await waitFor(() => expect(dialog.getByRole('button', { name: 'Preview impact' })).toBeEnabled())
  expect(label).toHaveValue('Both')
})

test('a split opened from the Map says when the review can’t be read, and waits for it', async () => {
  const page = mountFollowed(
    'review/map',
    observedBatch,
    undefined,
    undefined,
    mediaClient(batchId, [observedPhoto]),
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Split Packet A' }))
  const dialog = within(screen.getByRole('dialog'))
  const quantity = dialog.getByLabelText('New lot 1 quantity')
  await user.clear(quantity)
  await user.type(quantity, '3')
  vi.mocked(page.operator.read).mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await page.readAgain('operator-review')
  expect(await dialog.findByText(/review can’t be read right now/)).toBeVisible()
  expect(dialog.getByRole('button', { name: 'Preview impact' })).toBeDisabled()

  await user.click(dialog.getByRole('button', { name: 'Try now' }))
  await waitFor(() => expect(dialog.getByRole('button', { name: 'Preview impact' })).toBeEnabled())
  expect(quantity).toHaveValue('3')
})

test('a move that wasn’t applied stays open to say so when the page reads the newer batch', async () => {
  const page = mountFollowed(`review/lots/${a}`)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Move to Part proposal…' }))
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  const apply = { name: 'Apply move lots to a part proposal' }
  await screen.findByRole('button', apply)
  page.addLotUnread()
  await user.click(screen.getByRole('button', apply))
  await screen.findByText(NOT_APPLIED)
  await page.readAgain('capture')
  await page.readAgain('operator-review')
  expect(screen.getByText(NOT_APPLIED)).toBeVisible()

  const before = page.saved().revision
  await user.click(screen.getByRole('button', apply))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(BigInt(page.saved().revision)).toBe(BigInt(before) + 1n)
})

test('a move that wasn’t applied stays open to say so when it can’t be previewed again', async () => {
  const page = mountFollowed(`review/lots/${a}`)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Move to Part proposal…' }))
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  const apply = await screen.findByRole('button', { name: 'Apply move lots to a part proposal' })
  page.addLotUnread()
  page.client.read.mockRejectedValueOnce(new IntakeRequestError(500, 'internal_error'))
  await user.click(apply)
  await screen.findByText(NOT_APPLIED)
  expect(apply).not.toBeInTheDocument()
  await page.readAgain('capture')
  await page.readAgain('operator-review')
  expect(screen.getByText(NOT_APPLIED)).toBeVisible()
})

test('a move refused again after it wasn’t applied stays open to say why', async () => {
  const page = mountFollowed(`review/lots/${a}`)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Move to Part proposal…' }))
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  const apply = { name: 'Apply move lots to a part proposal' }
  await screen.findByRole('button', apply)
  page.addLotUnread()
  await user.click(screen.getByRole('button', apply))
  await screen.findByText(NOT_APPLIED)
  vi.mocked(page.operator.restructure).mockRejectedValueOnce(
    new IntakeRequestError(409, 'lot_already_approved'),
  )
  await user.click(screen.getByRole('button', apply))
  const why = /already approved can’t be changed this way/
  await screen.findByText(why)
  await page.readAgain('capture')
  await page.readAgain('operator-review')
  expect(screen.getByText(why)).toBeVisible()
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

test('a move first previewed on a newer batch stays open to say what changed', async () => {
  const page = mountFollowed(`review/lots/${a}`)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Move to Part proposal…' }))
  page.change(
    (read) => ({
      ...read,
      lots: read.lots.map((lot) =>
        lot.id === a ? { ...lot, quantity: { mode: 'set' as const, value: '7' } } : lot,
      ),
    }),
    a,
  )
  await user.click(screen.getByRole('button', { name: 'Preview impact' }))
  await screen.findByText('Changed since you began: Packet A.')
  await page.readAgain('capture')
  await page.readAgain('operator-review')
  expect(screen.getByText('Changed since you began: Packet A.')).toBeVisible()
})

test('a split discarded while it is previewed again leaves nothing unsaved behind', async () => {
  const { page, user, dialog, preview, apply } = await typeSplit()
  await preview()
  await dialog.findByRole('button', { name: 'Apply split lot' })
  page.addLotUnread()
  const reread = deferred<CaptureSnapshotDto>()
  page.client.read.mockReturnValueOnce(reread.promise)
  await apply()
  await user.click(dialog.getByRole('button', { name: 'Discard restructure edits' }))
  await act(async () => reread.resolve(page.saved()))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Archive batch' })).toBeEnabled()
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

test('an observation read since a split was typed is given a new lot before it is applied', async () => {
  const { page, user, dialog, preview, apply } = await typeSplit()
  const found = 'a0000000-0000-4000-8000-000000000009'
  page.change(
    (read) => ({
      ...read,
      lots: read.lots.map((lot) =>
        lot.id === a
          ? {
              ...lot,
              evidence_observation_ids: [...lot.evidence_observation_ids, found],
              observation_set_version: '2',
            }
          : lot,
      ),
      evidence_observations: [
        ...read.evidence_observations,
        {
          ...read.evidence_observations[0],
          id: found,
          revision: read.revision,
          readings: { markings: ['NE555'] },
        },
      ],
    }),
    a,
  )
  // Without the lot first offered as its first.
  await user.click(dialog.getByRole('button', { name: 'Add another new lot' }))
  await user.type(dialog.getByLabelText('New lot 3 label'), 'Third')
  await user.type(dialog.getByLabelText('New lot 3 quantity'), '2')
  await user.click(dialog.getByRole('button', { name: 'Remove new lot 1' }))
  await user.selectOptions(dialog.getByLabelText('Observation: LM358'), 'New lot 2: Third')
  await preview()
  expect(await dialog.findByText(/observations changed since you began/)).toBeVisible()
  expect(dialog.queryByRole('button', { name: 'Apply split lot' })).not.toBeInTheDocument()
  expect(dialog.getByLabelText('New lot 1 quantity')).toHaveValue('5')

  expect(dialog.getByLabelText('Observation: LM358')).toHaveDisplayValue('New lot 2: Third')
  expect(dialog.getByLabelText('Observation: NE555')).toHaveDisplayValue('New lot 1: Packet A · 2')
  await preview()
  await apply()

  const held = (label: string) =>
    page.saved().lots.find((lot) => lot.label === label)?.evidence_observation_ids

  await waitFor(() => expect(held('Packet A · 2')).toEqual([found]))
  expect(held('Third')).toEqual([observedBatch.evidence_observations[0].id])
  expect(held('Packet A')).toEqual([])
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
