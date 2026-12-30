import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { sessionPageHref } from '#/navigation/batch-route'
import { render } from '#/test/render'
import { KeptOutputs } from './KeptOutputs'

const record = {
  batchId: 'b',
  lots: [
    { id: 'a', label: 'Packet A' },
    { id: 'b', label: 'Packet B' },
  ],
}

const kept = {
  proposal_id: 'kept',
  kept_from: 'earlier',
  step: 'research' as const,
  lot_id: 'a',
  job_id: 'job',
  kept_under: '4',
}

test('a patched output names its source, the revision and the fields changed', () => {
  render(<KeptOutputs {...record} outputs={[{ ...kept, patched_fields: ['name'] }]} />)
  expect(screen.getByRole('note')).toHaveTextContent(
    'Research kept some of these values from its earlier output for Packet A. Kept for revision 4 of the lot’s identity. Changed: name.',
  )
  expect(screen.getByRole('link', { name: 'its earlier output for Packet A' })).toHaveAttribute(
    'href',
    sessionPageHref('b', 'research', 'job', null),
  )
})

test('with several, each names its lot', () => {
  const other = { ...kept, proposal_id: 'other', lot_id: 'b', job_id: 'other' }
  render(<KeptOutputs {...record} outputs={[kept, other]} />)
  expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
    'its earlier output for Packet A',
    'its earlier output for Packet B',
  ])
})

test('a record with no kept output has no line', () => {
  render(<KeptOutputs {...record} outputs={undefined} />)
  expect(screen.queryByRole('note')).toBeNull()
})
