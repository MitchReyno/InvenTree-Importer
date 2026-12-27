import type { ManualPartAttachmentDto } from '@invimport/contracts'
import type { FileNames } from '#/changes/file-effects'
import { PROMISES } from '#/changes/promises'
import { DebugDetails, Paragraph, Small } from '#/components/ui'
import { Field } from '#/forms'

type Props = { attachments: ManualPartAttachmentDto[]; files: FileNames }

/** The chosen files an earlier round had already sent; each file this one sends has its own row. */
export function PartAttachments({ attachments, files }: Props) {
  const reused = attachments.filter((attachment) => attachment.prior_remote_pk !== null)
  if (!reused.length) {
    return null
  }
  return (
    <>
      <Paragraph>
        <strong>Files already on their Part · {reused.length}</strong>
      </Paragraph>
      {reused.map((attachment) => (
        <Field key={attachment.artifact_key}>
          <strong>{files.get(attachment.version_id) ?? 'Selected file'}</strong>
          <Small>
            On Part {attachment.part_label} as attachment #{attachment.prior_remote_pk}.{' '}
            {PROMISES.never_again()}
          </Small>
          <DebugDetails
            label="Exact selected file and destination"
            rows={[
              { label: 'Version', value: attachment.version_id },
              { label: 'SHA-256', value: attachment.blob_sha256 },
              { label: 'Bytes', value: attachment.byte_size },
              { label: 'Media type', value: attachment.media_type },
              ...(attachment.prior_run_id
                ? [{ label: 'Original run', value: attachment.prior_run_id }]
                : []),
            ]}
          />
        </Field>
      ))}
    </>
  )
}
