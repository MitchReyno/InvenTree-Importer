import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { PROVENANCE_LABELS, type Provenance } from '#/operator/review-model'
import { render } from '#/test/render'
import { ProvenanceChip } from './ProvenanceChip'

const SOURCES: Record<Provenance, string> = {
  human: 'You, Your edit',
  override: 'You, Your edit',
  inherited: `Batch default, ${PROVENANCE_LABELS.inherited}`,
  unknown: 'Unknown, Not known',
  cleared: `You, ${PROVENANCE_LABELS.cleared}`,
  unset: 'Not set, Needs a value',
  shared_part: `Shared Part, ${PROVENANCE_LABELS.shared_part}`,
  evidence_group: `Evidence group, ${PROVENANCE_LABELS.evidence_group}`,
  conflict: `Evidence groups, ${PROVENANCE_LABELS.conflict}`,
  unconfirmed: `Evidence groups, ${PROVENANCE_LABELS.unconfirmed}`,
}

test.each(Object.entries(SOURCES))('a value that is %s comes from %s', (provenance, source) => {
  render(<ProvenanceChip provenance={provenance as Provenance} field="Quantity" value="17" />)
  expect(screen.getByRole('button', { name: `Source: ${source}. Show details.` })).toBeVisible()
})

test('its details name the field, its value and why', async () => {
  render(<ProvenanceChip provenance="cleared" field="Quantity" value="None" />)
  await userEvent.click(screen.getByRole('button'))

  const details = screen.getByRole('dialog', { name: 'Quantity source' })
  expect(details).toHaveTextContent('None')
  expect(details).toHaveTextContent('You cleared this value.')
})
