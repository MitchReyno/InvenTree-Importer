import { afterEach, expect, test } from 'vitest'
import type { ManualPartAttachmentDto } from '@invimport/contracts'
import { setDebugMode } from '#/test/debug-mode'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { PartAttachments } from './PartAttachments'

afterEach(() => setDebugMode(false))

const base = {
  version_id: H.version,
  evidence_id: H.evidence,
  blob_sha256: 'a'.repeat(64),
  byte_size: '1234',
  media_type: 'application/pdf' as const,
  original_version_id: H.version,
  original_sha256: 'a'.repeat(64),
  recipe_sha256: null,
  part_subject_id: H.part,
  part_label: 'LM358N',
  destination: 'part_attachment' as const,
}
const attachments: ManualPartAttachmentDto[] = [
  {
    ...base,
    artifact_key: H.note,
    kind: 'original',
    part_id: null,
    part_operation_key: H.proposal,
    prior_run_id: null,
    prior_remote_pk: null,
  },
  {
    ...base,
    artifact_key: H.answer,
    kind: 'derived',
    version_id: H.version2,
    blob_sha256: 'c'.repeat(64),
    media_type: 'image/png',
    recipe_sha256: 'd'.repeat(64),
    part_id: '29',
    prior_run_id: H.job,
    prior_remote_pk: '7',
  },
]

test('only a file already on its Part is listed, by name; each one sent has its own row', () => {
  const files = new Map([[H.version2, 'chip.jpg · crop 1']])
  const { container } = render(<PartAttachments attachments={attachments} files={files} />)

  expect(container).toHaveTextContent(
    /^Files already on their Part · 1chip.jpg · crop 1On Part LM358N as attachment #7. It isn’t sent again.$/,
  )
  setDebugMode(true)
  expect(container.textContent.match(/Original run/g)).toHaveLength(1)
  expect(container).toHaveTextContent(H.job)
})

test('a file the batch’s files don’t name is still listed', () => {
  const { container } = render(<PartAttachments attachments={attachments} files={new Map()} />)
  expect(container).toHaveTextContent('Selected fileOn Part LM358N')
})

test('nothing is said when every file is sent, or there is none', () => {
  const sent = attachments.slice(0, 1)
  for (const given of [[], sent]) {
    const { container } = render(<PartAttachments attachments={given} files={new Map()} />)
    expect(container).toBeEmptyDOMElement()
  }
})
