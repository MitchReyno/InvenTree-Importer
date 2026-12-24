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
  expect(screen.getByRole('region', { name: 'Round 3' })).toHaveTextContent('Look at Part 144')
})
