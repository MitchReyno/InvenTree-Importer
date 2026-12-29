import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { DRAFT_SUPPLIER, withNewSupplier } from '#/test/existing-part'
import { render } from '#/test/render'
import { SupplierDraftNote } from './SupplierDraftNote'

const show = (batch = withNewSupplier(), made = false) =>
  render(<SupplierDraftNote batch={batch} draftId={DRAFT_SUPPLIER.draft_id} made={made} />)
    .container

test('the batch’s new supplier is changed in Capture’s settings', () => {
  const shown = show(withNewSupplier({ also_manufacturer: true }))
  expect(shown).toHaveTextContent('Also set as a manufacturer. It has no logo.')
  expect(shown).toHaveTextContent('Change it in Capture’s batch settings.')
  expect(screen.getByRole('link', { name: 'Capture’s batch settings' })).toHaveAttribute(
    'href',
    expect.stringMatching(/\/capture$/),
  )
})

test('one a round made isn’t changed in Capture', () => {
  expect(show(withNewSupplier(), true)).toHaveTextContent(/^It has no logo\.$/)
})

test('one only Parts use says how to reach it, and one that is gone says nothing', () => {
  const batch = withNewSupplier()
  expect(show({ ...batch, settings_intent: null })).toHaveTextContent(
    'Only Parts use it. To change it, add a new supplier named “Rockby” again in Capture’s batch settings.',
  )
  expect(show({ ...batch, reference_drafts: [] })).toBeEmptyDOMElement()
})
