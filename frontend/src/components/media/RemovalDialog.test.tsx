import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { validate, type MediaEvidenceDto, type MediaRemovalImpactDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { MediaClient } from '#/media/types'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { deferred } from '#/test/deferred'
import { photoEvidence } from '#/test/media-evidence'
import { a, b, batch } from '#/test/operator-review'
import { render } from '#/test/render'
import { RemovalDialog } from './RemovalDialog'

type Props = Parameters<typeof RemovalDialog>[0]

const [part] = batch.parts

const file = (n: number, extra: Partial<MediaEvidenceDto> = {}): MediaEvidenceDto => ({
  ...photoEvidence(n, `File ${n}`),
  ...extra,
})

const files = (count: number) => Array.from({ length: count }, (_, index) => file(index + 1))

function impactOf(
  items: MediaEvidenceDto[],
  extra: Partial<MediaRemovalImpactDto> = {},
): MediaRemovalImpactDto {
  const impact = {
    evidence_ids: items.map((item) => item.id),
    lot_ids: [],
    sole_evidence_lot_ids: [],
    cleared_image_lot_ids: [],
    selected_attachment_of: [],
    ...extra,
  }
  validate('MediaRemovalImpact', impact)

  return impact
}

function show(
  items: MediaEvidenceDto[],
  removalImpact: MediaClient['removalImpact'] = async () => impactOf(items),
  props: Partial<Props> = {},
  cache = createServerQueryClient(),
) {
  const read = vi.fn(removalImpact)
  const onConfirm = vi.fn()
  const onClose = vi.fn()
  render(
    <RemovalDialog
      batch={batch}
      client={{ removalImpact: read } as unknown as MediaClient}
      items={items}
      revision="4"
      name={(item) => item.label}
      busy={false}
      waitReason={null}
      onConfirm={onConfirm}
      onClose={onClose}
      returnFocus={() => null}
      {...props}
    />,
    { cache },
  )

  return { read, onConfirm, onClose }
}

const button = (name: string) => screen.getByRole('button', { name })

const listed = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) => item.textContent)

test('one file is deleted on what a read made since it opened says of it', async () => {
  const items = [file(1)]
  const impact = {
    lot_ids: [a, b],
    sole_evidence_lot_ids: [b],
    cleared_image_lot_ids: [],
    selected_attachment_of: [
      { subject_id: part.id, destination: 'part_attachment' as const },
      { subject_id: a, destination: 'lot_attachment' as const },
    ],
  }
  const { read, onConfirm } = show(items, async () => impactOf(items, impact))
  expect(screen.getByRole('dialog', { name: 'Delete File 1?' })).toBeVisible()
  expect(button('Delete file')).toBeDisabled()
  expect(await screen.findByRole('list', { name: 'Lots that use it' })).toBeVisible()
  expect(listed('Lots that use it')).toEqual(['Packet A', 'Packet B'])
  expect(screen.getByText(/^Packet B will have no supporting evidence\./)).toHaveTextContent(
    'supports it, a warning you can dismiss; the lot isn’t left out.',
  )
  expect(listed('Attachment choices it clears')).toEqual([
    'Shared resistor · Part attachment',
    'Packet A · Lot attachment',
  ])
  await userEvent.click(button('Delete file'))
  expect(read).toHaveBeenCalledExactlyOnceWith(batch.id, [items[0].id])
  // The delete carries what the dialog showed, and not the files it was asked about.
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith(impact)
})

test.each([
  [1, 'Lots whose confirmed images it clears', 'Restoring it doesn’t bring those images back.'],
  [2, 'Lots whose confirmed images they clear', 'Restoring them doesn’t bring those images back.'],
])('deleting %i names the lots that lose images cropped from them', async (count, name, kept) => {
  const items = files(count)
  show(items, async () => impactOf(items, { lot_ids: [a, b], cleared_image_lot_ids: [b] }))
  expect(await screen.findByRole('list', { name })).toBeVisible()
  expect(listed(name)).toEqual(['Packet B'])
  expect(screen.getByText(kept)).toBeVisible()
})

test('a file no lot uses says so, with nothing else to warn of', async () => {
  show([file(1)])
  expect(await screen.findByText('No lot is linked directly to it.')).toBeVisible()
  expect(screen.queryByText(/no supporting evidence/)).toBeNull()
  expect(screen.queryByRole('list')).toBeNull()
  expect(screen.getByText(/You can restore it from Deleted files\./)).toHaveTextContent(
    /^It leaves the batch and what agents read\. /,
  )
})

test.each([1, 2])('a live hint makes a delete of %i wait for a newer read', async (count) => {
  const items = files(count)
  const confirm = count === 1 ? 'Delete file' : 'Delete 2 files'
  const cache = createServerQueryClient()
  let answer = Promise.resolve(impactOf(items, { lot_ids: [a] }))
  const { onConfirm } = show(items, () => answer, {}, cache)
  await waitFor(() => expect(button(confirm)).toBeEnabled())

  const newer = deferred<MediaRemovalImpactDto>()
  answer = newer.promise
  // In one batch, so the press runs before the dialog shows the hint.
  act(() => {
    freshReads(cache).noteHint()
    fireEvent.click(button(confirm))
  })
  expect(onConfirm).not.toHaveBeenCalled()
  expect(button(confirm)).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent(/^\s*Checking which lots use/)

  await act(async () => newer.resolve(impactOf(items, { lot_ids: [b] })))
  await waitFor(() => expect(button(confirm)).toBeEnabled())
  expect(listed(count === 1 ? 'Lots that use it' : 'Lots that use them')).toEqual(['Packet B'])
  fireEvent.click(button(confirm))
  expect(onConfirm.mock.calls.map(([impact]) => impact.lot_ids)).toEqual([[b]])
})

