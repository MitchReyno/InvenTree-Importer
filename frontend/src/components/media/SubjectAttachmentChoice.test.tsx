import { cleanup, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { validate, type MediaSnapshotDto } from '@invimport/contracts'
import { mediaId, photoEvidence, photoVersion } from '#/test/media-evidence'
import { a, batch, partId } from '#/test/operator-review'
import { pickOption, picker } from '#/test/picker'
import { render } from '#/test/render'
import { SubjectAttachmentChoice } from './SubjectAttachmentChoice'

type Attachment = MediaSnapshotDto['attachments'][number]

const ready = mediaId(0x102)
const evidence = photoEvidence(2, 'reel.jpg', {
  versions: [photoVersion(0x102, 2), photoVersion(0x103, 2, { state: 'queued', pages: [] })],
})

function show(subjectId: string, attachments: Attachment[] = [], shown = evidence) {
  const snapshot: MediaSnapshotDto = {
    batch_id: batch.id,
    revision: '1',
    evidence: [shown],
    attachments,
    groups: [],
    derivations: [],
  }
  validate('MediaSnapshot', snapshot)
  const edit = vi.fn(async () => undefined)
  const { container } = render(
    <SubjectAttachmentChoice
      batch={batch}
      subjectId={subjectId}
      snapshot={snapshot}
      disabled={false}
      edit={edit}
    />,
  )

  return { container, edit }
}

test('a lot is given a ready version, or none', async () => {
  const { container, edit } = show(a)
  expect(container).toHaveTextContent('Selected attachment: Not chosen')
  await userEvent.click(picker('Attachment for Packet A'))
  const names = screen.getAllByRole('option').map((option) => option.textContent)
  // The version still being made isn't offered.
  expect(names).toEqual(['Not chosen', 'No attachment for this lot', expect.any(String)])
  await userEvent.click(screen.getAllByRole('option')[2])
  await pickOption(userEvent.setup(), 'Attachment for Packet A', 'No attachment for this lot')

  const choice = { kind: 'select_attachment', subject_id: a, destination: 'lot_attachment' }
  expect(edit.mock.calls).toEqual([
    [{ ...choice, mode: 'selected', version_id: ready }],
    [{ ...choice, mode: 'declined', version_id: null }],
  ])
})

test('a chosen file InvenTree would refuse for its size says so', () => {
  const large = { media_type: 'application/pdf', byte_size: String(12 * 1024 * 1024) } as const
  const book = photoEvidence(2, 'book.pdf', { versions: [photoVersion(0x102, 2, large)] })
  const chosen = { id: mediaId(7), subject_id: partId, mode: 'selected' as const }
  const { container } = show(
    partId,
    [{ ...chosen, version_id: ready, destination: 'part_attachment' }],
    book,
  )
  expect(container).toHaveTextContent(
    'It is over 10 MiB, the most InvenTree takes. Cut out the pages you need in Capture, then choose them instead.',
  )
})

test('a shared Part’s attachment goes to the Part, and can be put back to not chosen', async () => {
  const { container, edit } = show(partId, [
    {
      id: mediaId(7),
      subject_id: partId,
      mode: 'declined',
      version_id: null,
      destination: 'part_attachment',
    },
  ])
  expect(container).toHaveTextContent('Selected attachment: No attachment for this Part')
  await pickOption(userEvent.setup(), 'Attachment for Shared resistor', 'Not chosen')

  expect(edit.mock.calls).toEqual([
    [
      {
        kind: 'select_attachment',
        subject_id: partId,
        mode: 'unset',
        version_id: null,
        destination: 'part_attachment',
      },
    ],
  ])
})

test('the chosen version is named', () => {
  const { container } = show(a, [
    {
      id: mediaId(7),
      subject_id: a,
      mode: 'selected',
      version_id: ready,
      destination: 'lot_attachment',
    },
  ])
  expect(container).toHaveTextContent(/Selected attachment: .*reel\.jpg/)
})

test('a subject the batch doesn’t have shows nothing', () => {
  expect(show(mediaId(9)).container).toBeEmptyDOMElement()
})

test('a document too long to preview is offered whole, and one that can’t be opened isn’t', async () => {
  const files = (state: 'limit_exceeded' | 'encrypted') =>
    photoEvidence(2, 'book.pdf', {
      versions: [photoVersion(0x102, 2, { media_type: 'application/pdf', pages: [], state })],
    })

  const { edit } = show(a, [], files('limit_exceeded'))
  await userEvent.click(picker('Attachment for Packet A'))
  await userEvent.click(screen.getAllByRole('option')[2])
  expect(edit).toHaveBeenCalledWith(expect.objectContaining({ version_id: ready }))
  cleanup()

  show(a, [], files('encrypted'))
  await userEvent.click(picker('Attachment for Packet A'))
  expect(screen.getAllByRole('option')).toHaveLength(2)
})
