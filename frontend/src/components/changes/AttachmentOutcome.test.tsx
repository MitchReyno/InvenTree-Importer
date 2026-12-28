import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { AttachmentOutcome } from './AttachmentOutcome'

type Attachment = Parameters<typeof AttachmentOutcome>[0]['attachment']

function show(change: Partial<Attachment>, busy = false) {
  const recover = vi.fn()
  const attachment: Attachment = {
    artifact_key: H.note,
    lot_id: H.lot,
    lot_label: 'Packet A',
    version_id: H.version,
    blob_sha256: 'a'.repeat(64),
    byte_size: '1234',
    kind: 'original',
    certainty: 'none',
    remote_pk: null,
    verification: null,
    recovery_action: null,
    ...change,
  }
  const { container } = render(
    <AttachmentOutcome attachment={attachment} busy={busy} recover={recover} />,
  )

  return { container, recover }
}

test.each<[Partial<Attachment>, string]>([
  [{}, 'No attachment effect is confirmed.'],
  [
    { certainty: 'confirmed', remote_pk: '7', verification: 'matches' },
    'Attachment #7 was verified against its approved bytes',
  ],
  [{ certainty: 'unknown' }, 'Attachment may exist. Verify its content'],
])('%j says what is known', (change, words) => {
  const { container } = show(change)
  expect(container).toHaveTextContent('Packet A · original attachment')
  expect(container).toHaveTextContent(words)
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

test('its file is named once the batch’s files are read', () => {
  const attachment = { certainty: 'none', lot_label: 'Packet A', kind: 'original' } as Attachment
  const { container } = render(
    <AttachmentOutcome attachment={attachment} file="chip.jpg" busy={false} recover={vi.fn()} />,
  )
  expect(container).toHaveTextContent('Packet A · original attachment: chip.jpg')
})

test('content that has since changed says so', () => {
  show({ certainty: 'confirmed', remote_pk: '7', verification: 'missing_or_changed' })
  expect(screen.getByRole('status')).toHaveTextContent('found missing or changed content')
})

test.each([
  ['verify_attachment', 'unknown', 'Verify original attachment: Packet A'],
  ['repair_attachment', 'none', 'Repair original attachment: Packet A'],
] as const)('%s is offered by name', async (recovery_action, certainty, name) => {
  const { recover } = show({ certainty, recovery_action })
  await userEvent.click(screen.getByRole('button', { name }))
  expect(recover).toHaveBeenCalledTimes(1)
})

test('a run that is busy can’t be recovered again', () => {
  show({ certainty: 'unknown', recovery_action: 'verify_attachment' }, true)
  expect(screen.getByRole('button')).toBeDisabled()
})
