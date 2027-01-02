import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { batchActions } from '#/test/archive-batch'
import { deferred } from '#/test/deferred'
import { applied, mountFollowed, observedBatch, observedPhoto } from '#/test/followed-batch'
import { mediaClient } from '#/test/media-evidence'
import { a, batchId, installOperatorReviewTest } from '#/test/operator-review'

installOperatorReviewTest()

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
  await user.click(screen.getByRole('button', batchActions))
  const archive = await screen.findByRole('menuitem', { name: 'Archive batch' })
  expect(archive).not.toHaveAttribute('aria-disabled')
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
  expect(await dialog.findByText('Changed since you began: Packet A.')).toBeVisible()
  await apply()

  const held = (label: string) =>
    page.saved().lots.find((lot) => lot.label === label)?.evidence_observation_ids

  await waitFor(() => expect(held('Packet A · 2')).toEqual([found]))
  expect(held('Third')).toEqual([observedBatch.evidence_observations[0].id])
  expect(held('Packet A')).toEqual([])
})
