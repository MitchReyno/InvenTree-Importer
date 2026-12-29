import styled from 'styled-components'
import { color, space } from '#/theme/generated/tokens'
import type { ManualRunDto } from '@invimport/contracts'
import { Paragraph, DebugDetails } from '#/components/ui'
import { CommandButton } from './CommandButton'

type Attachment = NonNullable<ManualRunDto['attachments']>[number]

interface Props {
  attachment: Attachment
  /** The file's name, once the batch's files are read. */
  file?: string
  busy: boolean
  recover: () => void
}

export function AttachmentOutcome({ attachment, file, busy, recover }: Props) {
  let status = 'No attachment effect is confirmed.'
  if (attachment.certainty === 'confirmed') {
    status = `Attachment #${attachment.remote_pk} was verified against its approved bytes and stock destination.`
  } else if (attachment.certainty === 'unknown') {
    status = 'Attachment may exist. Verify its content and destination before any further decision.'
  }
  return (
    <AttachmentRow>
      <strong>
        {attachment.lot_label} · {attachment.kind} attachment
        {file && `: ${file}`}
      </strong>
      <Paragraph>{status}</Paragraph>
      {attachment.verification === 'missing_or_changed' && (
        <Paragraph role="status">
          The latest inspection found missing or changed content. Historical effects remain
          retained; this does not authorize replacement or another stock record.
        </Paragraph>
      )}
      <DebugDetails
        label="Attachment bytes"
        rows={[
          { label: 'Bytes', value: attachment.byte_size },
          { label: 'SHA-256', value: attachment.blob_sha256 },
        ]}
      />
      {attachment.recovery_action && (
        <CommandButton disabled={busy} onClick={recover}>
          {attachment.recovery_action === 'verify_attachment'
            ? `Verify original attachment: ${attachment.lot_label}`
            : `Repair original attachment: ${attachment.lot_label}`}
        </CommandButton>
      )}
    </AttachmentRow>
  )
}

const AttachmentRow = styled.div`
  display: grid;
  gap: ${space[5]};
  padding: ${space[8]} 0;
  border-top: 1px solid ${color.line};
  overflow-wrap: anywhere;
  button {
    justify-self: start;
  }
`
