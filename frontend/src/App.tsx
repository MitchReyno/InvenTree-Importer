import { Banner } from './components/ui/Banner'
import { WritesBlockedNotice } from './components/ui/WritesBlockedNotice'
import { PageTitle, Panel, Paragraph } from './components/ui/primitives'
import { Button } from './components/ui/Button'
import { ReadState } from './components/ui/ReadState'
import { AppSkeleton } from './components/AppSkeleton'
import { RouteChunkBoundary } from './components/RouteChunkBoundary'
import {
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  agentsClient,
  attentionClient,
  batchDefaultsClient,
  recordsClient,
  captureClient,
  catalogueClient,
  inboxClient,
  headerClient,
  intakeClient,
  manualClient,
  mediaClient,
  operatorReviewClient,
  processingClient,
} from '@invimport/contracts/client'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import { IntakeConnectionProvider, WriteGateContext } from '#/context'
import { createWriteGate, NO_DATABASE_HEADER } from './lifecycle/write-gate'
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
import { AppMasthead } from './components/masthead/AppMasthead'
import { MastheadBackdrop } from './components/masthead/MastheadBackdrop'
import { useNavigationGuard } from './navigation/useNavigationGuard'
import {
  ApiClientsProvider,
  ConfirmationProvider,
  type ApiClients,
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
  // One latch for the page's lifetime, above every scope, so batch navigation never resets it.
  const [writeGate] = useState(() => createWriteGate())
  const writesBlocked = useSyncExternalStore(writeGate.subscribe, writeGate.blocked)
  const history = useSyncExternalStore(writeGate.subscribe, writeGate.history)
  const historyEpoch = useSyncExternalStore(writeGate.subscribe, writeGate.epoch)
  const historyBoundary = useSyncExternalStore(writeGate.subscribe, writeGate.boundary)
  const bootstrapQuery = useQuery({
    queryKey: ['bootstrap', location.origin],
    queryFn: async () => {
      let noDatabase = false
      const value = await intakeClient(location.origin, async (input, init) => {
        const response = await fetch(input, init)
        if (response.headers.get(NO_DATABASE_HEADER) === 'none') {
          noDatabase = true
          writeGate.latch('no_database')
        }
        return response
      }).bootstrap()
      // A configured server names its history; one that doesn't is from another build, and this
      // tab must not adopt its token for writes.
      if (!noDatabase && value.status === 'configured') {
        if (value.history_id) {
          writeGate.observeHistory(value.history_id)
        } else {
          writeGate.latch('update_required')
        }
      }
      return value
    },
    staleTime: Infinity,
    refetchOnMount: false,
  })
  const refetchBootstrap = bootstrapQuery.refetch

  // After a restore (or a head moving backwards) the page reads bootstrap again for the new
  // history and its token, then remounts its server state on it, at once unless input is unsaved.
  const [restored, setRestored] = useState<string | null>(null)
  useEffect(() => {
    setRestored(null)
    if (!historyBoundary) {
      return
    }
    let current = true
    void refetchBootstrap().then((result) => {
      if (current && result.data?.history_id) {
        setRestored(result.data.history_id)
      }
    })
    return () => {
      current = false
    }
  }, [historyBoundary, refetchBootstrap])
  const loadRestored = useCallback(() => {
    if (restored) {
      // The remount discards the unsaved input the operator chose to leave.
      onDirtyChange(false)
      writeGate.adoptHistory(restored)
    }
  }, [restored, onDirtyChange, writeGate])
  useEffect(() => {
    if (restored && !hasUnsavedInput()) {
      loadRestored()
    }
  }, [restored, hasUnsavedInput, loadRestored])

  const refreshBootstrap = useCallback(() => {
    void refetchBootstrap()
  }, [refetchBootstrap])

  const bootstrapUnavailable = bootstrapQuery.isError || bootstrapQuery.fetchStatus === 'paused'
  const bootstrap = bootstrapQuery.data
  const actorId = bootstrap?.actor_id
  const targetId = bootstrap?.target_id
  const targetContextId = bootstrap?.target_context_id
  const scope = useMemo(
    () =>
      actorId && targetId && targetContextId
        ? {
            origin: location.origin,
            actorId,
            targetId,
            targetContextId,
            historyId: history,
          }
        : undefined,
    [actorId, targetId, targetContextId, history],
  )
  const client = useMemo(
    () =>
      bootstrap?.csrf_token
        ? {
            ...captureClient(location.origin, bootstrap.csrf_token, writeGate.fetch),
            ...inboxClient(location.origin, bootstrap.csrf_token, writeGate.fetch),
          }
        : null,
    [bootstrap, writeGate],
  )
  const agents = useMemo(
    () =>
      bootstrap?.csrf_token
        ? agentsClient(location.origin, bootstrap.csrf_token, writeGate.fetch)
        : null,
    [bootstrap, writeGate],
  )
  const manual = useMemo(
    () =>
      bootstrap?.csrf_token
        ? manualClient(location.origin, bootstrap.csrf_token, writeGate.fetch)
        : null,
    [bootstrap, writeGate],
  )
  const processing = useMemo(
    () =>
      bootstrap?.csrf_token
        ? processingClient(location.origin, bootstrap.csrf_token, writeGate.fetch)
        : undefined,
    [bootstrap, writeGate],
  )
  const operator = useMemo(
    () =>
      bootstrap?.csrf_token
        ? operatorReviewClient(location.origin, bootstrap.csrf_token, writeGate.fetch)
        : undefined,
    [bootstrap, writeGate],
  )
  const catalogue = useMemo(
    () =>
      bootstrap?.csrf_token
        ? catalogueClient(location.origin, bootstrap.csrf_token, writeGate.fetch)
        : undefined,
    [bootstrap, writeGate],
  )
  const batchDefaults = useMemo(
    () =>
      bootstrap?.csrf_token
        ? batchDefaultsClient(location.origin, bootstrap.csrf_token, writeGate.fetch)
        : undefined,
    [bootstrap, writeGate],
  )
  const media = useMemo(
    () =>
      bootstrap?.csrf_token && bootstrap.media_enabled === true
        ? mediaClient(location.origin, bootstrap.csrf_token, writeGate.fetch)
        : undefined,
    [bootstrap, writeGate],
  )
  const attention = useMemo(
    () =>
      bootstrap?.csrf_token
        ? attentionClient(location.origin, bootstrap.csrf_token, writeGate.fetch)
        : undefined,
    [bootstrap?.csrf_token, writeGate],
  )
  const records = useMemo(
    () =>
      bootstrap?.csrf_token
        ? recordsClient(location.origin, bootstrap.csrf_token, writeGate.fetch)
        : undefined,
    [bootstrap?.csrf_token, writeGate],
  )
  const header = useMemo(
    () =>
      bootstrap?.csrf_token
        ? headerClient(location.origin, bootstrap.csrf_token, writeGate.fetch)
        : null,
    [bootstrap?.csrf_token, writeGate],
  )
  const apiClients = useMemo<ApiClients>(
    () => ({
      agents: agents ?? undefined,
      attention,
      batchDefaults,
      catalogue,
      media,
      operator,
      processing,
      records,
    }),
    [agents, attention, batchDefaults, catalogue, media, operator, processing, records],
  )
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
  if (bootstrapUnavailable && !bootstrap) {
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
        <Paragraph>
          Final identity and complete permission qualification are deferred to T11.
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
        <ServerStateProvider
          key={scope ? `${serverScopeIdentity(scope)}:${history ?? ''}:${historyEpoch}` : 'setup'}
          scope={scope}
          restored={historyEpoch > 0}
        >
          <ConfirmationProvider>
            <ApiClientsProvider value={apiClients}>
              <LiveUpdates
                csrfToken={bootstrap?.csrf_token ?? null}
                batchId={currentBatch ?? null}
                showStatus={false}
                refreshBootstrap={refreshBootstrap}
              >
                <IntakeConnectionProvider
                  bootstrapFailed={bootstrapUnavailable}
                  refreshBootstrap={refreshBootstrap}
                >
                  <HeaderObservationsProvider
                    client={header && scope ? header : null}
                    batchId={currentBatch}
                  >
                    <AppMasthead
                      route={route}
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
                        <RefreshSignal>
                          {((bootstrapUnavailable && bootstrap) ||
                            navigationBlocked ||
                            writesBlocked) && (
                            <PageContent $width={width}>
                              <WritesBlockedNotice />
                              {writesBlocked === 'history_changed' && (
                                <Button onClick={loadRestored} disabled={!restored}>
                                  Discard unsaved input and load the restored data
                                </Button>
                              )}
                              {bootstrapUnavailable && bootstrap && (
                                <div role="alert">
                                  <Banner tone="warn">
                                    Application connection unavailable. Showing the last development
                                    context; retained views report their own freshness. Unsaved
                                    input is preserved.
                                  </Banner>
                                </div>
                              )}
                              {navigationBlocked && (
                                <div role="alert">
                                  <Banner tone="warn">
                                    Your unsaved input is preserved. Save this form or discard its
                                    unsaved input before navigating, then choose the destination
                                    again.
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
      </WriteGateContext.Provider>
    </>
  )
}

const SetupStatus = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`
