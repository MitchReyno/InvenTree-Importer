import { render as renderUi, type RenderOptions } from '@testing-library/react'
import type { ReactElement, ReactNode } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import {
  ApiClientsProvider,
  BatchCommandsProvider,
  ConfirmationProvider,
  EditsContext,
  type ApiClients,
  type BatchCommands,
} from '#/context'
import { createEdits, type Edits } from '#/edits/edits'
import { batchCommands } from './batch-commands'
import { fixtureScope } from './scope'

/** The database history a test server's bootstrap names. */
export const fixtureHistory = '70000000-0000-4000-8000-000000000007'

export { fixtureScope }

/** Use the same explicit query provider as production, with a fresh cache per render. */
export function render(
  ui: ReactElement,
  {
    clients = {},
    commands,
    cache,
    edits = createEdits(),
    ...options
  }: RenderOptions & {
    clients?: ApiClients
    commands?: Partial<BatchCommands>
    /** A query client the test holds, for cached reads or the fresh-read registry. */
    cache?: QueryClient
    /** The batch's unsaved edits, for a test that reads the batch into them. */
    edits?: Edits
  } = {},
) {
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        <ConfirmationProvider>
          <ApiClientsProvider value={clients}>
            <BatchCommandsProvider value={batchCommands(commands)}>
              <EditsContext.Provider value={edits}>{children}</EditsContext.Provider>
            </BatchCommandsProvider>
          </ApiClientsProvider>
        </ConfirmationProvider>
      </ServerStateProvider>
    )
  }

  return renderUi(ui, { wrapper: Wrapper, ...options })
}
