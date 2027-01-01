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
  useLayoutEffect,
  useMemo,
  useRef,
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
import { BoundaryHandoffContext, IntakeConnectionProvider, WriteGateContext } from '#/context'
import {
  createWriteGate,
  HistoryChanged,
  isValidHistoryUuid,
  NO_DATABASE_HEADER,
  sendToIntake,
} from './lifecycle/write-gate'
import {
  discardUnsavedStores,
  hasUnsavedStores,
  subscribeUnsavedStores,
} from './lifecycle/unsaved-work'
import { forgetNotFound } from './processing/agent-requests'
import { usingLatestAccess } from './access/latest-access'
import { signInMode } from './access/page-access'
import { useAccess } from './access/useAccess'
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

type BootstrapRead = Awaited<ReturnType<ReturnType<typeof intakeClient>['bootstrap']>>

type PreparedBootstrap =
  | {
      generation: number
      state: 'read'
      value: BootstrapRead
      historyId: string | undefined
      noDatabase: boolean
    }
  | { generation: number; state: 'failed' }

async function hasInvalidConfiguredHistory(response: Response | undefined) {
  if (!response) {
    return false
  }
  const body: unknown = await response.json().catch(() => undefined)
  if (typeof body !== 'object' || body === null) {
    return false
  }
  const record = body as Record<string, unknown>
  return (
    record.status === 'configured' &&
    'history_id' in record &&
    record.history_id !== undefined &&
    !isValidHistoryUuid(record.history_id)
  )
}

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
  const refetchBootstrapRef = useRef<() => void>(() => {})
  const refusedRef = useRef<() => Promise<unknown> | undefined>(() => undefined)
  const readBootstrapAgainRef = useRef<() => Promise<unknown>>(async () => undefined)
  const [writeGate] = useState(() =>
    createWriteGate(
      undefined,
      () => refetchBootstrapRef.current(),
      () => refusedRef.current(),
    ),
  )
  const writesBlocked = useSyncExternalStore(writeGate.subscribe, writeGate.blocked)
  const history = useSyncExternalStore(writeGate.subscribe, writeGate.history)
  const historyEpoch = useSyncExternalStore(writeGate.subscribe, writeGate.epoch)
  const historyBoundary = useSyncExternalStore(writeGate.subscribe, writeGate.boundary)
  const historyGeneration = useSyncExternalStore(writeGate.subscribe, writeGate.boundaryGeneration)
  const unsavedStores = useSyncExternalStore(subscribeUnsavedStores, hasUnsavedStores)
  // The bootstrap the page's server state is built on; see its Effect below.
  const [adopted, setAdopted] = useState<BootstrapRead>()
  const {
    store: accessStore,
    page: access,
    control: accessControl,
  } = useAccess({
    gate: writeGate,
    readAgain: useCallback(() => readBootstrapAgainRef.current(), []),
    hasUnsavedInput,
    releaseInput: useCallback(() => onDirtyChange(false), [onDirtyChange]),
    onCleared: useCallback(() => setAdopted(undefined), []),
  })
  const bootstrapSeq = useRef(0)
  const [prepared, setPrepared] = useState<PreparedBootstrap | null>(null)
  const bootstrapQuery = useQuery({
    queryKey: ['bootstrap', location.origin, historyGeneration],
    enabled: writesBlocked !== 'update_required',
    queryFn: usingLatestAccess(accessStore, async ({ signal }) => {
      bootstrapSeq.current += 1
      const seq = bootstrapSeq.current
      const startGen = writeGate.generation()
      const startEpoch = writeGate.epoch()
      const wasBoundary = writeGate.boundary()

      const canCommit = () =>
        !signal.aborted &&
        seq === bootstrapSeq.current &&
        writeGate.epoch() === startEpoch &&
        writeGate.generation() === startGen

      type HeaderHistory = { kind: 'none' } | { kind: 'history'; id: string } | { kind: 'invalid' }
      let headerHistory: HeaderHistory | undefined
      let rawOkResponse: Response | undefined
      let value: BootstrapRead
      try {
        value = await intakeClient(location.origin, async (input, init) => {
          const response = await sendToIntake(input, {
            ...init,
            signal: init?.signal ?? signal,
          })
          const rawHeader = response.headers.get(NO_DATABASE_HEADER)
          if (rawHeader === 'none') {
            headerHistory = { kind: 'none' }
          } else if (rawHeader !== null) {
            headerHistory = isValidHistoryUuid(rawHeader)
              ? { kind: 'history', id: rawHeader }
              : { kind: 'invalid' }
          }
          if (response.ok && typeof response.clone === 'function') {
            rawOkResponse = response.clone()
          }
          return response
        }).bootstrap()
      } catch (error) {
        const malformed =
          headerHistory?.kind === 'invalid' || (await hasInvalidConfiguredHistory(rawOkResponse))
        if (canCommit()) {
          if (malformed) {
            writeGate.latch('update_required')
          } else if (wasBoundary) {
            setPrepared({ generation: startGen, state: 'failed' })
          }
        }
        throw error
      }

      if (!canCommit()) {
        throw new HistoryChanged()
      }
      if (
        headerHistory?.kind === 'invalid' ||
        (headerHistory?.kind === 'history' &&
          value.history_id !== undefined &&
          headerHistory.id !== value.history_id)
      ) {
        writeGate.latch('update_required')
        return value
      }
      if (headerHistory?.kind === 'none') {
        writeGate.observeNoDatabase()
        if (wasBoundary && writeGate.generation() === startGen) {
          setPrepared({
            generation: startGen,
            state: 'read',
            value,
            historyId: undefined,
            noDatabase: true,
          })
        }
        return value
      }
      const resolvedHistory =
        value.history_id ?? (headerHistory?.kind === 'history' ? headerHistory.id : undefined)
      if (!resolvedHistory) {
        if (value.status === 'configured' || wasBoundary || writeGate.hasObserved()) {
          // A configured server (or any refresh once a history or no-database was observed) names
          // its history; one that doesn't is from another build and must not replace state.
          writeGate.latch('update_required')
        }
        return value
      }
      writeGate.observeHistory(resolvedHistory)
      if (wasBoundary && writeGate.generation() === startGen) {
        setPrepared({
          generation: startGen,
          state: 'read',
          value,
          historyId: resolvedHistory,
          noDatabase: false,
        })
      }
      return value
    }),
    staleTime: Infinity,
    refetchOnMount: false,
  })
  const refetchBootstrap = bootstrapQuery.refetch
  useLayoutEffect(() => {
    refetchBootstrapRef.current = () => {
      if (writeGate.blocked() !== 'update_required') {
        void refetchBootstrap({ cancelRefetch: false })
      }
    }
    refusedRef.current = () => {
      const asks = signInMode(accessStore.current()) && writeGate.blocked() !== 'update_required'
      return asks ? refetchBootstrap({ cancelRefetch: false }) : undefined
    }
    readBootstrapAgainRef.current = async () => {
      if (writeGate.blocked() !== 'update_required') {
        await refetchBootstrap()
      }
    }
  }, [refetchBootstrap, writeGate, accessStore])

  // The bootstrap the page's server state is built on. During a boundary (or once update-required
  // latches) it stays the earlier one, so a refetched token, scope or history replaces nothing
  // until the page adopts it; no-database keeps refreshing tokens on the same history.
  // In sign-in mode only an answer allowing this workspace is adopted; a refusal pauses or covers it.
  const usable =
    accessControl === null
      ? bootstrapQuery.data
      : access.view === 'working'
        ? access.answer
        : undefined
  useEffect(() => {
    if (usable && !historyBoundary && (!adopted || writesBlocked !== 'update_required')) {
      // TODO(#455): same-ID rewind can accept a queued edit if bootstrap installs a new CSRF token before replacement ready arrives.
      setAdopted(usable)
    }
  }, [adopted, historyBoundary, usable, writesBlocked])

  // Clear prepared replacement whenever no boundary is active; changing `historyGeneration` in the
  // queryKey starts an independent bootstrap fetch automatically without coalescing.
  useEffect(() => {
    if (!historyBoundary) {
      setPrepared(null)
    }
  }, [historyBoundary])
  const readRestored = useCallback(() => {
    void refetchBootstrap()
  }, [refetchBootstrap])
  const restored = useMemo<
    | { state: 'reading' }
    | { state: 'failed' }
    | {
        generation: number
        state: 'read'
        value: BootstrapRead
        historyId: string | undefined
        noDatabase: boolean
      }
  >(
    () =>
      !historyBoundary ||
      bootstrapQuery.isFetching ||
      !prepared ||
      prepared.generation !== historyGeneration
        ? { state: 'reading' }
        : prepared,
    [historyBoundary, bootstrapQuery.isFetching, prepared, historyGeneration],
  )
  const adoptRestored = useCallback(
    (
      expectedGeneration: number,
      value: BootstrapRead,
      historyId: string | undefined,
      noDatabase: boolean,
    ) => {
      if (writeGate.generation() !== expectedGeneration) {
        return
      }
      if (signInMode(accessStore.current())) {
        // The latest answer, which may be newer than the one prepared, or none after a sign-out.
        accessStore.restart()
        const { view, answer } = accessStore.current()
        setAdopted(view === 'working' ? answer : undefined)
      } else {
        setAdopted(value)
      }
      if (noDatabase) {
        writeGate.latch('no_database')
      }
      forgetNotFound()
      writeGate.adoptHistory(noDatabase ? undefined : historyId)
    },
    [writeGate, accessStore],
  )
  const loadRestored = useCallback(() => {
    if (restored.state === 'read' && restored.generation === writeGate.generation()) {
      // The remount discards the unsaved input the operator chose to leave, kept drafts and sends included.
      onDirtyChange(false)
      discardUnsavedStores()
      adoptRestored(restored.generation, restored.value, restored.historyId, restored.noDatabase)
    }
  }, [restored, writeGate, onDirtyChange, adoptRestored])
  const boundaryHandoff = useMemo(
    () =>
      historyBoundary && writesBlocked !== 'update_required'
        ? { state: restored.state, onRetry: readRestored, onLoad: loadRestored }
        : null,
    [historyBoundary, writesBlocked, restored.state, readRestored, loadRestored],
  )
  useEffect(() => {
    if (
      historyBoundary &&
      restored.state === 'read' &&
      writesBlocked !== 'update_required' &&
      !hasUnsavedInput() &&
      !unsavedStores
    ) {
      adoptRestored(restored.generation, restored.value, restored.historyId, restored.noDatabase)
    }
  }, [historyBoundary, restored, writesBlocked, hasUnsavedInput, unsavedStores, adoptRestored])

  // Recovery probes aren't blocked by a boundary, but one that sees another history (or is
  // superseded at any point before its body settles) reports nothing to IntakeConnection.
  const readHealth = useCallback(async () => {
    const dispatchedGen = writeGate.generation()
    const dispatchedEpoch = writeGate.epoch()

    const superseded = () =>
      writeGate.generation() !== dispatchedGen || writeGate.epoch() !== dispatchedEpoch

    try {
      const health = await intakeClient(location.origin, async (input, init) => {
        const response = await sendToIntake(input, init)
        if (superseded()) {
          throw new HistoryChanged(response.status)
        }
        const named = response.headers.get(NO_DATABASE_HEADER)
        if (named === 'none') {
          writeGate.observeNoDatabase()
        } else if (named !== null) {
          if (isValidHistoryUuid(named)) {
            writeGate.observeHistory(named)
          } else {
            writeGate.latch('update_required')
          }
        } else if (
          response.ok &&
          writeGate.hasObserved() &&
          writeGate.blocked() !== 'update_required'
        ) {
          refetchBootstrapRef.current()
        }
        return response
      }).health()
      if (superseded()) {
        throw new HistoryChanged(200)
      }
      return health
    } catch (error) {
      if (error instanceof HistoryChanged) {
        throw error
      }
      if (superseded()) {
        throw new HistoryChanged(null, true)
      }
      throw error
    }
  }, [writeGate])

  const refreshBootstrap = useCallback(() => {
    if (writeGate.blocked() !== 'update_required') {
      void refetchBootstrap({ cancelRefetch: false })
    }
  }, [refetchBootstrap, writeGate])

  const bootstrapUnavailable = bootstrapQuery.isError || bootstrapQuery.fetchStatus === 'paused'
  const bootstrap = adopted ?? (historyBoundary ? undefined : usable)
  // A tab that holds no workspace shows an access page; an open one is paused or covered.
  const accessPage = accessControl !== null && access.view === 'new'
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
  // Clients send through a fetch bound to this server-state mount, so none outlives a restore.
  const scopedFetch = useMemo(() => writeGate.bound(historyEpoch), [writeGate, historyEpoch])
  const client = useMemo(
    () =>
      bootstrap?.csrf_token
        ? {
            ...captureClient(location.origin, bootstrap.csrf_token, scopedFetch),
            ...inboxClient(location.origin, bootstrap.csrf_token, scopedFetch),
          }
        : null,
    [bootstrap, scopedFetch],
  )
  const agents = useMemo(
    () =>
      bootstrap?.csrf_token
        ? agentsClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : null,
    [bootstrap, scopedFetch],
  )
  const manual = useMemo(
    () =>
      bootstrap?.csrf_token
        ? manualClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : null,
    [bootstrap, scopedFetch],
  )
  const processing = useMemo(
    () =>
      bootstrap?.csrf_token
        ? processingClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap, scopedFetch],
  )
  const operator = useMemo(
    () =>
      bootstrap?.csrf_token
        ? operatorReviewClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap, scopedFetch],
  )
  const catalogue = useMemo(
    () =>
      bootstrap?.csrf_token
        ? catalogueClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap, scopedFetch],
  )
  const batchDefaults = useMemo(
    () =>
      bootstrap?.csrf_token
        ? batchDefaultsClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap, scopedFetch],
  )
  const media = useMemo(
    () =>
      bootstrap?.csrf_token && bootstrap.media_enabled === true
        ? mediaClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap, scopedFetch],
  )
  const attention = useMemo(
    () =>
      bootstrap?.csrf_token
        ? attentionClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap?.csrf_token, scopedFetch],
  )
  const records = useMemo(
    () =>
      bootstrap?.csrf_token
        ? recordsClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap?.csrf_token, scopedFetch],
  )
  const header = useMemo(
    () =>
      bootstrap?.csrf_token
        ? headerClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : null,
    [bootstrap?.csrf_token, scopedFetch],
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
  if (accessPage) {
    content = <AccessCard access={accessControl} outdated={writesBlocked === 'update_required'} />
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
              <AccessCover access={accessControl} outdated={writesBlocked === 'update_required'} />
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
