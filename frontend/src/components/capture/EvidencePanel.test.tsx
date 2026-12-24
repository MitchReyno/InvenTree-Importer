import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { Snapshot } from '#/capture/types'
import { setDebugMode } from '#/test/debug-mode'
import { a, batch } from '#/test/operator-review'
import { render } from '#/test/render'
import { EvidencePanel } from './EvidencePanel'

type Props = Parameters<typeof EvidencePanel>[0]

afterEach(() => setDebugMode(false))

const note = (n: number, text: string, subject: string | null = null) =>
  ({
    producer: 'human',
    actor_id: batch.actor_id,
    id: `f0000000-0000-4000-8000-00000000000${n}`,
    subject_id: subject,
    text,
    created_at: `2026-11-02T12:0${n}:00Z`,
  }) as Snapshot['notes'][number]

/** The panel as it is without media storage, over these notes. */
function show(notes: Snapshot['notes'] = [], props: Partial<Props> = {}) {
  const onNoteDirtyChange = vi.fn()
  render(
    <EvidencePanel
      batch={{ ...batch, notes } as Snapshot}
      frozen={false}
      onMediaDirtyChange={vi.fn()}
      onNoteDirtyChange={onNoteDirtyChange}
      {...props}
    />,
  )

  return onNoteDirtyChange
}

const panel = () => screen.getByRole('region', { name: 'Evidence' })

const file = new File(['photo'], 'bag.jpg', { type: 'image/jpeg' })
const drop = { dataTransfer: { files: [file], types: ['Files'], items: [] } }

test('the latest note shows, with the earlier ones folded', async () => {
  show([note(1, 'First look'), note(2, 'Second look'), note(3, 'Counted', a)])
  expect(within(panel()).getByText('Counted')).toBeVisible()
  expect(within(panel()).getByText('Human · Packet A')).toBeVisible()
  const earlier = screen.getByText('Earlier human notes · 2')
  expect(screen.getByText('First look')).not.toBeVisible()
  await userEvent.click(earlier)
  expect(screen.getByText('First look')).toBeVisible()
  expect(screen.getByText('Second look')).toBeVisible()
})

test('one note has nothing folded', () => {
  show([note(1, 'First look')])
  expect(screen.getByText('First look')).toBeVisible()
  expect(screen.queryByText(/^Earlier human notes/)).toBeNull()
})

test('a note is written one at a time, and guards its draft', async () => {
  const onNoteDirtyChange = show()
  const write = screen.getByRole('button', { name: /note/i })
  await userEvent.click(write)
  expect(write).toBeDisabled()
  await userEvent.type(screen.getByRole('textbox'), 'Half full')
  expect(onNoteDirtyChange).toHaveBeenLastCalledWith(true)
})

test('without media storage, dropped files are refused with the reason', async () => {
  show()
  expect(screen.queryByText(/^Files not added\./)).toBeNull()
  fireEvent.drop(panel(), drop)
  expect(await screen.findByText(/^Files not added\./)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByText(/^Files not added\./)).toBeNull()
})

test('Batch settings is given a place for its notes, and what follows the actions shows', () => {
  const notesSlot = vi.fn()
  show([], { notesSlot, afterActions: <p>3 lots</p> })
  expect(notesSlot).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLDivElement))
  expect(panel()).toContainElement(notesSlot.mock.calls[0][0])
  expect(screen.getByText('3 lots')).toBeVisible()
})

test('debug mode names the source and each lot’s contribution', () => {
  setDebugMode(true)
  show()
  expect(panel()).toHaveTextContent(batch.source_id)
  expect(panel()).toHaveTextContent(batch.lots[0].contribution_key)
})
