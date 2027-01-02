import type { ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { CategoryMappingsDto } from '@invimport/contracts'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { id } from '#/test/records-stage'
import { fixtureScope } from '#/test/render'
import type { CatalogueClient } from './types'
import { useCategoryMappings } from './useCategoryMappings'

const answer: CategoryMappingsDto = {
  target_context_id: fixtureScope.targetContextId,
  category_pk: '81',
  mappings: [{ pk: '501', template_pk: '401' }],
}

function read(given: CategoryMappingsDto, wanted = true) {
  const categoryMappings = vi.fn(async () => given)
  const client = { categoryMappings } as unknown as CatalogueClient
  const queries = createServerQueryClient()

  const wrapper = ({ children }: { children: ReactNode }) => (
    <ServerStateProvider scope={fixtureScope} client={queries}>
      {children}
    </ServerStateProvider>
  )

  const { result } = renderHook(() => useCategoryMappings(client, id(1), '81', wanted), { wrapper })
  return { result, categoryMappings }
}

test('a category’s mappings are read, and read again once they are forgotten', async () => {
  const { result, categoryMappings } = read(answer)
  expect(result.current).toMatchObject({ mappings: null, unavailable: false })
  await waitFor(() => expect(result.current.mappings).toEqual(answer.mappings))
  result.current.forget()
  await waitFor(() => expect(categoryMappings).toHaveBeenCalledTimes(2))
})

test('nothing is read until it is wanted', () => {
  const { result, categoryMappings } = read(answer, false)
  expect(categoryMappings).not.toHaveBeenCalled()
  expect(result.current).toMatchObject({ mappings: null, unavailable: false })
})

test.each([
  ['another InvenTree', { target_context_id: id(77) }],
  ['another category', { category_pk: '82' }],
])('an answer from %s is unavailable, not the category’s', async (_name, other) => {
  const { result } = read({ ...answer, ...other })
  await waitFor(() => expect(result.current.unavailable).toBe(true))
  expect(result.current.mappings).toBeNull()
})
