import { Banner } from './components/ui/Banner'
import { WritesBlockedNotice } from './components/ui/WritesBlockedNotice'
import { PageTitle, Panel, Paragraph } from './components/ui/primitives'
import { Button } from './components/ui/Button'
import { ReadState } from './components/ui/ReadState'
import { AppSkeleton } from './components/AppSkeleton'
import { RouteChunkBoundary } from './components/RouteChunkBoundary'
import { lazy, useCallback, useEffect, useState, type ReactNode } from 'react'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import { BoundaryHandoffContext, IntakeConnectionProvider, WriteGateContext } from '#/context'
import { useFeatureClients } from './components/query/useFeatureClients'
import { useBootstrapLifecycle } from './lifecycle/useBootstrapLifecycle'
import { requiresUpdate } from './lifecycle/write-gate'
import { AccessCard } from './components/access/AccessCard'
import { AccessCover } from './components/access/AccessCover'
import { IntakeConnectionLabel } from './components/masthead/IntakeConnectionLabel'
import { LiveUpdates } from './components/operations/LiveUpdates'
import { PageDebugPanel } from './components/operations/PageDebugPanel'
import { RefreshSignal } from './components/operations/RefreshSignal'
import { useDebugMode } from './debug/debug-mode'
import { serverScopeIdentity } from './queries/scope'
import { Batches } from './components/batches/Batches'
import { GlobalStyle } from './components/GlobalStyle'
import styled from 'styled-components'
import { color, typeVar } from './theme/generated/tokens'
import { Main, PageContent } from './components/AppLayout'
import { pageWidthFor } from './navigation/batch-route'
import { appPage, routeBatchId, settingsSection, settingsSubsection } from './navigation/app-route'
import { HeaderStatus } from './components/masthead/HeaderStatus'
import { AgentReadinessStrip } from './components/agents/AgentReadinessStrip'
import { AppMasthead } from './components/masthead/AppMasthead'
import { MastheadBackdrop } from './components/masthead/MastheadBackdrop'
import { useNavigationGuard } from './navigation/useNavigationGuard'
import {
  AccessContext,
  ApiClientsProvider,
  ConfirmationProvider,
  CompactStatusContext,
  HeaderObservationsProvider,
} from './context'

const loadSettings = () =>
  import('./components/settings/Settings').then((module) => ({ default: module.Settings }))

const loadAgentSessions = () =>
  import('./components/agents/AgentSessions').then((module) => ({
    default: module.AgentSessions,
  }))

const loadBatch = () =>
  import('./components/batches/Batch').then((module) => ({ default: module.Batch }))

function createRouteChunks() {
  return {
    Settings: lazy(loadSettings),
    AgentSessions: lazy(loadAgentSessions),
    Batch: lazy(loadBatch),
  }
}

const initialRouteChunks = createRouteChunks()

