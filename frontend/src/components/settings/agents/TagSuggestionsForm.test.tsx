import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { agentsPageCard } from '#/test/agents-page'

test('Auto tags for new batches is saved with the page', async () => {
  const { card, save, server } = await agentsPageCard('Tag suggestions')
  const toggle = card.getByRole('switch', { name: 'Suggest tags for new batches' })
  expect(toggle).not.toBeChecked()
  expect(card.queryByRole('img', { name: 'Changed, not saved' })).toBeNull()

  await userEvent.click(toggle)
  expect(card.getByRole('img', { name: 'Changed, not saved' })).toBeVisible()
  await save()
  expect(server.sent()).toEqual([expect.objectContaining({ auto_tags_default: true })])
})
