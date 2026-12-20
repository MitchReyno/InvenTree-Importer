import { screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { render } from '#/test/render'
import type { ExamineRecord } from '#/processing/examine-fields'
import { LotFields } from './LotFields'

const known = { batchId: 'b', observations: [], notes: [] }
const sources = { count: 0, kinds: [], entries: [], conflict: false, conflicting: 0, others: [] }

it('groups the lot’s fields, tagging a provisional record and dimming a stale one with its reason', () => {
  const records: ExamineRecord[] = [
    {
      kind: 'identity',
      proposalId: 'i',
      provisional: true,
      fields: [
        {
          key: 'maker',
          label: 'Manufacturer',
          kind: 'value',
          value: 'ST',
          confidence: 'high',
          sources,
        },
      ],
    },
    {
      kind: 'facts',
      proposalId: 'f',
      stale: 'evidence_removed',
      fields: [{ key: 'date_code', label: 'Date code', kind: 'undetermined', why: 'Worn off.' }],
    },
  ]
  render(<LotFields known={known} records={records} />)

  const identity = screen.getByRole('group', { name: 'Identity' })
  expect(within(identity).queryByText('Stale')).not.toBeInTheDocument()
  expect(within(identity).getByText('Provisional')).toBeVisible()
  expect(identity).toHaveTextContent('A question about it is open.')
  expect(
    within(identity).getByRole('button', {
      name: 'Manufacturer: High confidence, no sources. Show details.',
    }),
  ).toBeVisible()
  const facts = screen.getByRole('group', { name: 'Facts' })
  expect(within(facts).getByText('Stale')).toBeVisible()
  expect(facts).toHaveTextContent('Evidence it cited left the lot.')
  expect(within(facts).getByText('Worn off.')).toBeVisible()
})
