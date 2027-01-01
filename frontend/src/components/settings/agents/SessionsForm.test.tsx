import { within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { agentsPageCard } from '#/test/agents-page'

test('each number is changed on its own and saved with the page', async () => {
  const { card, save, server } = await agentsPageCard('Sessions', {
    session_concurrency: 7,
    lots_per_session: { research: 5, images: 2 },
  })

  const step = (name: string, button: string) =>
    within(card.getAllByRole('group', { name }).at(-1)!).getByRole('button', { name: button })

  await userEvent.click(step('Sessions at once', 'One more'))
  expect(step('Sessions at once', 'One more')).toHaveAttribute('aria-disabled', 'true')
  await userEvent.click(step('Lots per Images session', 'One fewer'))
  expect(step('Lots per Images session', 'One fewer')).toHaveAttribute('aria-disabled', 'true')
  expect(card.getAllByRole('img', { name: 'Changed, not saved' })).toHaveLength(2)
  await save()

  expect(server.sent()).toEqual([
    expect.objectContaining({
      session_concurrency: 8,
      lots_per_session: { research: 5, images: 1 },
    }),
  ])
})
