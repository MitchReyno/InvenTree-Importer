import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useIntakeConnection } from '#/context/IntakeConnection'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ConnectionStatusDto, InventoryCredentialDto } from '@invimport/contracts'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import { useRecoveryInterval } from '#/queries/useFreshRead'
import { useNow } from '#/browser/useNow'
import { useOnForeground } from '#/browser/useOnForeground'
import { assertHeaderScope, HEADER_POLL_MS, OCCUPANCY_VERIFY_MS, unobserved } from './observations'
import type { HeaderClient } from './types'
// Leaf modules, not the barrel: the barrel's HeaderObservationsContext imports this hook.
import { useRetainedPollInterval } from '#/context/LiveUpdatesContext'
import { useServerScope } from '#/context/ServerScopeContext'

/** The token source a read reported, when it reported one. */
function readCredential(target: ConnectionStatusDto['target'] | undefined) {
  if (!target?.credential_source) {
    return undefined
  }
  return {
    credential_source: target.credential_source,
    credential_saved_at: target.credential_saved_at ?? null,
  } satisfies InventoryCredentialDto
}

function confirmsRecovery(target: ConnectionStatusDto['target'], before: string | null) {
  return (
    target.state === 'unconfigured' ||
    Boolean(target.observed_at && (!before || Date.parse(target.observed_at) > Date.parse(before)))
  )
}

