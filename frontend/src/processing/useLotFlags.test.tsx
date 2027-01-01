import { screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { flagsClient, problemFlag } from '#/test/lot-flags'
import { fixtureScope, render } from '#/test/render'
import { useLotFlags } from './useLotFlags'

function Count() {
  const { data } = useLotFlags('batch')
  return <output>{data ? data.flags.length : 'none read'}</output>
}

it('reads the batch’s flags under its Processing key, which live updates refresh', async () => {
  const cache = createServerQueryClient()
  render(<Count />, {
    clients: { processing: flagsClient('batch', [problemFlag('lot')]).processing },
    cache,
  })
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1'))
  expect(
    cache.getQueriesData({ queryKey: serverQueryKey(fixtureScope, 'processing', 'batch') }),
  ).toHaveLength(1)
})

it('reads nothing where the server has no Processing', () => {
  render(<Count />)
  expect(screen.getByRole('status')).toHaveTextContent('none read')
})
