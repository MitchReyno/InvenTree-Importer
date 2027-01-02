import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { validate, type MediaEditDto, type MediaSnapshotDto } from '@invimport/contracts'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import { freshReads, readReplacingCancels } from '#/queries/fresh-reads'
import { useMountSignal } from '#/lifecycle/useMountSignal'
import { useDirtySources } from '#/operator/useDirtySources'
import { revisionAfter } from '#/operator/revision-after'
import { useRetainedCommand } from '#/operator/useRetainedCommand'
import type { MediaClient } from './types'
import { useServerScope, useRetainedPollInterval } from '#/context'

interface MediaCommandOptions {
  /** The caller has just completed a fresh read in the same handler. */
  readConfirmed?: boolean
  /** What to say if this request is refused with each code. It can't depend on what changes later. */
  refusals?: Readonly<Record<string, string>>
}

/** A request awaiting its answer. What it does when answered goes with it, so no other can. */
interface SentEdit {
  input: MediaEditDto
  /** Says that the read after it failed. */
  report: (message: string) => void
  refusals: Readonly<Record<string, string>> | undefined
}

/**
 * What one media command did: confirmed, sent but unconfirmed (its intent is kept for an exact
 * retry), or not done (refused before sending, or definitely refused by the server).
 */
export type MediaCommandOutcome = 'saved' | 'unconfirmed' | 'not_sent'

type MediaChange = MediaEditDto['change']

/**
 * The files selected and the revision the operator saw them at. `choice` is new each time the
 * operator changes the files, so a reload that ends later can tell if it is still this one.
 */
interface Selection {
  ids: string[]
  revision: string
  choice: symbol
}

