import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { hashKey, useQueryClient, type Query, type QueryKey } from '@tanstack/react-query'
import { LIVE_PROTOCOL, type LiveReadyCursorDto } from '@invimport/contracts'
import { boundCursor, headsRegressed, parseLiveFrame, refuseRepeatedStreams } from '#/live/frames'
import { RETAINED_POLL_INTERVAL_MS } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { cancelVerified, freshReads } from '#/queries/fresh-reads'
import { refetchable, relevanceOf, type LiveSignal, type Relevance } from '#/queries/live-relevance'
import { liveProgress, ProgressBuffer } from '#/processing/live-progress'
import {
  RetainedPollIntervalContext,
  ServerScopeContext,
  UpdateHealthContext,
  useWriteGate,
  useWritesBlocked,
  type LiveConnection,
} from '#/context'
import { Small } from '#/components/ui'
import { useOnForeground } from '#/browser/useOnForeground'

export const LIVE_UPDATE_FRESH_MS = 30_000

interface Props {
  csrfToken: string | null
  refreshBootstrap: () => void
  children: ReactNode
  showStatus?: boolean
}

/** Socket frames invalidate reads only. Drafts and domain command lifecycles stay with their owners. */
export function LiveUpdates({ csrfToken, refreshBootstrap, children, showStatus = true }: Props) {
  const scope = useContext(ServerScopeContext)
  const queryClient = useQueryClient()
  const [health, setHealth] = useState<{ state: LiveConnection; observedAt: number | null }>({
    state: 'connecting',
    observedAt: null,
  })
  const gate = useWriteGate()
  // A latched update stands for the page's lifetime, whatever socket or route comes next. A server
  // without a database blocks writes too, but needs no update and serves no live route.
  const blocked = useWritesBlocked()
  const updateRequired = blocked === 'update_required'
  // Another history was seen: this socket's cursors and bindings belong to the earlier one, so it
  // retires and the page polls until it remounts on the restored history.
  const historyChanged = blocked === 'history_changed'
  const shownHealth: typeof health = updateRequired
    ? { state: 'update_required', observedAt: health.observedAt }
    : historyChanged
      ? { state: 'polling', observedAt: health.observedAt }
      : health
  const connection = shownHealth.state
  const [truncated, setTruncated] = useState(false)
  // The latest `ready` cursors, each with its batch, advanced by each accepted `changed` frame.
  const cursors = useRef<LiveReadyCursorDto[]>([])
  // The live connection's foreground work: check the last-frame deadline, then reconcile.
  const onForeground = useRef<() => void>(() => undefined)
  // Set when a subscription is replaced locally; its successor reconciles at once.
  const replaced = useRef(false)
  useOnForeground(() => onForeground.current())
  useEffect(() => {
    if (!scope || updateRequired || historyChanged) {
      return
    }
    let stopped = false
    let socket: WebSocket | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let deadline: ReturnType<typeof setInterval> | undefined
    let invalidate: ReturnType<typeof setTimeout> | undefined
    // Keys being reconciled, each with whether another hint arrived since its pass began.
    const reconciling = new Map<string, { queued: boolean; command: boolean }>()
    // Keys a hint made stale since the last debounced pass, with whether any was command-relevant.
    const pending = new Map<string, { queryKey: QueryKey; command: boolean }>()
    let attempt = 0
    let lastFrame = Date.now()
    const registry = freshReads(queryClient)
    const pushed = liveProgress(queryClient)
    // A socket of an earlier history no longer speaks for the page, even to require an update.
    const generation = gate?.generation()

    const sameHistory = () => gate === undefined || gate.generation() === generation

    /** The server speaks a newer protocol: stop for good and refuse every write from now on. */
    const requireUpdate = () => {
      if (!sameHistory()) {
        return
      }
      setHealth({ state: 'update_required', observedAt: Date.now() })
      stopped = true
      clearInterval(deadline)
      pushed.clear()
      registry.noteCoverageLost()
      gate?.latch('update_required')
    }

    /**
     * A retired socket's close: it no longer reconnects or covers anything, but a protocol
     * mismatch still latches the page, which the replacement may not report before a write.
     */
    const retiredClose = (event: { code: number }) => {
      if (event.code === 1002 && sameHistory()) {
        gate?.latch('update_required')
      }
    }

    /** The scope's reconcilable reads: its server reads and its open session briefs. */
    const scopeReads = (): Query[] => {
      const prefix = serverQueryKey(scope)
      return queryClient
        .getQueryCache()
        .getAll()
        .filter((query) => {
          const key = query.queryKey
          const head = key[0] === 'session-brief' ? ['intake', ...key.slice(1, prefix.length)] : key
          return prefix.every((segment, index) => head[index] === segment)
        })
    }

    /**
     * What a signal makes stale. Pushed lines can't be shown over a read that failed or paused, so
     * such a mounted read is due again as if they hadn't been pushed. That is decided once, before
     * anything is stamped or cancelled, so a stamped read is always one that is read again.
     */
    const relevanceFor = (signal: LiveSignal) => {
      if (signal.kind !== 'changed' || !signal.statusPushed) {
        return (queryKey: QueryKey) => relevanceOf(queryKey, signal)
      }
      const unusable = new Set(
        scopeReads()
          .filter(
            (query) =>
              query.isActive() &&
              (query.state.status === 'error' ||
                query.state.fetchStatus === 'paused' ||
                registry.unavailableSinceRead(query.queryKey)),
          )
          .map((query) => query.queryHash),
      )

      return (queryKey: QueryKey) =>
        relevanceOf(
          queryKey,
          unusable.has(hashKey(queryKey)) ? { ...signal, statusPushed: false } : signal,
        )
    }

    /** Adds every read the signal makes stale to the debounced pass. */
    const collect = (relevanceTo: (queryKey: QueryKey) => Relevance) => {
      for (const query of scopeReads()) {
        const relevance = relevanceTo(query.queryKey)
        if (!relevance.command && !relevance.display) {
          continue
        }
        const held = pending.get(query.queryHash)
        pending.set(query.queryHash, {
          queryKey: query.queryKey,
          command: relevance.command || held?.command === true,
        })
      }
    }

    // A frame says saved state changed: each relevant read is stamped now, so commands with no
    // revision wait for a read started after it, not from when reconciliation gets to run.
    const hinted = (signal: LiveSignal, cursor?: { stream_id: string; sequence: string }) => {
      if (stopped) {
        return
      }
      const relevance = relevanceFor(signal)
      registry.noteHint(
        relevance,
        signal.kind === 'boundary',
        cursor && { streamId: cursor.stream_id, sequence: BigInt(cursor.sequence) },
      )
      collect(relevance)
      reconcile()
    }

    /** Coverage changed under every read: stamp them all as a boundary and reconcile them all. */
    const boundary = () => {
      pushed.clear()
      registry.noteCoverageLost()
      collect((queryKey) => relevanceOf(queryKey, { kind: 'boundary' }))
    }

    /**
     * The socket stopped covering this scope: every read is stamped, so nothing verified before
     * the loss lets a revisionless command through, and polling starts before a new socket.
     */
    const lost = () => {
      clearInterval(deadline)
      socket = undefined
      boundary()
      refreshBootstrap()
      schedule()
      reconcile()
    }

    /** Retires a socket that missed its last-frame deadline, without waiting for its close. */
    const expire = (current: WebSocket) => {
      current.onmessage = null
      current.onclose = retiredClose
      current.onerror = null
      current.close()
      lost()
    }

    /** True once the live socket has gone `LIVE_UPDATE_FRESH_MS` with no frame; it is then retired. */
    const checkDeadline = () => {
      const current = socket
      if (stopped || !current || Date.now() - lastFrame <= LIVE_UPDATE_FRESH_MS) {
        return false
      }
      expire(current)
      return true
    }

    const reconcile = () => {
      if (stopped || invalidate !== undefined) {
        return
      }
      invalidate = setTimeout(() => {
        invalidate = undefined
        refreshRetainedReads()
      }, 100)
    }

    /**
     * Reconciles every read in scope, for a foreground check or a replaced subscription. A read
     * started before it never stands for now, as with `ready`.
     */
    const reconcileAll = () => hinted({ kind: 'boundary' })

    // Each key is reconciled on its own, so a slow read never holds back another key's refresh.
    const refreshRetainedReads = () => {
      if (gate?.blocked() === 'no_access') {
        // Reads would only queue up; the subscription made once access returns reads them again.
        return
      }
      const due = [...pending.entries()]
      pending.clear()
      for (const [hash, { queryKey, command }] of due) {
        const query = queryClient.getQueryCache().get(hash)
        // A read with a server-side effect is refreshed only by its owner, or by the settings below.
        if (query && query.meta?.liveReconcile === undefined && refetchable(queryKey, query.meta)) {
          refreshRetainedRead(queryKey, hash, command)
        }
      }
    }

    // The agent settings changed, or a `ready` stands in for a frame saying so: a read that follows
    // them is dropped at once if it is out, so its earlier answer is never shown, and read again.
    const refreshSettingsReads = () => {
      for (const query of scopeReads()) {
        if (query.meta?.liveReconcile === 'agent-settings') {
          void cancelVerified(
            queryClient,
            { queryKey: query.queryKey, exact: true },
            { silent: true },
          )
          refreshRetainedRead(query.queryKey, query.queryHash, true)
        }
      }
    }

    const fetching = (hash: string) =>
      queryClient.getQueryCache().get(hash)?.state.fetchStatus === 'fetching'

    /** Resolves once the key has no read in flight. */
    const idle = (hash: string) =>
      new Promise<void>((resolve) => {
        if (!fetching(hash)) {
          resolve()
          return
        }
        const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
          if (event.query.queryHash === hash && !fetching(hash)) {
            unsubscribe()
            resolve()
          }
        })
      })

    /**
     * One pass per key. A read in flight is joined, not cancelled, so a replacement started after
     * the hint survives; if the read that settles predates the hint, one follow-up reads again.
     * Hints during the pass queue one more pass.
     */
    const refreshRetainedRead = (queryKey: QueryKey, hash: string, command: boolean) => {
      const running = reconciling.get(hash)
      if (running) {
        running.queued = true
        running.command ||= command
        return
      }
      const pass = { queued: true, command }
      reconciling.set(hash, pass)
      void (async () => {
        try {
          while (pass.queued && !stopped) {
            pass.queued = false
            const tracked = registry.tracked(queryKey)

            const current = () =>
              registry.adoptedAfterHint(queryKey) && registry.adoptedAfterCommand(queryKey)

            // A read that started after every hint so far (an owner's, or this pass's follow-up)
            // settled the hints queued during it, whether it succeeded or failed; a failure is
            // its owner's to retry.
            if (tracked && !fetching(hash) && (current() || registry.failedAfterHint(queryKey))) {
              continue
            }
            // `noteHint` fenced a tracked read already; an untracked one is cancelled here, so its
            // pre-hint result is never adopted as current.
            if (pass.command && !tracked) {
              await cancelVerified(queryClient, { queryKey, exact: true }, { silent: true })
            }
            pass.command = false
            await queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false })
            await idle(hash)
            // Follow up until the adopted read is current for display (cursor coverage counts) and
            // started after the command cutoff (it doesn't). A post-hint failure is its owner's.
            if (
              !stopped &&
              tracked &&
              !pass.queued &&
              !current() &&
              !registry.failedAfterHint(queryKey)
            ) {
              await queryClient.invalidateQueries(
                { queryKey, exact: true },
                { cancelRefetch: false },
              )
            }
          }
        } finally {
          reconciling.delete(hash)
        }
      })()
    }

    const connect = () => {
      if (stopped || !csrfToken || typeof WebSocket === 'undefined') {
        setHealth({ state: 'polling', observedAt: Date.now() })
        return
      }
      setHealth({ state: 'connecting', observedAt: Date.now() })
      try {
        const url = new URL('/api/v1/live', scope.origin)
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
        socket = new WebSocket(url)
      } catch {
        schedule()
        return
      }
      const current = socket
      // Bindings this socket's own `ready` accepted; the resume cursors don't check its frames.
      let bindings: LiveReadyCursorDto[] | undefined
      const progress = new ProgressBuffer()
      lastFrame = Date.now()
      current.onopen = () => {
        if (stopped) {
          current.close()
          return
        }
        current.send(
          JSON.stringify({
            type: 'subscribe',
            protocol: LIVE_PROTOCOL,
            csrf_token: csrfToken,
            cursors: cursors.current.map(({ stream_id, sequence }) => ({ stream_id, sequence })),
          }),
        )
      }
      current.onmessage = (event) => {
        // A frame after the deadline arrives on a socket that no longer covers the scope, and
        // one after a boundary describes the earlier history.
        if (stopped || !sameHistory() || gate?.boundary() || checkDeadline()) {
          return
        }
        try {
          const frame = parseLiveFrame(event.data)
          lastFrame = Date.now()
          setHealth((previous) =>
            previous.state === 'live' ? { state: 'live', observedAt: lastFrame } : previous,
          )
          if (frame.type === 'ready') {
            refuseRepeatedStreams(frame.cursors)
            if (frame.history_id) {
              gate?.observeHistory(frame.history_id)
            }
            // This page's cursors only ever come from this server, so a lower head means the
            // stream's history moved backwards even under the same id.
            if (!gate?.boundary() && headsRegressed(cursors.current, frame.cursors)) {
              gate?.markBoundary()
            }
            if (gate?.boundary()) {
              // The Effect retires this socket; its frames no longer describe this page's state.
              stopped = true
              return
            }
            // A replacement can drop a stream or move one past a window no frame described,
            // so nothing read under the earlier bindings stays proven.
            if (bindings) {
              boundary()
            }
            progress.clear()
            pushed.clear()
            bindings = frame.cursors
            cursors.current = frame.cursors
            setTruncated(frame.truncated)
            setHealth({ state: 'live', observedAt: Date.now() })
            attempt = 0
            hinted({ kind: 'boundary' })
            refreshSettingsReads()
          } else if (frame.type === 'changed') {
            const previous = boundCursor(bindings, frame)
            previous.sequence = frame.sequence
            const { frames, complete } = progress.take(frame)
            // A reset can't list what changed: like `ready`, it reconciles the whole scope by start
            // order, with no cursor coverage.
            if (frame.reset) {
              pushed.clear()
              hinted({ kind: 'boundary' })
            } else {
              hinted(
                {
                  kind: 'changed',
                  batchId: frame.batch_id,
                  topics: frame.topics,
                  statusPushed: complete,
                },
                frame,
              )
              // After the stamps, so no line shows over a read the same window made stale.
              pushed.publish(frames)
            }
          } else if (frame.type === 'agent_settings') {
            // No batch owns the settings, so the frame has no cursor to check.
            hinted({ kind: 'agent_settings' })
            refreshSettingsReads()
          } else if (frame.type === 'progress') {
            // Shown only once the `changed` frame that covers it arrives.
            boundCursor(bindings, frame)
            progress.hold(frame)
          }
        } catch {
          requireUpdate()
          current.close(3002, 'invalid_frame')
        }
      }
      current.onerror = () => current.close()
      current.onclose = (event) => {
        if (stopped) {
          retiredClose(event)
          return
        }
        clearInterval(deadline)
        if (event.code === 1002) {
          requireUpdate()
          return
        }
        lost()
      }
      // Background tabs throttle this timer; frames, the foreground and dispatch check it too.
      deadline = setInterval(checkDeadline, 5000)
    }

    const schedule = () => {
      if (stopped) {
        return
      }
      setHealth({ state: 'polling', observedAt: Date.now() })
      clearTimeout(retry)
      retry = setTimeout(
        connect,
        Math.min(30000, 1000 * 2 ** Math.min(attempt++, 5)) + Math.random() * 250,
      )
    }

    onForeground.current = () => {
      if (!checkDeadline()) {
        reconcileAll()
      }
    }
    const unwatch = registry.watchCoverage(checkDeadline)
    connect()
    if (replaced.current) {
      // Fallback reads start now, so a read after the replacement can verify before its ready.
      replaced.current = false
      reconcileAll()
    }
    return () => {
      stopped = true
      clearTimeout(retry)
      clearTimeout(invalidate)
      clearInterval(deadline)
      onForeground.current = () => undefined
      unwatch()
      socket?.close()
      // A replacement (a rotated token or scope change) covers nothing until its own ready.
      pushed.clear()
      registry.noteCoverageLost()
      replaced.current = true
    }
  }, [scope, csrfToken, queryClient, refreshBootstrap, gate, updateRequired, historyChanged])
  let status = 'Connecting live updates…'
  if (connection === 'live') {
    status = 'Live updates connected'
  }
  if (connection === 'polling') {
    status = 'Live updates unavailable; checking saved state periodically'
  }
  if (connection === 'update_required') {
    status = 'Application update required. Save or discard unsaved work before reloading.'
  }
  const interval = connection === 'live' ? (truncated ? 15000 : false) : RETAINED_POLL_INTERVAL_MS
  return (
    <RetainedPollIntervalContext.Provider value={interval}>
      <UpdateHealthContext.Provider value={{ ...shownHealth, truncated }}>
        {showStatus && csrfToken && (
          <Small role="status" aria-live="polite">
            {status}
          </Small>
        )}
        {children}
      </UpdateHealthContext.Provider>
    </RetainedPollIntervalContext.Provider>
  )
}
