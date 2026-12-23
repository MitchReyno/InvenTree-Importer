import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import type { ProcessingClient } from './types'
import { useFieldQuestions } from './useFieldQuestions'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'

it('reads the batch’s field questions only while demanded, and again when Processing is refreshed', async () => {
  const cache = createServerQueryClient()

  const wrapper = ({ children }: { children: ReactNode }) => (
    <ServerStateProvider scope={fixtureScope} client={cache}>
      {children}
    </ServerStateProvider>
  )

  const fieldQuestions = vi
    .fn()
    .mockResolvedValueOnce({ questions: [{ lot_id: 'l1', field: 'quantity' }] })
    .mockResolvedValue({ questions: [] })
  const client = { fieldQuestions } as unknown as ProcessingClient
  const { result, rerender } = renderHook(
    ({ demanded }) => useFieldQuestions(client, 'b', demanded),
    { initialProps: { demanded: false }, wrapper },
  )
  expect(result.current).toBeUndefined()
  expect(fieldQuestions).not.toHaveBeenCalled()

  rerender({ demanded: true })
  await waitFor(() => expect(result.current).toHaveLength(1))
  expect(fieldQuestions).toHaveBeenCalledWith('b')

  // Answers, live hints and polls refresh the batch's Processing key.
  await act(() =>
    cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'processing', 'b') }),
  )
  await waitFor(() => expect(result.current).toEqual([]))
})