export default function App() {
  const {
    route,
    routeFromScroll,
    settingsReturn,
    navigationBlocked,
    onDirtyChange,
    hasUnsavedInput,
    replaceSubsection,
    reopenSubsection,
  } = useNavigationGuard()
  const { enabled: debug } = useDebugMode()
  const {
    accessControl,
    access,
    bootstrap,
    bootstrapUnavailable,
    boundaryHandoff,
    history,
    historyEpoch,
    readHealth,
    refreshBootstrap,
    writeGate,
    writesBlocked,
  } = useBootstrapLifecycle({ hasUnsavedInput, onDirtyChange })
  // A tab that holds no workspace shows an access page; an open one is paused or covered.
  const accessPage = accessControl !== null && access.view === 'new'
  const { agents, apiClients, client, header, manual, scope } = useFeatureClients({
    bootstrap,
    history,
    historyEpoch,
    writeGate,
  })
  const currentBatch = routeBatchId(route)
  const page = appPage(route)
  // Recreate lazy wrappers on retry so a failed dynamic import can be attempted again.
  const [routeChunks, setRouteChunks] = useState(initialRouteChunks)
  const LazySettings = routeChunks.Settings
  const LazyAgentSessions = routeChunks.AgentSessions
  const LazyBatch = routeChunks.Batch

  // Start the deep-linked route's module as soon as the route is known, in parallel with bootstrap.
  useEffect(() => {
    if (page === 'settings') {
      void loadSettings().catch(() => undefined)
    } else if (page === 'agents') {
      void loadAgentSessions().catch(() => undefined)
    } else if (currentBatch) {
      void loadBatch().catch(() => undefined)
    }
  }, [page, currentBatch])

  const retryRouteChunk = useCallback(() => {
    setRouteChunks(createRouteChunks())
  }, [])
  const routeChunkKey = currentBatch ? `batch:${currentBatch}` : (page ?? 'batches')

  let content: ReactNode
  let batchPage = false
  if (accessPage) {
    content = <AccessCard access={accessControl} outdated={requiresUpdate(writesBlocked)} />
  } else if (bootstrapUnavailable && !bootstrap) {
    content = (
      <div role="alert">
        <IntakeConnectionLabel />. <Button onClick={refreshBootstrap}>Retry connection</Button>
      </div>
    )
  } else if (!bootstrap) {
    content = (
      <ReadState phase="empty" skeleton={<AppSkeleton />}>
        {null}
      </ReadState>
    )
  } else if (!client) {
    content = (
      <Panel>
        <PageTitle>Local setup required</PageTitle>
        <Paragraph>
          Configure the server-side development key reference and capture database. No browser
          credential entry is supported.
        </Paragraph>
      </Panel>
    )
  } else if (page === 'settings') {
    content = (
      <RouteChunkBoundary
        routeKey={routeChunkKey}
        onRetry={retryRouteChunk}
        onReset={retryRouteChunk}
      >
        <LazySettings
          section={settingsSection(route)}
          subsection={settingsSubsection(route)}
          routeFromScroll={routeFromScroll}
          replaceSubsection={replaceSubsection}
          onSubsectionReopened={reopenSubsection}
          returnTo={settingsReturn}
          agents={agents}
          onDirtyChange={onDirtyChange}
        />
      </RouteChunkBoundary>
    )
  } else if (page === 'agents' && agents) {
    content = (
      <RouteChunkBoundary
        routeKey={routeChunkKey}
        onRetry={retryRouteChunk}
        onReset={retryRouteChunk}
      >
        <LazyAgentSessions client={agents} />
      </RouteChunkBoundary>
    )
  } else if (route && currentBatch && manual) {
    // A batch page draws its full-width header band, then centres its own content.
    batchPage = true
    content = (
      <RouteChunkBoundary
        routeKey={routeChunkKey}
        onRetry={retryRouteChunk}
        onReset={retryRouteChunk}
      >
        <LazyBatch
          key={currentBatch}
          id={currentBatch}
          client={client}
          manual={manual}
          route={route}
          onDirtyChange={onDirtyChange}
        />
      </RouteChunkBoundary>
    )
  } else {
    content = <Batches client={client} onDirtyChange={onDirtyChange} />
  }
  const width = pageWidthFor(route ?? '')
  return (
    <>
      <GlobalStyle />
      <MastheadBackdrop width={width} />
      <WriteGateContext.Provider value={writeGate}>
        <AccessContext.Provider value={accessControl}>
          <BoundaryHandoffContext.Provider value={boundaryHandoff}>
            {accessControl && access.view === 'covered' && (
              <AccessCover access={accessControl} outdated={requiresUpdate(writesBlocked)} />
            )}
            <ServerStateProvider
              key={
                scope ? `${serverScopeIdentity(scope)}:${history ?? ''}:${historyEpoch}` : 'setup'
              }
              scope={scope}
            >
              <ConfirmationProvider>
                <ApiClientsProvider value={apiClients}>
                  <LiveUpdates
                    // No live connection without access; it reopens, and reads again, once restored.
                    csrfToken={
                      accessControl === null || access.view === 'working'
                        ? (bootstrap?.csrf_token ?? null)
                        : null
                    }
                    showStatus={false}
                    refreshBootstrap={refreshBootstrap}
                  >
                    <IntakeConnectionProvider
                      read={readHealth}
                      bootstrapFailed={bootstrapUnavailable}
                      refreshBootstrap={refreshBootstrap}
                    >
                      <HeaderObservationsProvider
                        client={header && scope ? header : null}
                        batchId={currentBatch}
                      >
                        <AppMasthead
                          route={route}
                          devMode={accessControl === null}
                          nameOnly={accessPage}
                          status={
                            header && scope ? (
                              <HeaderStatus
                                client={header}
                                batchId={currentBatch}
                                bootstrapUnavailable={bootstrapUnavailable}
                              />
                            ) : (
                              <SetupStatus>
                                {bootstrap ? 'Local setup required' : <IntakeConnectionLabel />}
                              </SetupStatus>
                            )
                          }
                        />
                        <CompactStatusContext.Provider
                          value={
                            header && scope ? (
                              <HeaderStatus
                                client={header}
                                batchId={currentBatch}
                                bootstrapUnavailable={bootstrapUnavailable}
                                variant="condensed"
                              />
                            ) : null
                          }
                        >
                          <Main>
                            {agents && scope && (
                              <AgentReadinessStrip
                                client={agents}
                                onProvidersReopened={reopenSubsection}
                              />
                            )}
                            <RefreshSignal>
                              {((bootstrapUnavailable && bootstrap) ||
                                navigationBlocked ||
                                writesBlocked) && (
                                <PageContent $width={width}>
                                  <WritesBlockedNotice />
                                  {bootstrapUnavailable && bootstrap && (
                                    <div role="alert">
                                      <Banner tone="warn">
                                        Application connection unavailable. Showing the last
                                        context; retained views report their own freshness. Unsaved
                                        input is preserved.
                                      </Banner>
                                    </div>
                                  )}
                                  {navigationBlocked && (
                                    <div role="alert">
                                      <Banner tone="warn">
                                        Your unsaved input is preserved. Save this form or discard
                                        its unsaved input before navigating, then choose the
                                        destination again.
                                      </Banner>
                                    </div>
                                  )}
                                </PageContent>
                              )}
                              {batchPage ? (
                                content
                              ) : (
                                <PageContent $width={width}>{content}</PageContent>
                              )}
                              {manual && debug && (
                                <PageContent $width={width}>
                                  <PageDebugPanel route={route ?? ''} batchId={currentBatch} />
                                </PageContent>
                              )}
                            </RefreshSignal>
                          </Main>
                        </CompactStatusContext.Provider>
                      </HeaderObservationsProvider>
                    </IntakeConnectionProvider>
                  </LiveUpdates>
                </ApiClientsProvider>
              </ConfirmationProvider>
            </ServerStateProvider>
          </BoundaryHandoffContext.Provider>
        </AccessContext.Provider>
      </WriteGateContext.Provider>
    </>
  )
}

const SetupStatus = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`