function sameFiles(left: string[], right: string[]) {
  return left.length === right.length && left.every((id) => right.includes(id))
}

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
        after: freshReads(cache).nextOrder(),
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
  const [error, setErrorText] = useState('')
  // The latest command or reload to start, the only one whose failed read may still be reported.
  const reporting = useRef<symbol | null>(null)
  // Written by `hold` alone: the selection for handlers, and its files for rendering.
  const selection = useRef<Selection | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  // Behind the retained intent, so its exact retry settles the selection as the first send would.
  const retained = useRef<SentEdit | null>(null)
  const command = useRetainedCommand((input: MediaEditDto, requestKey: string) =>
    client.edit(batchId, input, requestKey),
  )
  const readFailed = mediaRead.phase === 'failed'
  const unavailable = readFailed || !query.isFetchedAfterMount || !verifiedOnce
  // The sources live in a ref, so whether any draft is dirty is what reruns the adoption below.
  const { dirty: anyDraft, forSource, hasOtherSources } = drafts

  /** Selects those of the files that are in the batch, or nothing when none is. */
  const hold = useCallback(
    (next: Selection | null) => {
      const present = new Set(accepted.current?.evidence.map((item) => item.id))
      const ids = next?.ids.filter((id) => present.has(id)) ?? []
      selection.current = next && ids.length ? { ...next, ids } : null
      setSelected(ids)
      forSource('selection')(ids.length > 0)
    },
    [forSource],
  )

  /** Shows a snapshot, unless a newer one is shown. Files it no longer has leave the selection. */
  const adopt = useCallback(
    (value: MediaSnapshotDto) => {
      if (accepted.current && BigInt(value.revision) < BigInt(accepted.current.revision)) {
        return false
      }
      accepted.current = value
      setSnapshot(value)
      if (selection.current) {
        hold(selection.current)
      }
      return true
    },
    [hold],
  )

  useEffect(() => {
    if (!unavailable && query.data && !hasOtherSources('crop')) {
      adopt(query.data)
    }
  }, [query.data, unavailable, anyDraft, hasOtherSources, adopt])

  function accept(value: MediaSnapshotDto) {
    if (adopt(value)) {
      cache.setQueryData(key, value)
    }
  }

  /**
   * Shows a message at once, so no read that started before it can replace it. A refused command
   * always reports this way.
   */
  function setError(message: string) {
    reporting.current = null
    setErrorText(message)
  }

  /** Clears the message, and returns how a failed read reports until something newer has spoken. */
  function startReporting() {
    const mine = Symbol('reporting')
    reporting.current = mine
    setErrorText('')
    return (message: string) => {
      if (reporting.current === mine) {
        setErrorText(message)
      }
    }
  }

  /** Reads media again, waiting through a live update's cancel for the read that replaced it. */
  function fresh() {
    return readMedia(mountSignal())
  }

  /**
   * A confirmed move clears the selection, which is what it moved: nothing can be selected while it
   * is sent or unconfirmed. After any other change the selection carries on at the revision that
   * change made if it was sent at the selection's own, and otherwise keeps its own, so it never
   * takes in another change. The answer's revision can be later: a retry is answered with the batch
   * as it is by then.
   */
  function settleSelection({ change, expected_revision: sentAt }: MediaEditDto) {
    const held = selection.current
    if (!held || change.kind === 'move_many') {
      hold(null)
      return
    }
    const removed = change.kind === 'remove' ? change.evidence_ids : []
    hold({
      ...held,
      ids: held.ids.filter((id) => !removed.includes(id)),
      revision: sentAt === held.revision ? revisionAfter(sentAt) : held.revision,
    })
  }

  async function confirmed(value: MediaSnapshotDto | null, sent: SentEdit) {
    drafts.forSource('command')(command.hasPendingIntent())
    if (!command.hasPendingIntent()) {
      retained.current = null
    }
    if (!value) {
      const code = command.failureNow()?.code
      const said = code && !command.hasPendingIntent() ? sent.refusals?.[code] : undefined
      if (said) {
        // Said here in place of the command's general message.
        command.discard()
        setError(said)
      }
      return false
    }
    accept(value)
    settleSelection(sent.input)
    const close = onRetainedConfirmed.current
    onRetainedConfirmed.current = null
    close?.()
    // Not waited for: a caller acts on what was saved, before anything else can happen.
    void fresh().catch(() =>
      sent.report(
        'Change saved. The subsequent read failed; the saved receipt is retained. Refresh saved evidence to recover.',
      ),
    )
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
    { readConfirmed = false, refusals }: MediaCommandOptions = {},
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
    const report = startReporting()
    drafts.forSource('command')(true)
    onRetainedConfirmed.current = onConfirmed ?? null
    const sent = { input, report, refusals }
    retained.current = sent
    const saved = await confirmed(await command.submit(input), sent)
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

  /** The revision a command on these files acts on: the selection's if they are the selection. */
  function revisionFor(ids: string[]) {
    const held = selection.current
    return held && sameFiles(held.ids, ids) ? held.revision : snapshot?.revision
  }

  function select(ids: string[], revision = snapshot?.revision) {
    const at = selection.current?.revision ?? revision
    hold(at ? { ids, revision: at, choice: Symbol('selection') } : null)
  }

  async function move(
    ids: string[],
    groupId: string | null,
    revision = revisionFor(ids),
    options: MediaCommandOptions = {},
  ) {
    const current = accepted.current
    if (ids.length > 200) {
      setError('Select at most 200 evidence items for one atomic move.')
      return 'unconfirmed' as const
    }
    if (!current || !ids.length || !revision) {
      return 'unconfirmed' as const
    }
    if (ids.every((id) => current.evidence.find((item) => item.id === id)?.group_id === groupId)) {
      return 'unchanged' as const
    }
    const held = selection.current
    const choice = held && sameFiles(held.ids, ids) ? held.choice : Symbol('selection')
    hold({ ids, revision, choice })
    const change = { kind: 'move_many' as const, evidence_ids: ids, group_id: groupId }
    const saved = await edit(change, revision, undefined, options)
    return saved ? ('saved' as const) : ('unconfirmed' as const)
  }

  async function reconcile() {
    if (command.hasPendingIntent()) {
      return
    }
    const reloading = selection.current?.choice
    const report = startReporting()
    try {
      accept(await fresh())
      const held = selection.current
      // Files chosen while it ran were chosen before the operator saw what it read.
      if (held && held.choice === reloading && accepted.current) {
        hold({ ...held, revision: accepted.current.revision })
      }
    } catch {
      report('Could not reload current membership. Selection and revision are preserved.')
    }
  }

  // Crop owns its exact recipe, derivation identifier and request key.
  async function saveCrop(input: MediaEditDto, requestKey: string) {
    if (disabled || unavailable) {
      throw new Error('current_media_read_required')
    }
    const report = startReporting()
    const value = await client.edit(batchId, input, requestKey)
    accept(value)
    try {
      await fresh()
    } catch {
      report('Crop request saved. Refresh saved evidence to recover the read.')
    }
  }

  const refresh = useCallback(() => readMedia(mountSignal()), [readMedia, mountSignal])

  /** The operator's own Refresh, which says so when it fails. */
  async function refreshSaved() {
    const report = startReporting()
    try {
      return await refresh()
    } catch {
      report('Refresh failed. Local drafts are preserved.')
      return null
    }
  }

  return {
    snapshot,
    query,
    unavailable,
    /** The read failed or paused; until the first read lands commands wait without saying so. */
    readFailed,
    drafts,
    error,
    command,
    edit,
    send,
    /** The last accepted snapshot, as a handler reads it after awaiting a command. */
    current: () => accepted.current,
    selected,
    /** The revision the selection was made on, which every command on it is sent against. */
    selectedRevision: () => selection.current?.revision ?? null,
    revisionFor,
    select,
    move,
    reconcile,
    saveCrop,
    refresh,
    refreshSaved,
    accept,
    retry: async () => {
      const sent = retained.current
      if (!sent) {
        return false
      }
      const again = { ...sent, report: startReporting() }
      return confirmed(await command.retry(), again)
    },
    discard: () => {
      if (!command.busy) {
        command.discard()
        retained.current = null
        onRetainedConfirmed.current = null
        drafts.forSource('command')(false)
      }
    },
  }
}
