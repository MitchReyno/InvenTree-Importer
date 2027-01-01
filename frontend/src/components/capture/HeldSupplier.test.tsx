import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { emptySettingsIntent, type CaptureSnapshotDto } from '@invimport/contracts'
import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { HeldSupplier } from './HeldSupplier'

test('the saved supplier is text, with why it can’t change', () => {
  const draft_id = 'd0000000-0000-4000-8000-000000000002'
  const batch = {
    ...EMPTY_CAPTURE,
    defaults: { location: { mode: 'clear' } },
    observations: [],
    reference_drafts: [{ draft_id, kind: 'company', value: { name: 'Rockby' } }],
    settings_intent: {
      value: {
        ...emptySettingsIntent(),
        supplier: { absent: false, selection: { mode: 'draft', draft_id } },
      },
    },
  } as unknown as CaptureSnapshotDto
  render(<HeldSupplier batch={batch} />)
  expect(screen.getByText('Rockby')).toBeVisible()
  expect(screen.getByText('The batch’s purchase order is from this supplier.')).toBeVisible()
  expect(screen.queryByRole('combobox')).toBeNull()
})
