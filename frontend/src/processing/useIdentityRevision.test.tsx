import { screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope, render } from '#/test/render'
import type { ProcessingClient } from './types'
import { useIdentityRevision } from './useIdentityRevision'

function Revision({ lotId }: { lotId?: string }) {
  return <output>{useIdentityRevision('batch', lotId) ?? 'unknown'}</output>
}

const matchClient = () => {
  const match = vi.fn(async () => ({ lots: [{ lot_id: 'lot', identity_revision: '4' }] }))
  return { match } as unknown as ProcessingClient
}

it('reads the lot’s revision from the Match read, under the key live updates refresh', async () => {
  const cache = createServerQueryClient()
  render(<Revision lotId="lot" />, { clients: { processing: matchClient() }, cache })
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('4'))
  const key = serverQueryKey(fixtureScope, 'processing', 'batch')
  expect(cache.getQueriesData({ queryKey: key })).toHaveLength(1)
})

it('reads nothing with no lot to ask about, or where the server has no Match', () => {
  const processing = matchClient()
  render(<Revision />, { clients: { processing } })
  expect(screen.getByRole('status')).toHaveTextContent('unknown')
  expect(processing.match).not.toHaveBeenCalled()
  render(<Revision lotId="lot" />)
  expect(screen.getAllByRole('status')[1]).toHaveTextContent('unknown')
})
