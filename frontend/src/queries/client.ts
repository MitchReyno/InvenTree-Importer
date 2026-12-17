import { QueryClient } from '@tanstack/react-query'

declare module '@tanstack/react-query' {
  interface Register {
    queryMeta: {
      /**
       * False for a read whose request has a server-side effect, such as a provider check: live
       * reconciliation and foreground recovery never start it, and only its owner refreshes it.
       * `'agent-settings'` for a read of that kind that follows the agent settings: besides its
       * owner, only a frame saying they changed, or a new connection, refreshes it.
       */
      liveReconcile?: false | 'agent-settings'
    }
  }
}

const UNUSED_QUERY_RETENTION_MS = 5 * 60 * 1000
export const RETAINED_POLL_INTERVAL_MS = 2000

/** In-memory read coordination only. Commands keep their explicit domain-owned lifecycle. */
export function createServerQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 0,
        gcTime: UNUSED_QUERY_RETENTION_MS,
        refetchOnMount: 'always',
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        networkMode: 'always',
      },
      mutations: { retry: false },
    },
  })
}
