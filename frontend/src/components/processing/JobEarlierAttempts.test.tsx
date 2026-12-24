import { QueryClient } from '@tanstack/react-query'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { ProcessingClient } from '#/processing/types'
import { render } from '#/test/render'
import { attemptHeader, H, history } from '#/test/session-history'
import { JobEarlierAttempts } from './JobEarlierAttempts'

type Read = NonNullable<ProcessingClient['history']>

const attempts = [
  attemptHeader({ id: H.attempt, number: 1, state: 'failed', session_state: 'failed' }),
  attemptHeader({ id: H.attempt2, number: 2 }),
]

function show(read: Read, attemptId = H.attempt2 as string) {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { container } = render(
    <JobEarlierAttempts
      batchId={H.batch}
      jobId={H.job}
      count={1}
      attemptId={attemptId}
      history={read}
    />,
    { cache },
  )
  const fold = container.querySelector('details')!

  return {
    cache,
    container,
    open: () => {
      fold.open = true
      fireEvent(fold, new Event('toggle'))
    },
  }
}

test('the attempts before the card’s are read only once the fold opens', async () => {
  const read = vi.fn<Read>(async () => history([], { attempts }))
  const { container, open } = show(read)
  expect(container).toHaveTextContent('1 earlier attempt')
  expect(read).not.toHaveBeenCalled()
  open()

  await waitFor(() => expect(container).toHaveTextContent('1 earlier attempt failed'))
  expect(read.mock.calls).toEqual([[H.batch, H.job]])
  expect(container).toHaveTextContent('the cause wasn’t recorded')
})

test('a history from before the card’s attempt shows no attempts', async () => {
  const read = vi.fn<Read>(async () => history([], { attempts: [attempts[0]] }))
  const { cache, container, open } = show(read)
  open()
  await waitFor(() => expect(cache.getQueryCache().getAll()[0]?.state.status).toBe('success'))
  // The count from Processing stands, still being checked.
  expect(await screen.findByRole('status')).toBeVisible()
  expect(container).toHaveTextContent('1 earlier attempt')

  expect(container).not.toHaveTextContent('wasn’t recorded')
})

test('a history that could not be read says so', async () => {
  const { open } = show(vi.fn<Read>().mockRejectedValue(new Error('offline')))
  open()

  expect(await screen.findByRole('alert')).toBeVisible()
})
