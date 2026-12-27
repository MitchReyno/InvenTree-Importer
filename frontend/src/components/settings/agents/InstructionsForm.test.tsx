import { fireEvent } from '@testing-library/react'
import { expect, test } from 'vitest'
import { agentsPageCard } from '#/test/agents-page'

test('instructions for new batches are saved with the page', async () => {
  const { card, save, server } = await agentsPageCard('Instructions')
  const field = card.getByRole('textbox', { name: 'Instructions for every new batch' })
  fireEvent.change(field, { target: { value: 'Count twice.' } })
  expect(card.getByRole('img', { name: 'Changed, not saved' })).toBeVisible()
  await save()

  expect(server.sent()).toEqual([
    expect.objectContaining({ new_batch_instructions: 'Count twice.' }),
  ])
})

test('their length is counted in characters, up to what a batch can hold', async () => {
  const { card } = await agentsPageCard('Instructions')
  const field = card.getByRole('textbox', { name: 'Instructions for every new batch' })
  // An emoji is one character, though two in a string's length.
  fireEvent.change(field, { target: { value: '😀'.repeat(8192) } })
  expect(field).not.toHaveAttribute('aria-invalid')
  expect(card.queryByRole('alert')).toBeNull()

  fireEvent.change(field, { target: { value: '😀'.repeat(8193) } })
  expect(field).toHaveAttribute('aria-invalid', 'true')
  expect(field).toHaveAccessibleDescription('Up to 8,192 characters of plain text.')
})
