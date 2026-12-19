import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { render } from '#/test/render'
import { AgentValueChip } from './AgentValueChip'

const known = {
  batchId: 'b',
  observations: [{ id: 'o', revision: '1', words: '500 PCS', crop: false }],
  notes: [],
}

it('lists the shown value and each other value once, with who gave it and its sources', async () => {
  render(
    <AgentValueChip
      known={known}
      field="Quantity"
      value="500"
      step="examine"
      confidence="medium"
      sources={{
        count: 1,
        kinds: [{ kind: 'observation', count: 1 }],
        entries: [{ kind: 'observation', evidence_observation_id: 'o', revision: '1' }],
        conflict: true,
        conflicting: 2,
        others: [
          {
            value: '50',
            from: [
              {
                step: 'examine',
                proposal_id: 'p',
                alternative: true,
                confidence: 'low',
                sources: [],
              },
            ],
          },
        ],
      }}
    />,
  )
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Quantity: Medium confidence, sources conflict, 2 different values. Show details.',
    }),
  )

  const details = await screen.findByRole('dialog', { name: 'Quantity: confidence and sources' })
  expect(
    within(details)
      .getAllByRole('heading')
      .map((heading) => heading.textContent),
  ).toEqual(['500 · shown, from Examine', '50 · from Examine’s alternative'])
  expect(within(details).getByText('500 PCS')).toBeVisible()
})
