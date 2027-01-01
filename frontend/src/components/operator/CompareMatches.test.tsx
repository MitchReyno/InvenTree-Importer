import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { CompareMatches } from './CompareMatches'

const part = {
  id: '20000000-0000-4000-8000-000000000002',
  label: 'Shared resistor',
  revision: '1',
  choice: { mode: 'unset' as const },
}
const batch = {
  id: '10000000-0000-4000-8000-000000000001',
  parts: [part],
  lots: [],
  notes: [],
  observations: [],
  defaults: { location: { mode: 'unset' } },
} as unknown as CaptureSnapshotDto

test('with no observed Part candidates, the dialog hands over to the shared Part editor', async () => {
  const onClose = vi.fn()
  const onEditPart = vi.fn()
  render(
    <CompareMatches
      batch={batch}
      part={part}
      affectedLotIds={[]}
      disabled={false}
      edit={vi.fn()}
      problem=""
      onClose={onClose}
      onEditPart={onEditPart}
    />,
  )
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Read an existing Part in the shared Part editor' }))
  expect(onClose).toHaveBeenCalledOnce()
  expect(onEditPart).toHaveBeenCalledOnce()
})

test('discarding a choice offers each Part as it was last read', async () => {
  const user = userEvent.setup()

  const reading = (id: string, label: string) => ({
    id,
    model: 'part' as const,
    pk: '31',
    target_context_id: 'c0000000-0000-4000-8000-000000000001',
    label,
    observed_at: '2026-11-02T12:00:00.000Z',
  })

  const first = reading('d0000000-0000-4000-8000-000000000001', '1%')
  const again = reading('d0000000-0000-4000-8000-000000000002', '5%')

  const dialog = (observations: CaptureSnapshotDto['observations']) => (
    <CompareMatches
      batch={{ ...batch, observations }}
      part={part}
      affectedLotIds={[]}
      disabled={false}
      edit={vi.fn(async () => false)}
      problem="The lots sharing it changed."
      onClose={vi.fn()}
    />
  )

  const { rerender } = render(dialog([first]))
  await user.click(screen.getByRole('radio', { name: /#31/ }))
  await user.click(screen.getByRole('button', { name: /^Use #31/ }))
  expect(screen.getByText('The lots sharing it changed.')).toBeVisible()
  rerender(dialog([first, again]))
  expect(screen.getByRole('radio', { name: /1%/ })).toBeChecked()

  await user.click(screen.getByRole('button', { name: 'Discard Part choice' }))
  await user.click(screen.getByRole('radio', { name: /5%/ }))
  expect(screen.queryByText('The lots sharing it changed.')).not.toBeInTheDocument()
})
