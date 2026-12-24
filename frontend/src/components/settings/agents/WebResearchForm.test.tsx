import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { agentsPageCard } from '#/test/agents-page'

test('each web setting is changed on its own and saved with the page', async () => {
  const { card, save, server } = await agentsPageCard('Web research', {
    web: { public_pages: true, prefer_datasheets: false },
  })
  const pages = card.getByRole('switch', { name: 'Allow public web pages' })
  const sheets = card.getByRole('switch', { name: /^Prefer manufacturer datasheets/ })
  expect(pages).toBeChecked()
  expect(sheets).not.toBeChecked()

  await userEvent.click(pages)
  expect(card.getByRole('img', { name: 'Changed, not saved' })).toBeVisible()
  await save()
  expect(server.sent()).toEqual([
    expect.objectContaining({ web: { public_pages: false, prefer_datasheets: false } }),
  ])
})
