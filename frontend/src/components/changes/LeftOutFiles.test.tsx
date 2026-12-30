import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { LeftOutFiles } from './LeftOutFiles'

test('the files with no room open under how many there are', async () => {
  render(<LeftOutFiles files={[{ name: '002 invoice.pdf', byte_size: '6291456' }]} />)
  await userEvent.click(screen.getByText('Left out to fit InvenTree’s upload limit · 1'))
  const list = screen.getByRole('list', { name: 'Left out to fit InvenTree’s upload limit' })
  expect(within(list).getByRole('listitem')).toHaveTextContent('002 invoice.pdf 6.0 MiB')
})

test('nothing is said when every file fits', () => {
  render(<LeftOutFiles files={[]} />)
  expect(screen.queryByText(/Left out/)).toBeNull()
})
