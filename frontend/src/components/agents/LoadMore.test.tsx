import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { LoadMore, type MoreSessions } from './LoadMore'

function show(state: Partial<MoreSessions>) {
  const more = {
    canLoadMore: false,
    loadingMore: false,
    moreFailed: false,
    loadMore: vi.fn(),
    retryMore: vi.fn(),
    ...state,
  }
  const { container } = render(<LoadMore more={more} />)

  return { container, more, press: () => userEvent.click(screen.getByRole('button')) }
}

test('a list with more pages reads the next one', async () => {
  const { more, press } = show({ canLoadMore: true })
  expect(screen.getByRole('button', { name: 'Load more' })).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
  await press()

  expect(more.loadMore).toHaveBeenCalledTimes(1)
  expect(more.retryMore).not.toHaveBeenCalled()
})

test('a page that failed is read again, not skipped', async () => {
  const { more, press } = show({ canLoadMore: true, moreFailed: true })
  expect(screen.getByRole('alert')).toHaveTextContent('More sessions couldn’t be read')
  expect(screen.getByRole('button', { name: 'Try loading more again' })).toBeVisible()
  await press()

  expect(more.retryMore).toHaveBeenCalledTimes(1)
  expect(more.loadMore).not.toHaveBeenCalled()
})

test('a page under way is not asked for twice', async () => {
  const { more, press } = show({ loadingMore: true })
  await press()
  expect(more.loadMore).not.toHaveBeenCalled()
})

test('the button stays once every page is in, but never shows for a single page', async () => {
  const { more, press } = show({ loadedMore: true })
  expect(screen.getByText('Every session is loaded.')).toBeInTheDocument()
  await press()
  expect(more.loadMore).not.toHaveBeenCalled()

  expect(show({}).container).toBeEmptyDOMElement()
})
