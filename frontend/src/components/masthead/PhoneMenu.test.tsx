import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { PhoneMenu } from './PhoneMenu'

function show({ announce = true, open = false } = {}) {
  const onOpenChange = vi.fn()
  render(
    <PhoneMenu
      status={{ summary: 'InvenTree status stale', tone: 'warn', short: 'Stale' }}
      server={<p>Server details</p>}
      announce={announce}
      open={open}
      onOpenChange={onOpenChange}
    />,
  )

  return onOpenChange
}

test('the button names the connection, and opens the menu', async () => {
  const onOpenChange = show()
  expect(screen.getByRole('status')).toHaveTextContent('InvenTree status stale')
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Menu, InvenTree status stale' }))
  expect(onOpenChange).toHaveBeenCalledWith(true)
})

test('a second copy announces nothing', () => {
  show({ announce: false })
  expect(screen.queryByRole('status')).toBeNull()
})

test('the menu holds the app’s pages, the server and the theme', () => {
  show({ open: true })
  const links = within(screen.getByRole('navigation', { name: 'Application' })).getAllByRole('link')
  expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Agents', '#agents'],
    ['Settings', '#settings'],
  ])
  expect(screen.getByText('Server details')).toBeVisible()
  expect(screen.getAllByRole('radio').length).toBeGreaterThan(1)
})
