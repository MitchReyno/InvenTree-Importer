import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useQuery } from '@tanstack/react-query'
import type { BootstrapDto } from '@invimport/contracts'
import { intakeClient } from '@invimport/contracts/client'
import { usingLatestAccess } from '#/access/latest-access'
import { signInMode } from '#/access/page-access'
import { useAccess } from '#/access/useAccess'
import { forgetNotFound } from '#/processing/agent-requests'
import { discardUnsavedStores, hasUnsavedStores, subscribeUnsavedStores } from './unsaved-work'
import {
  createWriteGate,
  HistoryChanged,
  isValidHistoryUuid,
  NO_DATABASE_HEADER,
  requiresUpdate,
  sendToIntake,
} from './write-gate'

type PreparedBootstrap =
  | {
      generation: number
      state: 'read'
      value: BootstrapDto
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

/**
 * The page's write gate, its access, and the bootstrap its server state is built on, which share
 * one lifetime: each restored history, sign-in or needed update passes between them.
 */
export function useBootstrapLifecycle({
  hasUnsavedInput,
  onDirtyChange,
}: {
  /** Whether a mounted form holds input it hasn't saved. */
  hasUnsavedInput: () => boolean
  onDirtyChange: (dirty: boolean) => void
}) {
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
  const [adopted, setAdopted] = useState<BootstrapDto>()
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
    enabled: !requiresUpdate(writesBlocked),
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
      let value: BootstrapDto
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
      if (!writeGate.updateRequired()) {
        void refetchBootstrap({ cancelRefetch: false })
      }
    }
    refusedRef.current = () => {
      const asks = signInMode(accessStore.current()) && !writeGate.updateRequired()
      return asks ? refetchBootstrap({ cancelRefetch: false }) : undefined
    }
    readBootstrapAgainRef.current = async () => {
      if (!writeGate.updateRequired()) {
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
    if (usable && !historyBoundary && (!adopted || !requiresUpdate(writesBlocked))) {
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
        value: BootstrapDto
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
      value: BootstrapDto,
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
      historyBoundary && !requiresUpdate(writesBlocked)
        ? { state: restored.state, onRetry: readRestored, onLoad: loadRestored }
        : null,
    [historyBoundary, writesBlocked, restored.state, readRestored, loadRestored],
  )
  useEffect(() => {
    if (
      historyBoundary &&
      restored.state === 'read' &&
      !requiresUpdate(writesBlocked) &&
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
        } else if (response.ok && writeGate.hasObserved() && !writeGate.updateRequired()) {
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
    if (!writeGate.updateRequired()) {
      void refetchBootstrap({ cancelRefetch: false })
    }
  }, [refetchBootstrap, writeGate])

  const bootstrapUnavailable = bootstrapQuery.isError || bootstrapQuery.fetchStatus === 'paused'
  const bootstrap = adopted ?? (historyBoundary ? undefined : usable)

  return {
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
  }
}
