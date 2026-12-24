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

test('each file says its Part, what it is, and whether it is uploaded', () => {
  const { container } = render(<PartAttachments attachments={attachments} />)

  expect(container).toHaveTextContent('Selected Part file attachments · 2')
  expect(container).toHaveTextContent('New shared Part output · Original retained evidence')
  expect(container).toHaveTextContent('Create a generic file attachment')
  expect(container).toHaveTextContent('Part #29 · Selected retained derivative')
  expect(container).toHaveTextContent('Reuse original attachment #7; no upload is authorized')
  setDebugMode(true)
  expect(container.textContent.match(/Original run/g)).toHaveLength(1)
  expect(container).toHaveTextContent(H.job)
})

test('a plan without files says nothing of them', () => {
  expect(render(<PartAttachments attachments={[]} />).container).toBeEmptyDOMElement()
})
