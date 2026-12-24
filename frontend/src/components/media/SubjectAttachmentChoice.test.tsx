import { screen } from '@testing-library/react'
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

function show(subjectId: string, attachments: Attachment[] = []) {
  const snapshot: MediaSnapshotDto = {
    batch_id: batch.id,
    revision: '1',
    evidence: [evidence],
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

test.each([
  [ready, /Selected attachment: .*reel\.jpg/],
  [mediaId(9), `Selected attachment: Saved version ${mediaId(9)}`],
])('the chosen version is named, or numbered when it is gone', (version_id, words) => {
  const { container } = show(a, [
    { id: mediaId(7), subject_id: a, mode: 'selected', version_id, destination: 'lot_attachment' },
  ])
  expect(container).toHaveTextContent(words)
})

test('a subject the batch doesn’t have shows nothing', () => {
  expect(show(mediaId(9)).container).toBeEmptyDOMElement()
})
