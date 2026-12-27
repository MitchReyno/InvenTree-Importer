import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { serverState } from '#/test/server-state'
import { useTargetNavigation } from './useTargetNavigation'

const cache = createServerQueryClient()
afterEach(() => cache.clear())

it('useTargetNavigation takes the address from the header’s read, when it is safe to link', async () => {
  const { result } = renderHook(useTargetNavigation, { wrapper: serverState(cache) })

  const read = (navigation_url: string) =>
    act(() => {
      cache.setQueryData(serverQueryKey(fixtureScope, 'header-connection'), {
        target: { navigation_url },
      })
    })

  expect(result.current).toBeFalsy()
  read('https://inventree.example.test/')
  await waitFor(() => expect(result.current).toBe('https://inventree.example.test/'))
  read('javascript:alert(1)')
  await waitFor(() => expect(result.current).toBeFalsy())
})
