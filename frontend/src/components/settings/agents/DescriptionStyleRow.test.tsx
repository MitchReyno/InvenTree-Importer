import { fireEvent } from '@testing-library/react'
import { expect, test } from 'vitest'
import { agentsPageCard } from '#/test/agents-page'

test('the description style is counted, and saved with the page', async () => {
  const { card, save, server } = await agentsPageCard('Descriptions and naming')
  const field = card.getByRole('textbox', { name: 'Part description style' })
  expect(card.getByText(/^0 of 500 characters\. Each description/)).toBeVisible()
  fireEvent.change(field, { target: { value: 'Value, then package' } })
  expect(card.getByText(/^19 of 500 characters/)).toBeVisible()
  await save()

  expect(server.sent()).toEqual([
    expect.objectContaining({ part_description_style: 'Value, then package' }),
  ])
})

test('one over the limit says to shorten it', async () => {
  const { card } = await agentsPageCard('Descriptions and naming')
  const field = card.getByRole('textbox', { name: 'Part description style' })
  fireEvent.change(field, { target: { value: '😀'.repeat(500) } })
  expect(field).not.toHaveAttribute('aria-invalid')

  fireEvent.change(field, { target: { value: 'a'.repeat(501) } })
  expect(field).toHaveAttribute('aria-invalid', 'true')
  expect(card.getByRole('alert')).toHaveTextContent('501 of 500 characters: shorten it to save.')
})
