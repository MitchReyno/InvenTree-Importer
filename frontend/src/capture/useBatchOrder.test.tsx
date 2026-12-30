import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { emptySettingsIntent, type ManualWorkspaceDto } from '@invimport/contracts'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { fixtureScope } from '#/test/render'
import type { Snapshot } from './types'
import { useBatchOrder } from './useBatchOrder'

const DRAFT = 'd0000000-0000-4000-8000-000000000001'

const wrapper = ({ children }: { children: ReactNode }) => (
  <ServerStateProvider scope={fixtureScope}>{children}</ServerStateProvider>
)

const batch = (enabled?: boolean) =>
  ({
    id: 'batch-1',
    settings_intent: {
      value: {
        ...emptySettingsIntent(),
        ...(enabled === undefined ? {} : { purchase_order: { draft_id: DRAFT, enabled } }),
      },
    },
  }) as unknown as Snapshot

const rounds = {
  runs: [
    {
      run_id: 'run-1',
      round_number: '1',
      round_order: { draft_id: DRAFT, pk: '12', number: 'PO-0012', made: 'made', last_read: null },
    },
  ],
} as unknown as ManualWorkspaceDto

test('nothing is read for a batch whose order is off, or was never on', () => {
  const read = vi.fn(async () => rounds)
  for (const enabled of [undefined, false]) {
    const { result } = renderHook(() => useBatchOrder(batch(enabled), read), { wrapper })
    expect(result.current.order).toBeNull()
  }
  expect(read).not.toHaveBeenCalled()
})

test('the order is unknown until the rounds are read', async () => {
  const { result } = renderHook(() => useBatchOrder(batch(true), async () => rounds), { wrapper })
  expect(result.current.order).toBeUndefined()
  await waitFor(() => expect(result.current.order).toMatchObject({ made: 'made', pk: '12' }))
})