export function useHeaderObservations(client: HeaderClient, batchId?: string) {
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const now = useNow(1000)
  const poll = useRetainedPollInterval()
  const intake = useIntakeConnection()
  const recoveredAt = intake?.recoveredAt ?? 0
  const currentRecovery = useRef(recoveredAt)
  useLayoutEffect(() => {
    currentRecovery.current = recoveredAt
  }, [recoveredAt])
  const confirmedRecovery = useRef(0)
  const baseline = useRef<{ recovery: number; observedAt: string | null } | null>(null)
  // Counts token commands, so a check sent before one can't describe the token after it.
  const tokenCommands = useRef(0)
  const connectionKey = serverQueryKey(scope, 'header-connection')
  // Numbers every forced check as it is sent, recovery's and the operator's alike, so a check
  // answering after one sent later never replaces it.
  const checksSent = useRef(0)
  const checkPublished = useRef(0)

  /** The fence a forced check is published under, taken as it is sent. */
  function sendCheck() {
    return {
      sent: ++checksSent.current,
      sentAfter: tokenCommands.current,
      recovery: currentRecovery.current,
    }
  }

  /**
   * Publishes a forced check as the connection read, unless a token command, a newer recovery or
   * a check sent after it already came. A read already running is cancelled first. `adopt` runs
   * just before the result is written.
   */
  async function publishCheck(
    result: ConnectionStatusDto,
    fence: ReturnType<typeof sendCheck>,
    adopt?: () => void,
  ) {
    const current = () =>
      fence.sentAfter === tokenCommands.current &&
      fence.recovery === currentRecovery.current &&
      fence.sent > checkPublished.current

    if (!current()) {
      return false
    }
    await queryClient.cancelQueries({ queryKey: connectionKey })
    // A token command or recovery may have come while the cancel was awaited.
    if (!current()) {
      return false
    }
    checkPublished.current = fence.sent
    adopt?.()
    queryClient.setQueryData(connectionKey, result)
    return true
  }

  // Only reads, so live reconciliation may refresh it; the forced check belongs to recovery.
  const connection = useQuery({
    queryKey: connectionKey,
    queryFn: async () => {
      const result = await client.connection()
      assertHeaderScope(result, scope)
      return result
    },
    enabled: intake?.contact !== 'disconnected',
    refetchInterval: (query) => {
      const target = query.state.data?.target
      if (
        recoveredAt > confirmedRecovery.current ||
        query.state.status === 'error' ||
        !target ||
        target.state === 'unknown' ||
        (target.state === 'unavailable' && target.failure_code !== 'unauthorized')
      ) {
        return 4000
      }
      return HEADER_POLL_MS
    },
  })
  const recovering = recoveredAt > confirmedRecovery.current
  // Contact recovery's own check: it probes the target, so no hint, reconnect or foreground
  // return starts it; it runs, at its own cadence, only until a check confirms the recovery.
  useQuery({
    queryKey: serverQueryKey(scope, 'header-connection-recovery', String(recoveredAt)),
    queryFn: async ({ signal }) => {
      // Compare two server timestamps. Browser and target clocks need not agree.
      if (baseline.current?.recovery !== recoveredAt) {
        const initial = await client.connection()
        assertHeaderScope(initial, scope)
        signal.throwIfAborted()
        baseline.current = { recovery: recoveredAt, observedAt: initial.target.observed_at }
      }
      const before = baseline.current.observedAt
      const fence = { ...sendCheck(), recovery: recoveredAt }
      const result = await client.checkConnection()
      assertHeaderScope(result, scope)
      signal.throwIfAborted()
      if (!confirmsRecovery(result.target, before)) {
        const unconfirmed = { ...result, target: unobserved(result.target) }
        await publishCheck(unconfirmed, fence)
        return false
      }
      // Unpublished, the recovery stays unconfirmed and the next check runs.
      return publishCheck(result, fence, () => {
        confirmedRecovery.current = Math.max(confirmedRecovery.current, recoveredAt)
      })
    },
    enabled: intake?.contact !== 'disconnected' && recovering,
    refetchInterval: (query) => (query.state.data === true ? false : 4000),
    gcTime: 0,
    meta: { liveReconcile: false },
  })
  const confirm = intake?.confirm
  useEffect(() => {
    if (connection.isError) {
      confirm?.()
    }
  }, [confirm, connection.errorUpdatedAt, connection.isError])
  const workKey = serverQueryKey(scope, 'header-work', batchId ?? 'all')
  // Live hints cover this work; the timed read keeps it, and slot occupancy, current without one.
  const workInterval = poll === false ? OCCUPANCY_VERIFY_MS : poll
  const workRefetchInterval = useRecoveryInterval(workKey, true, workInterval)
  const work = useQuery({
    queryKey: workKey,
    // Numbered, so Resume can tell a read that started after the last live hint.
    queryFn: freshReads(queryClient).track(workKey, async () => {
      const result = await client.work(batchId ? { batch_id: batchId } : {})
      assertHeaderScope(result, scope)
      return result
    }),
    refetchInterval: workRefetchInterval,
  })
  // Resume waits on this read, so one that outlasts its deadline is unavailable, not updating.
  const workUnavailable =
    work.isError ||
    work.fetchStatus === 'paused' ||
    freshReads(queryClient).unavailableSinceRead(workKey)
  const [confirmed, setConfirmed] = useState<{ value: InventoryCredentialDto; at: number }>()
  // One shared check, so the server menu and Settings can't both send one; its result replaces
  // the connection read everywhere.
  const check = useMutation({
    mutationFn: async () => {
      const fence = { ...sendCheck(), recovery: recoveredAt }
      const result = await client.checkConnection()
      assertHeaderScope(result, scope)
      return { result, fence }
    },
    onSuccess: async ({ result, fence }) => {
      const { recovery } = fence
      await publishCheck(result, fence, () => {
        if (
          baseline.current?.recovery === recovery &&
          confirmsRecovery(result.target, baseline.current.observedAt)
        ) {
          confirmedRecovery.current = Math.max(confirmedRecovery.current, recovery)
        }
      })
    },
  })

  /**
   * Sends a token command straight to the server, never through a mutation that would keep the
   * token in a shared cache. Whatever the outcome, the server may have a new observation, so
   * the connection is read again.
   */
  async function tokenCommand(send: () => Promise<InventoryCredentialDto>) {
    const key = serverQueryKey(scope, 'header-connection')
    try {
      const receipt = await send()
      // At once, before any await, so no check sent before this can still publish.
      tokenCommands.current += 1
      // Kept apart from the read, so it shows even when no read has succeeded yet.
      setConfirmed({ value: receipt, at: Date.now() })
      await queryClient.cancelQueries({ queryKey: key })
      // The confirmed source shows at once; the old token's observation no longer applies.
      queryClient.setQueryData<ConnectionStatusDto>(key, (old) =>
        old ? { ...old, target: { ...unobserved(old.target), ...receipt } } : old,
      )
      return receipt
    } finally {
      tokenCommands.current += 1
      await queryClient.cancelQueries({ queryKey: key })
      void queryClient.invalidateQueries({ queryKey: key })
    }
  }

  function replaceToken(token: string) {
    return tokenCommand(() => client.replaceInventoryCredential({ token }))
  }

  function revertToken() {
    return tokenCommand(() => client.revertInventoryCredential())
  }

  useOnForeground(() => {
    if (intake?.contact !== 'disconnected') {
      void connection.refetch({ cancelRefetch: false })
    }
    void work.refetch()
  })
  // A confirmed command's source stands until a read made after it reports one.
  const reported = readCredential(connection.data?.target)
  const readSince = confirmed !== undefined && connection.dataUpdatedAt >= confirmed.at
  const credential = (readSince ? reported : undefined) ?? confirmed?.value ?? reported

  const disconnected = intake?.contact === 'disconnected'
  const scopedUnavailable =
    disconnected ||
    intake?.contact === 'degraded' ||
    Boolean(intake?.bootstrapFailed) ||
    connection.isError ||
    connection.fetchStatus === 'paused'
  const target =
    connection.isFetchedAfterMount &&
    intake?.contact !== 'checking' &&
    recoveredAt <= confirmedRecovery.current
      ? connection.data?.target
      : undefined
  return {
    now,
    disconnected,
    scopedUnavailable,
    target,
    connection,
    work,
    workUnavailable,
    check,
    credential,
    replaceToken,
    revertToken,
    intake,
  }
}
