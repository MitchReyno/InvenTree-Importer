import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { validate, type MediaEditDto, type MediaSnapshotDto } from '@invimport/contracts'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import { readReplacingCancels } from '#/queries/fresh-reads'
import { useMountSignal } from '#/lifecycle/useMountSignal'
import { useDirtySources } from '#/operator/useDirtySources'
import { revisionAfter } from '#/operator/revision-after'
import { useRetainedCommand } from '#/operator/useRetainedCommand'
import type { MediaClient } from './types'
import { useServerScope, useRetainedPollInterval } from '#/context'

/** `readConfirmed`: the caller has just completed a fresh read in the same handler. */
interface MediaCommandOptions {
  readConfirmed?: boolean
}

/**
 * What one media command did: confirmed, sent but unconfirmed (its intent is kept for an exact
 * retry), or not done (refused before sending, or definitely refused by the server).
 */
export type MediaCommandOutcome = 'saved' | 'unconfirmed' | 'not_sent'

type MediaChange = MediaEditDto['change']

export function useEvidenceWorkspace(
  batchId: string,
  client: MediaClient,
  disabled: boolean,
  onDirtyChange: (dirty: boolean) => void,
) {
  const scope = useServerScope()
  const cache = useQueryClient()
  const key = serverQueryKey(scope, 'media', batchId)
  const pollInterval = useRetainedPollInterval()
  // Shares the media key with the Map and Images, so its requests are tracked like theirs.
  const mediaRead = useFreshRead({
    queryKey: key,
    queryFn: () => client.snapshot(batchId),
    refetchInterval: pollInterval,
  })
  const query = mediaRead.query
  const mountSignal = useMountSignal()
  const refetch = query.refetch
  const readMedia = useCallback(
    (signal: AbortSignal) =>
      readReplacingCancels({
        client: cache,
        queryKey: serverQueryKey(scope, 'media', batchId),
        read: async () => {
          const result = await refetch({ throwOnError: true })
          if (!result.data) {
            throw new Error('media_snapshot_missing')
          }
          return result.data
        },
        signal,
      }),
    [cache, refetch, scope, batchId],
  )
  // The first accepted snapshot needs a read this workspace saw start, not one it joined (such as
  // the cached Capture view's); after that, receipts and their rereads keep it current.
  const [verifiedOnce, setVerifiedOnce] = useState(false)
  if (!verifiedOnce && mediaRead.verified) {
    setVerifiedOnce(true)
  }
  const drafts = useDirtySources(onDirtyChange)
  const accepted = useRef<MediaSnapshotDto | undefined>(undefined)
  const [snapshot, setSnapshot] = useState<MediaSnapshotDto>()
  // The editor waiting on the retained request, closed once it is confirmed.
  const onRetainedConfirmed = useRef<(() => void) | null>(null)
  const [error, setError] = useState('')
  // `hold` alone writes these: the files selected, for handlers and for rendering, and the revision
  // they were selected on.
  const selection = useRef<string[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const selectionRevision = useRef<string | null>(null)
  // The request behind the retained intent, so its exact retry can update the selection as the
  // first send would have.
  const retainedInput = useRef<MediaEditDto | null>(null)
  const command = useRetainedCommand((input: MediaEditDto, requestKey: string) =>
    client.edit(batchId, input, requestKey),
  )
  const readFailed = mediaRead.phase === 'failed'
  const unavailable = readFailed || !query.isFetchedAfterMount || !verifiedOnce
  // The sources live in a ref, so whether any draft is dirty is what reruns the adoption below.
  const { dirty: anyDraft, forSource, hasOtherSources } = drafts

  /** Selects the files among these that are in the batch; with none left, nothing is held. */
  const hold = useCallback(
    (ids: string[], revision: string | null) => {
      const present = new Set(accepted.current?.evidence.map((item) => item.id))
      const held = ids.filter((id) => present.has(id))
      selection.current = held
      selectionRevision.current = held.length ? revision : null
      setSelected(held)
      forSource('selection')(held.length > 0)
    },
    [forSource],
  )

  /** Shows a snapshot; a selected file it no longer has leaves the selection for good. */
  const adopt = useCallback(
    (value: MediaSnapshotDto) => {
      accepted.current = value
      setSnapshot(value)
      if (selection.current.length) {
        hold(selection.current, selectionRevision.current)
      }
    },
    [hold],
  )

  useEffect(() => {
    const behindReceipt =
      accepted.current &&
      query.data &&
      BigInt(query.data.revision) < BigInt(accepted.current.revision)
    if (!unavailable && query.data && !behindReceipt && !hasOtherSources('crop')) {
      adopt(query.data)
    }
  }, [query.data, unavailable, anyDraft, hasOtherSources, adopt])

  function accept(value: MediaSnapshotDto) {
    adopt(value)
    cache.setQueryData(key, value)
  }

  /** Reads media again, waiting through a live update's cancel for the read that replaced it. */
  function fresh() {
    return readMedia(mountSignal())
  }

  /**
   * A remove or restore leaves the membership the operator selected as it was, apart from the
   * files removed. When it was sent at the selection's own revision, the selection carries on at
   * the one the change made; otherwise it keeps its revision, so it never takes in another change.
   * The answer's own revision can be later: a retry is answered with the batch as it is by then.
   */
  function rebaseSelection(input: MediaEditDto | null) {
    const change = input?.change
    if (change?.kind !== 'remove' && change?.kind !== 'restore') {
      return
    }
    const removed = change.kind === 'remove' ? change.evidence_ids : []
    const kept = selection.current.filter((id) => !removed.includes(id))
    const own = input?.expected_revision === selectionRevision.current
    hold(kept, own ? revisionAfter(input!.expected_revision) : selectionRevision.current)
  }

  async function confirmed(value: MediaSnapshotDto | null, input: MediaEditDto | null) {
    drafts.forSource('command')(command.hasPendingIntent())
    if (!command.hasPendingIntent()) {
      retainedInput.current = null
    }
    if (!value) {
      return false
    }
    accept(value)
    rebaseSelection(input)
    const close = onRetainedConfirmed.current
    onRetainedConfirmed.current = null
    close?.()
    try {
      await fresh()
    } catch {
      setError(
        'Change saved. The subsequent read failed; the saved receipt is retained. Refresh saved evidence to recover.',
      )
    }
    return true
  }

  /**
   * Sends one change. A confirmed read overrides render-time `unavailable`, which may describe an
   * earlier failed poll. Another change's retained intent refuses it before sending, so an
   * `unconfirmed` outcome is always this change's.
   */
  async function send(
    change: MediaChange,
    revision = snapshot?.revision,
    onConfirmed?: () => void,
    { readConfirmed = false }: MediaCommandOptions = {},
  ): Promise<MediaCommandOutcome> {
    const readUnavailable = unavailable && !readConfirmed
    if (disabled || readUnavailable || command.busy || command.hasPendingIntent() || !revision) {
      return 'not_sent'
    }
    const input = { expected_revision: revision, change }
    try {
      validate('MediaEdit', input)
    } catch {
      setError('Check the evidence name, note or selection before saving.')
      return 'not_sent'
    }
    setError('')
    drafts.forSource('command')(true)
    onRetainedConfirmed.current = onConfirmed ?? null
    retainedInput.current = input
    const saved = await confirmed(await command.submit(input), input)
    if (saved) {
      return 'saved'
    }
    return command.hasPendingIntent() ? 'unconfirmed' : 'not_sent'
  }

  async function edit(
    change: MediaChange,
    revision = snapshot?.revision,
    onConfirmed?: () => void,
    options: MediaCommandOptions = {},
  ) {
    return (await send(change, revision, onConfirmed, options)) === 'saved'
  }

  function select(ids: string[], revision = snapshot?.revision) {
    hold(ids, selection.current.length ? selectionRevision.current : (revision ?? null))
  }

  async function move(
    ids: string[],
    groupId: string | null,
    revision = selectionRevision.current ?? snapshot?.revision,
    options: MediaCommandOptions = {},
  ) {
    const current = accepted.current
    if (ids.length > 200) {
      setError('Select at most 200 evidence items for one atomic move.')
      return 'unconfirmed' as const
    }
    if (!current || !ids.length) {
      return 'unconfirmed' as const
    }
    if (ids.every((id) => current.evidence.find((item) => item.id === id)?.group_id === groupId)) {
      return 'unchanged' as const
    }
    select(ids, revision ?? undefined)
    const saved = await edit(
      { kind: 'move_many', evidence_ids: ids, group_id: groupId },
      revision ?? undefined,
      undefined,
      options,
    )
    if (saved) {
      select([])
    }
    return saved ? ('saved' as const) : ('unconfirmed' as const)
  }

  async function reconcile() {
    if (command.hasPendingIntent()) {
      return
    }
    try {
      const value = await fresh()
      accept(value)
      hold(selection.current, value.revision)
      setError('')
    } catch {
      setError('Could not reload current membership. Selection and revision are preserved.')
    }
  }

  // Crop owns its exact recipe, derivation identifier and request key.
  async function saveCrop(input: MediaEditDto, requestKey: string) {
    if (disabled || unavailable) {
      throw new Error('current_media_read_required')
    }
    const value = await client.edit(batchId, input, requestKey)
    accept(value)
    try {
      await fresh()
    } catch {
      setError('Crop request saved. Refresh saved evidence to recover the read.')
    }
  }

  const refresh = useCallback(() => readMedia(mountSignal()), [readMedia, mountSignal])

  return {
    snapshot,
    query,
    unavailable,
    /** The read failed or paused; until the first read lands commands wait without saying so. */
    readFailed,
    drafts,
    error,
    setError,
    command,
    edit,
    send,
    /** The last accepted snapshot, as a handler reads it after awaiting a command. */
    current: () => accepted.current,
    selected,
    /** The revision the selection was made on, which every command on it is sent against. */
    selectedRevision: () => selectionRevision.current,
    select,
    move,
    reconcile,
    saveCrop,
    refresh,
    accept,
    retry: async () => {
      const input = retainedInput.current
      const change = input?.change
      const saved = await confirmed(await command.retry(), input)
      // A retried move confirms the selection it moved; a remove or restore rebased it above.
      if (saved && change?.kind !== 'remove' && change?.kind !== 'restore') {
        select([])
      }
      return Boolean(saved)
    },
    discard: () => {
      if (!command.busy) {
        command.discard()
        retainedInput.current = null
        onRetainedConfirmed.current = null
        drafts.forSource('command')(false)
      }
    },
  }
}
