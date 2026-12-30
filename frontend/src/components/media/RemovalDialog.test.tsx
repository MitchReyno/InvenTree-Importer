import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { validate, type MediaEvidenceDto, type MediaRemovalImpactDto } from '@invimport/contracts'
import type { MediaClient } from '#/media/types'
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
      sent={false}
      waitReason={null}
      onConfirm={onConfirm}
      onClose={onClose}
      returnFocus={() => null}
      {...props}
    />,
  )

  return { read, onConfirm, onClose }
}

const button = (name: string) => screen.getByRole('button', { name })

const listed = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) => item.textContent)

test('one file is deleted on what the snapshot already says of it', async () => {
  const { read, onConfirm } = show([
    file(1, {
      lot_ids: [a, b],
      sole_evidence_lot_ids: [b],
      selected_attachment_of: [
        { subject_id: part.id, destination: 'part_attachment' },
        { subject_id: a, destination: 'lot_attachment' },
      ],
    }),
  ])
  expect(screen.getByRole('dialog', { name: 'Delete File 1?' })).toBeVisible()
  expect(listed('Lots that use it')).toEqual(['Packet A', 'Packet B'])
  expect(screen.getByText(/^Packet B will have no supporting evidence\./)).toHaveTextContent(
    'supports it, a warning you can dismiss; the lot isn’t left out.',
  )
  expect(listed('Attachment choices it clears')).toEqual([
    'Shared resistor · Part attachment',
    'Packet A · Lot attachment',
  ])
  await userEvent.click(button('Delete file'))
  expect(onConfirm).toHaveBeenCalledOnce()
  expect(read).not.toHaveBeenCalled()
})

test('a file no lot uses says so, with nothing else to warn of', () => {
  show([file(1)])
  expect(screen.getByText('No lot uses it.')).toBeVisible()
  expect(screen.queryByText(/no supporting evidence/)).toBeNull()
  expect(screen.queryByRole('list')).toBeNull()
  expect(screen.getByText(/You can restore it from Deleted files\./)).toHaveTextContent(
    /^It leaves the batch and what agents read\. /,
  )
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
  expect(await screen.findByText('No lot uses them.')).toBeVisible()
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
  expect(await screen.findByText('No lot uses them.')).toBeVisible()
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

test('a delete that must wait says why', () => {
  show([file(1)], undefined, { waitReason: 'Reading the media again…' })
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
