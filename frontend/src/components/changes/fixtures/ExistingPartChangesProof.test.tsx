import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { ExistingPartChangesProof } from './ExistingPartChangesProof'

test('the page shows each state of a round’s changes to an existing Part', async () => {
  render(<ExistingPartChangesProof />)
  expect(
    await screen.findByRole('region', { name: 'Changes to existing records, 2' }),
  ).toBeVisible()
  expect(screen.getByRole('heading', { name: '1 lot can’t be approved yet' })).toBeVisible()
  expect(screen.getByRole('region', { name: 'Round 1' })).toHaveTextContent('Changed from “5%”')
  expect(screen.getByRole('region', { name: 'Round 2' })).toHaveTextContent('held “2%”')
  expect(screen.getByRole('region', { name: 'Round 3' })).toHaveTextContent('of Part #144')
  expect(screen.getByRole('region', { name: 'Round 4' })).toHaveTextContent('refused the new value')
  expect(screen.getByRole('region', { name: 'Round 5' })).toHaveTextContent(/You answered .+: done in InvenTree/)
  expect(screen.getByRole('region', { name: 'Round 5' })).toHaveTextContent('nothing was made')
  expect(screen.getByRole('region', { name: 'Round 6' })).toHaveTextContent('You kept #8101')
  expect(screen.getAllByText(/provenance files attached/)).toHaveLength(4)
  expect(screen.getByText(/^Also attaches up to 4 provenance files/)).toBeVisible()
})