test('several files wait until what they change together is read', async () => {
  const items = files(2)
  const read = deferred<MediaRemovalImpactDto>()
  const { read: asked, onConfirm } = show(items, () => read.promise)
  expect(screen.getByRole('status')).toHaveTextContent('Checking which lots use them…')
  expect(button('Delete 2 files')).toBeDisabled()
  read.resolve(impactOf(items, { lot_ids: [a, b], sole_evidence_lot_ids: [a, b] }))

  expect(
    await screen.findByText(/^Packet A and Packet B will have no supporting evidence\./),
  ).toHaveTextContent('supports them, a warning you can dismiss; the lots aren’t left out.')
  expect(asked).toHaveBeenCalledExactlyOnceWith(
    batch.id,
    items.map((item) => item.id),
  )
  expect(screen.queryByRole('status')).toBeNull()
  await userEvent.click(button('Delete 2 files'))
  expect(onConfirm).toHaveBeenCalledOnce()
})

test('a read that fails keeps them, and can be tried again', async () => {
  const items = files(2)
  let down = true
  show(items, async () => {
    if (down) {
      throw new Error('down')
    }

    return impactOf(items)
  })
  expect(await screen.findByRole('alert', {}, { timeout: 5000 })).toHaveTextContent(
    'so they can’t be deleted yet',
  )
  expect(button('Delete 2 files')).toBeDisabled()
  down = false
  await userEvent.click(button('Check again'))
  expect(await screen.findByText('No lot is linked directly to them.')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(button('Delete 2 files')).toBeEnabled()
})

test.each([
  [4, 4, null],
  [6, 4, 'and 2 more'],
])('of %i files, %i are pictured', async (count, pictured, rest) => {
  show(files(count))
  expect(listed('Files to delete')).toHaveLength(pictured)
  expect(screen.queryByText(/^and \d+ more$/)?.textContent ?? null).toBe(rest)
  expect(await screen.findByText('No lot is linked directly to them.')).toBeVisible()
})

test.each([
  [1, 1, 'and its note goes with it'],
  [2, 0, 'They leave the batch and what agents read.'],
  [2, 1, 'and 1 note goes with them'],
  [3, 2, 'and 2 notes go with them'],
])('of %i files, %i with notes: %s', (count, noted, words) => {
  const note = { text: 'Bench bag' } as MediaEvidenceDto['note']
  show(files(count).map((item, index) => (index < noted ? { ...item, note } : item)))
  expect(screen.getByText(/from Deleted files\.$/)).toHaveTextContent(words)
})

test('a delete that must wait says why', async () => {
  show([file(1)], undefined, { waitReason: 'Reading the media again…' })
  expect(await screen.findByText('No lot is linked directly to it.')).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent('Reading the media again…')
  expect(button('Delete file')).toBeDisabled()
  expect(button('Cancel')).toBeEnabled()
})

test('while a command is sent the dialog stays', async () => {
  const { onClose } = show([file(1)], undefined, { busy: true })
  expect(button('Delete file')).toBeDisabled()
  expect(button('Cancel')).toBeDisabled()
  await userEvent.keyboard('{Escape}')
  expect(onClose).not.toHaveBeenCalled()
})

test('a read that finds the files gone while their delete is sent is not shown as a failure', async () => {
  const items = [file(1)]
  const cache = createServerQueryClient()
  let gone = false

  const removalImpact = async () => {
    if (gone) {
      throw new IntakeRequestError(409, 'media_evidence_removed')
    }
    return impactOf(items)
  }

  const { read } = show(items, removalImpact, { busy: true }, cache)
  expect(await screen.findByText('No lot is linked directly to it.')).toBeVisible()
  gone = true
  await act(async () => {
    freshReads(cache).noteHint()
    await cache.refetchQueries()
  })
  expect(read.mock.calls.length).toBeGreaterThan(1)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByText('No lot is linked directly to it.')).toBeVisible()
})

test('otherwise it closes without deleting', async () => {
  const { onClose, onConfirm } = show([file(1)])
  await userEvent.click(button('Cancel'))
  expect(onClose).toHaveBeenCalledOnce()
  expect(onConfirm).not.toHaveBeenCalled()
})

test('a file is pictured by its first page, once it has been read', () => {
  const pending = file(1)
  const [version] = pending.versions
  show([{ ...pending, versions: [{ ...version, state: 'queued', pages: [] }] }])
  expect(document.querySelector('img')).toBeNull()
  show([pending])
  expect(document.querySelector('img')).toHaveAttribute(
    'src',
    expect.stringContaining(version.pages[0].preview_id),
  )
})
