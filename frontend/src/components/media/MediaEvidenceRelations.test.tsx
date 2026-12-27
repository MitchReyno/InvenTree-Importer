import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { EditMedia } from '#/media/types'
import { photoEvidence } from '#/test/media-evidence'
import { a, batch, c, partId } from '#/test/operator-review'
import { render } from '#/test/render'
import { MediaEvidenceRelations } from './MediaEvidenceRelations'

const evidence = { ...photoEvidence(2, 'a.jpg'), linked_subject_ids: [a] }
// Batch leaves split and merged lots out before Capture sees them.
const active = { ...batch, lots: batch.lots.filter((lot) => lot.id !== c) }

function show(disabled = false) {
  const edit = vi.fn<EditMedia>()
  render(
    <MediaEvidenceRelations batch={active} evidence={evidence} disabled={disabled} edit={edit} />,
  )

  return edit
}

test('a photo can support any Part or lot, and shows those it does', async () => {
  const edit = show()
  const names = screen.getAllByRole('checkbox').map((box) => box.closest('label')!.textContent)
  expect(names).toEqual(['Shared resistor', 'Packet A', 'Packet B', 'Bag half'])
  expect(screen.getByRole('checkbox', { name: 'Packet A' })).toBeChecked()

  await userEvent.click(screen.getByRole('checkbox', { name: 'Packet A' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Shared resistor' }))
  const link = { kind: 'link', evidence_id: evidence.id }
  expect(edit.mock.calls).toEqual([
    [{ ...link, subject_id: a, linked: false }],
    [{ ...link, subject_id: partId, linked: true }],
  ])
  expect(screen.getByRole('checkbox', { name: 'Packet B' })).not.toBeChecked()
})

test('nothing can be linked while media can’t be edited', () => {
  show(true)
  expect(screen.getByRole('checkbox', { name: 'Packet A' })).toBeDisabled()
})
