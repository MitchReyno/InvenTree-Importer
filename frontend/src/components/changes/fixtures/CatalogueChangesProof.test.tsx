import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { CatalogueChangesProof } from './CatalogueChangesProof'

test('the page shows each state of a round’s catalogue records', async () => {
  render(<CatalogueChangesProof />)
  expect(await screen.findByRole('region', { name: 'Template links, 4' })).toBeVisible()
  expect(screen.getByRole('heading', { name: '1 lot can’t be approved yet' })).toBeVisible()
  expect(screen.getByRole('tree', { name: 'By category' })).toBeVisible()
  expect(screen.getByRole('region', { name: 'Round 1' })).toHaveTextContent('Look for it in')
  expect(screen.getByRole('region', { name: 'Round 2' })).toHaveTextContent('template’s units')
  expect(screen.getByRole('region', { name: 'Round 3' })).toHaveTextContent('never will be')
})
