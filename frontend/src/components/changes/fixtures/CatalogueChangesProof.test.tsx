import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { CatalogueChangesProof } from './CatalogueChangesProof'

test('the page shows each state of a round’s catalogue records', async () => {
  render(<CatalogueChangesProof />)
  expect(await screen.findByRole('region', { name: 'Template links, 4' })).toBeVisible()
  expect(screen.getAllByRole('heading', { name: '1 lot can’t be approved yet' })).toHaveLength(2)
  expect(screen.getByRole('tree', { name: 'By category' })).toBeVisible()
  expect(screen.getByRole('region', { name: 'Round 1' })).toHaveTextContent('Look there for')
  expect(screen.getByRole('region', { name: 'Round 2' })).toHaveTextContent('template’s units')
  expect(screen.getByRole('region', { name: 'Round 3' })).toHaveTextContent('never will be')
  expect(screen.getByRole('region', { name: 'Round 4' })).toHaveTextContent('it waits for')
  expect(screen.getByRole('region', { name: 'Round 5' })).toHaveTextContent('Use stock item #7142')
  expect(screen.getByRole('region', { name: 'Round 6' })).toHaveTextContent('Keep #640 as it is')
  expect(screen.getByRole('region', { name: 'Round 7' })).toHaveTextContent('nothing was made')
})
