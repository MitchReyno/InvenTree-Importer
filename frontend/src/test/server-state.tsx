import type { QueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import {
  ApiClientsProvider,
  RetainedPollIntervalContext,
  WriteGateContext,
  type ApiClients,
} from '#/context'
import type { WriteGate } from '#/lifecycle/write-gate'
import { fixtureScope } from './render'

/** A wrapper for `renderHook`: the page's server state over this cache, polling off. */
export function serverState(
  cache: QueryClient,
  { clients = {}, gate }: { clients?: ApiClients; gate?: WriteGate } = {},
) {
  return function ServerState({ children }: { children: ReactNode }) {
    return (
      <WriteGateContext.Provider value={gate}>
        <RetainedPollIntervalContext.Provider value={false}>
          <ServerStateProvider scope={fixtureScope} client={cache}>
            <ApiClientsProvider value={clients}>{children}</ApiClientsProvider>
          </ServerStateProvider>
        </RetainedPollIntervalContext.Provider>
      </WriteGateContext.Provider>
    )
  }
}
