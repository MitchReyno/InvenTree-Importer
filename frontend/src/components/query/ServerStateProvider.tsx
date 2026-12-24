import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { createServerQueryClient } from '#/queries/client'
import { type ServerScope } from '#/queries/scope'
import { snapshots } from '#/queries/snapshots'
import { dropScopeSends, retireCoveredSends } from '#/processing/pending-sends'
import { freshReads } from '#/queries/fresh-reads'
import { ServerScopeContext, useWriteGate } from '#/context'
import { keepClosedLookups } from '#/records/closed-lookups'

interface Props {
  children: ReactNode
  scope?: ServerScope
  client?: QueryClient
}

/** Mount a separate keyed provider for each private actor/target/context lifetime. */
export function ServerStateProvider({ children, scope, client }: Props) {
  const [ownedClient] = useState(createServerQueryClient)
  const queryClient = client ?? ownedClient
  // The fresh-read registry belongs to the client: made with it, so it follows the cache before
  // any read starts, and detached when the client's lifetime ends.
  const [registry] = useState(() => freshReads(queryClient))
  // A layout Effect runs before TanStack's passive subscription can start the first read.
  useLayoutEffect(() => {
    registry.attach()
    return () => registry.detach()
  }, [registry])

  // Records lookup results are kept the moment update-required latches, while still cached.
  const gate = useWriteGate()
  useEffect(() => {
    if (!gate) {
      return
    }

    const keep = () => {
      if (gate.blocked() === 'update_required') {
        keepClosedLookups(queryClient)
      }
      // A boundary drops every snapshot at once, before a reload could show one: a head that
      // moved backwards keeps the history's id, so the tag alone can't refuse them. It also
      // revokes verification proof synchronously while keeping cached data for comparison.
      if (gate.boundary()) {
        snapshots.clear()
        registry.revokeAllVerification()
      }
      if (gate.blocked() === 'no_access') {
        registry.revokeAllVerification()
      }
    }

    keep()
    return gate.subscribe(keep)
  }, [gate, queryClient, registry])

  // Session storage keeps snapshots for this scope only: the next scope deletes the others when it
  // starts, and a scope that ends drops its waiting writes. Replaying this Effect keeps them.
  useEffect(() => {
    if (!scope) {
      return
    }
    snapshots.prune(scope)
    return () => {
      snapshots.dropPendingWrites(scope)
      // Messages being sent belong to the scope too; another scope never shows them.
      dropScopeSends(scope)
    }
  }, [scope])

  // Follows the query cache, an external store here: each change of a held history read may
  // cover saved messages, which are then dropped, and a removed read has no copy left to show.
  useEffect(() => {
    if (!scope) {
      return
    }
    return queryClient.getQueryCache().subscribe(() => retireCoveredSends(queryClient, scope))
  }, [queryClient, scope])

  useEffect(() => {
    return () => {
      // This cancels cache publication. Existing client deadlines still bound non-abortable I/O.
      void queryClient.cancelQueries()
      queryClient.clear()
    }
  }, [queryClient])

  return (
    <QueryClientProvider client={queryClient}>
      <ServerScopeContext.Provider value={scope}>{children}</ServerScopeContext.Provider>
    </QueryClientProvider>
  )
}
