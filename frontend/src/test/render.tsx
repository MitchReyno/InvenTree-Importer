import type { QueryClient } from '@tanstack/react-query'
import { render as renderUi, type RenderOptions } from '@testing-library/react'
import type { ReactElement, ReactNode } from 'react'

import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import {
  ApiClientsProvider,
  BatchCommandsProvider,
  ConfirmationProvider,
  type ApiClients,
  type BatchCommands,
} from '#/context'
import type { ServerScope } from '#/queries/scope'

import { batchCommands } from './batch-commands'

/** The database history a test server's bootstrap names. */
export const fixtureHistory = '70000000-0000-4000-8000-000000000007'

export const fixtureScope: ServerScope = {
  origin: 'http://localhost:3000',
  actorId: '50000000-0000-4000-8000-000000000005',
  targetId: 'a0000000-0000-4000-8000-00000000000a',
  targetContextId: '60000000-0000-4000-8000-000000000006',
}

/** Use the same explicit query provider as production, with a fresh cache per render. */
export function render(
  ui: ReactElement,
  {
    clients = {},
    commands,
    cache,
    ...options
  }: RenderOptions & {
    clients?: ApiClients
    commands?: Partial<BatchCommands>
    /** A query client the test holds, for cached reads or the fresh-read registry. */
    cache?: QueryClient
  } = {},
) {
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        <ConfirmationProvider>
          <ApiClientsProvider value={clients}>
            <BatchCommandsProvider value={batchCommands(commands)}>
              {children}
            </BatchCommandsProvider>
          </ApiClientsProvider>
        </ConfirmationProvider>
      </ServerStateProvider>
    )
  }

  return renderUi(ui, { wrapper: Wrapper, ...options })
}
