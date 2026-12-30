import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { sessionPageHref } from '#/navigation/batch-route'
import { render } from '#/test/render'
import { KeptOutputs } from './KeptOutputs'

const kept = {
  proposal_id: 'kept',
  kept_from: 'earlier',
  step: 'research' as const,
  job_id: 'job',
  kept_under: '4',
}

test('a patched output names its source, the revision and the fields changed', () => {
  render(<KeptOutputs batchId="b" outputs={[{ ...kept, patched_fields: ['name'] }]} />)
  expect(screen.getByRole('note')).toHaveTextContent(
    'Research kept these values from its earlier output after the lot’s identity changed (identity revision 4). Changed: name.',
  )
  expect(screen.getByRole('link', { name: 'its earlier output' })).toHaveAttribute(
    'href',
    sessionPageHref('b', 'research', 'job', null),
  )
})

test('a record with no kept output has no line', () => {
  render(<KeptOutputs batchId="b" outputs={undefined} />)
  expect(screen.queryByRole('note')).toBeNull()
})
