import { act, fireEvent, screen } from '@testing-library/react'
import { lazy, useState, type ReactElement } from 'react'
import { expect, test, vi } from 'vitest'

import { deferred } from '#/test/deferred'
import { render } from '#/test/render'

import { RouteChunkBoundary } from './RouteChunkBoundary'

test('RouteChunkBoundary shows skeleton while chunk loads and recovers when Retry succeeds', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  try {
    let attempt = 0
    const pending = deferred<{ default: () => ReactElement }>()

    function Host() {
      const [retryCount, setRetryCount] = useState(0)
      const [routeKey, setRouteKey] = useState('settings')
      const LazyPage = lazy(() => {
        attempt += 1
        if (attempt === 1) {
          return Promise.reject(new Error('chunk_load_failed'))
        }
        return pending.promise
      })

      return (
        <div>
          <button type="button" onClick={() => setRouteKey('agents')}>
            Go agents
          </button>
          <RouteChunkBoundary
            routeKey={`${routeKey}:${retryCount}`}
            onRetry={() => setRetryCount((value) => value + 1)}
          >
            <LazyPage />
          </RouteChunkBoundary>
        </div>
      )
    }

    render(<Host />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/This page could not be loaded/)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    await act(async () => {
      pending.resolve({ default: () => <h1>Loaded destination</h1> })
      await pending.promise
    })
    expect(await screen.findByRole('heading', { name: 'Loaded destination' })).toBeVisible()
  } finally {
    consoleError.mockRestore()
  }
})
