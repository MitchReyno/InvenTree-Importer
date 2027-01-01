import { act, screen, waitFor } from '@testing-library/react'
import { useQuery } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import type { ConnectionStatusDto } from '@invimport/contracts'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope, render } from '#/test/render'
import { useApprovalTarget } from './approval-target'
import { useTargetNavigation } from './useTargetNavigation'

const key = serverQueryKey(fixtureScope, 'header-connection')

const connection = {
  target: {
    kind: 'owned_test',
    writes: 'owned_test',
    stock_details: true,
    navigation_url: 'http://127.0.0.1:4320/',
  },
} as unknown as ConnectionStatusDto

function Header({ read }: { read: () => Promise<ConnectionStatusDto> }) {
  const status = useQuery({ queryKey: key, queryFn: read, retry: false }).status
  return <output aria-label="Connection">{status}</output>
}

function ApprovalReader() {
  return <output aria-label="Reader">{useApprovalTarget()?.writes ?? 'unknown'}</output>
}

function NavigationReader() {
  return <output aria-label="Reader">{useTargetNavigation() ?? 'unknown'}</output>
}

test.each([
  ['the approval target', ApprovalReader],
  ['the InvenTree address', NavigationReader],
])('reading %s leaves the header able to refresh its connection', async (_name, Reader) => {
  const cache = createServerQueryClient()
  const read = vi.fn(async () => connection)
  render(
    <>
      <Header read={read} />
      <Reader />
    </>,
    { cache },
  )
  await waitFor(() => expect(screen.getByLabelText('Reader')).not.toHaveTextContent('unknown'))

  await act(() => cache.invalidateQueries({ queryKey: key }))

  expect(read).toHaveBeenCalledTimes(2)
  expect(screen.getByLabelText('Connection')).toHaveTextContent('success')
  expect(screen.getByLabelText('Reader')).not.toHaveTextContent('unknown')
})
