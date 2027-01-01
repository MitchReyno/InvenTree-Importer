import { useLayoutEffect, useRef, useState } from 'react'
import { isMediaLabel, isMediaSourceSize, type MediaReceiptDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { useWriteGate } from '#/context'
import {
  HistoryChanged,
  isWriteGateError,
  UnqualifiedHistory,
  WritesBlocked,
} from '#/lifecycle/write-gate'
import { classifyFailure, refusedForAccess } from '#/operator/command-failure'
import { useMountedRef } from '#/lifecycle/useMountedRef'

export type UploadKind = 'photos' | 'document'

/**
 * waiting and uploading show "Uploading…"; preparing reads the result and moves it into its group.
 * paused stopped after a history-gate or unqualified failure and waits for Resume or Discard.
 * not_added and ungrouped are settled and only need dismissing; unconfirmed and unread are unsaved
 * work: an exact Retry, or a fresh read of a file the server already kept.
 */
export type UploadStatus =
  | 'waiting'
  | 'uploading'
  | 'preparing'
  | 'paused'
  | 'not_added'
  | 'unconfirmed'
  | 'unread'
  | 'ungrouped'

export interface UploadItem {
  /** Transient UI identity; file names are not unique. */
  id: string
  name: string
  groupId?: string
  /** The files picked together, which progress counts as one run. */
  pickId: string
  pickSize: number
  status: UploadStatus
  reason?: string
  /** The kept file's evidence, once the server has acknowledged it. */
  evidenceId?: string
}

interface UploadRequest {
  key: string
  revision: string
}

interface QueueEntry extends UploadItem {
  file: File
  /** The exact request last sent, kept for an identical Retry. */
  request?: UploadRequest
  receipt?: MediaReceiptDto
}

export interface UploadQueuePorts {
  /** Reads the batch's current media revision; each upload advances it. */
  currentRevision: () => Promise<string>
  upload: (file: File, key: string, revision: string) => Promise<MediaReceiptDto>
  /**
   * Adopts a receipt and moves the file into its group; false when the move was not saved.
   * `accessHeld` says whether the move may still be sent once the read before it is done.
   */
  finish: (
    receipt: MediaReceiptDto,
    groupId: string | undefined,
    accessHeld: () => boolean,
  ) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}

export interface UploadProgress {
  current: number
  total: number
}

export interface UploadQueue {
  /** Files still uploading or needing attention; a file in its group leaves the list. */
  items: UploadItem[]
  add: (files: File[], kind: UploadKind, groupId?: string) => void
  /** Files of any kind, such as a drop or a paste, typed one by one and counted as one run. */
  addMixed: (files: File[], groupId?: string) => void
  retry: (id: string) => void
  resume: (id: string) => void
  readAgain: (id: string) => void
  dismiss: (id: string) => void
  /** Drops "Added to Ungrouped" notices for files a read now shows in a group. */
  forgetPlaced: (evidence: { id: string; group_id: string | null }[]) => void
}

const ACCEPTED_TYPES: Record<UploadKind, string[]> = {
  photos: ['image/jpeg', 'image/png'],
  document: ['application/pdf'],
}

/** The kind a file's type makes it; an unsupported type is checked as a photo and refused. */
function kindOf(file: File): UploadKind {
  return ACCEPTED_TYPES.document.includes(file.type) ? 'document' : 'photos'
}

const ACTIVE: UploadStatus[] = ['waiting', 'uploading', 'preparing']
const UNSAVED: UploadStatus[] = [...ACTIVE, 'paused', 'unconfirmed', 'unread']

/**
 * "Uploading 2 of 3" for the files shown in one group, counting every file picked with those still
 * in progress, including any already added, refused or dismissed. Null once none is in progress.
 */
export function uploadProgress(items: UploadItem[]): UploadProgress | null {
  const active = items.filter((item) => ACTIVE.includes(item.status))
  if (!active.length) {
    return null
  }
  const picks = new Map(active.map((item) => [item.pickId, item.pickSize]))
  const total = [...picks.values()].reduce((sum, size) => sum + size, 0)
  return { current: total - active.length + 1, total }
}

const REFUSAL_REASONS: Record<string, string> = {
  media_capacity: 'The batch has reached its 200-file limit. Deleted files count towards it too.',
  batch_archived: 'Resume this batch before adding evidence.',
  revision_conflict: 'Evidence kept changing while it uploaded. Pick the file again.',
  current_revision_unread: 'Current saved evidence could not be read, so the file was not sent.',
}

function refusalReason(code: string | null) {
  return (code && REFUSAL_REASONS[code]) ?? 'The server did not accept this file.'
}

/** The client's own upload rules, so a bad file is refused here rather than left unconfirmed. */
function invalidReason(file: File, kind: UploadKind) {
  if (!ACCEPTED_TYPES[kind].includes(file.type) || !file.size) {
    return 'Choose a nonempty JPEG or PNG photo, or a PDF document.'
  }
  if (!isMediaSourceSize(file.size)) {
    return 'Files can be up to 20 MiB.'
  }
  if (!isMediaLabel(file.name)) {
    return 'Rename the file: its name must be 1 to 256 characters without control characters.'
  }
  return null
}

function visibleItem(entry: QueueEntry): UploadItem {
  return {
    id: entry.id,
    name: entry.name,
    groupId: entry.groupId,
    pickId: entry.pickId,
    pickSize: entry.pickSize,
    status: entry.status,
    reason: entry.reason,
    evidenceId: entry.evidenceId,
  }
}

type SendOutcome =
  | { kind: 'retained'; receipt: MediaReceiptDto }
  | { kind: 'refused'; code: string | null }
  | { kind: 'unconfirmed'; request: UploadRequest }
  | { kind: 'boundary'; unconfirmed: boolean; request?: UploadRequest }
  | { kind: 'stopped' }

const always = () => true

/**
 * Uploads picked files one at a time, because each upload advances the batch's media revision.
 * Each file keeps its own idempotency key; a lost response keeps the exact request for Retry.
 * Unmounting stops new requests and follow-up reads; one already sent finishes on its own.
 */
export function useUploadQueue(ports: UploadQueuePorts): UploadQueue {
  const gate = useWriteGate()
  const entries = useRef<QueueEntry[]>([])
  const [items, setItems] = useState<UploadItem[]>([])
  const running = useRef(false)
  // Whether access has held since the running queue started.
  const accessHeld = useRef(always)
  const reportedDirty = useRef(false)
  const mounted = useMountedRef()
  // Handlers and the running queue read the latest ports; a layout Effect keeps render pure.
  const latest = useRef(ports)
  useLayoutEffect(() => {
    latest.current = ports
  })

  function publish() {
    // After unmount the guard has already been released; a late result must not set it again.
    if (!mounted.current) {
      return
    }
    setItems(entries.current.map(visibleItem))
    const dirty = entries.current.some((entry) => UNSAVED.includes(entry.status))
    if (dirty !== reportedDirty.current) {
      reportedDirty.current = dirty
      latest.current.onDirtyChange(dirty)
    }
  }

  function update(id: string, change: Partial<QueueEntry>) {
    entries.current = entries.current.map((entry) =>
      entry.id === id ? { ...entry, ...change } : entry,
    )
    publish()
  }

  function remove(id: string) {
    entries.current = entries.current.filter((entry) => entry.id !== id)
    publish()
  }

  const hitBoundary = (error: unknown, dispatchedGen?: number) =>
    error instanceof HistoryChanged ||
    Boolean(
      gate &&
      (gate.boundary() || (dispatchedGen !== undefined && gate.generation() !== dispatchedGen)),
    )

  const haltsQueue = (error: unknown, dispatchedGen?: number) =>
    hitBoundary(error, dispatchedGen) ||
    isWriteGateError(error) ||
    Boolean(gate && gate.blocked() !== null)

  async function sendOnce(file: File, request: UploadRequest): Promise<SendOutcome> {
    const dispatchedGen = gate?.generation()
    try {
      const receipt = await latest.current.upload(file, request.key, request.revision)
      return { kind: 'retained', receipt }
    } catch (error) {
      if (hitBoundary(error, dispatchedGen)) {
        const unconfirmed = error instanceof HistoryChanged ? error.dispatched : true
        return {
          kind: 'boundary',
          unconfirmed,
          request: unconfirmed ? request : undefined,
        }
      }
      if (error instanceof UnqualifiedHistory) {
        return { kind: 'boundary', unconfirmed: true, request }
      }
      if (error instanceof WritesBlocked) {
        return { kind: 'boundary', unconfirmed: false }
      }
      if (refusedForAccess(error)) {
        return { kind: 'boundary', unconfirmed: false }
      }
      const failure = classifyFailure(error)
      if (failure.kind === 'uncertain') {
        return { kind: 'unconfirmed', request }
      }
      return {
        kind: 'refused',
        code: failure.kind === 'conflict' ? 'revision_conflict' : failure.code,
      }
    }
  }

  type RevisionRead =
    { kind: 'ok'; request: UploadRequest } | { kind: 'unreadable' } | { kind: 'boundary' }

  async function freshRequest(): Promise<RevisionRead> {
    const dispatchedGen = gate?.generation()
    try {
      const revision = await latest.current.currentRevision()
      if (!accessHeld.current()) {
        return { kind: 'boundary' }
      }
      return { kind: 'ok', request: { key: crypto.randomUUID(), revision } }
    } catch (error) {
      if (
        !haltsQueue(error, dispatchedGen) &&
        error instanceof IntakeRequestError &&
        error.status >= 400 &&
        error.status < 500
      ) {
        return { kind: 'unreadable' }
      }
      return { kind: 'boundary' }
    }
  }

  /** A revision refusal proves the file was not kept, so it is sent once more at a fresh revision. */
  async function send(entry: QueueEntry): Promise<SendOutcome> {
    let first: UploadRequest
    if (entry.request) {
      first = entry.request
    } else {
      const read = await freshRequest()
      if (read.kind === 'boundary') {
        return { kind: 'boundary', unconfirmed: false }
      }
      if (read.kind === 'unreadable') {
        return { kind: 'refused', code: 'current_revision_unread' }
      }
      first = read.request
    }
    const outcome = await sendOnce(entry.file, first)
    if (outcome.kind !== 'refused' || outcome.code !== 'revision_conflict') {
      return outcome
    }
    if (!mounted.current) {
      return { kind: 'stopped' }
    }
    const second = await freshRequest()
    if (!mounted.current) {
      return { kind: 'stopped' }
    }
    if (second.kind === 'boundary') {
      return { kind: 'boundary', unconfirmed: false }
    }
    if (second.kind === 'unreadable') {
      return { kind: 'refused', code: 'current_revision_unread' }
    }
    return sendOnce(entry.file, second.request)
  }

  async function finishEntry(id: string, receipt: MediaReceiptDto, groupId?: string) {
    update(id, {
      status: 'preparing',
      receipt,
      evidenceId: receipt.evidence_id,
      request: undefined,
    })
    const dispatchedGen = gate?.generation()
    try {
      const grouped = await latest.current.finish(receipt, groupId, accessHeld.current)
      if (hitBoundary(undefined, dispatchedGen)) {
        update(id, { status: 'unread' })
        return false
      }
      if (grouped) {
        remove(id)
      } else {
        update(id, { status: 'ungrouped' })
      }
      return true
    } catch (error) {
      update(id, { status: 'unread' })
      return !haltsQueue(error, dispatchedGen)
    }
  }

  async function process(entry: QueueEntry): Promise<boolean> {
    if (gate?.boundary() || (gate?.blocked() !== null && gate !== undefined)) {
      return false
    }
    // Lost since this run began: the rest waits to be resumed, even once access is back.
    if (!accessHeld.current()) {
      return false
    }
    // A kept file whose read failed is read again in turn, never uploaded again.
    if (entry.receipt) {
      return finishEntry(entry.id, entry.receipt, entry.groupId)
    }
    update(entry.id, { status: 'uploading', reason: undefined })
    const outcome = await send(entry)
    if (outcome.kind === 'stopped') {
      return false
    }
    if (outcome.kind === 'boundary') {
      const keptRequest = outcome.request ?? entry.request
      update(
        entry.id,
        (outcome.unconfirmed || entry.request !== undefined) && keptRequest
          ? { status: 'unconfirmed', request: keptRequest }
          : { status: 'paused', request: keptRequest },
      )
      return false
    }
    if (outcome.kind === 'unconfirmed') {
      update(entry.id, { status: 'unconfirmed', request: outcome.request })
      return true
    }
    if (outcome.kind === 'refused') {
      // TODO(#1730): a resend refused before the server's lookup says nothing of the first upload.
      update(entry.id, {
        status: 'not_added',
        request: undefined,
        reason: refusalReason(outcome.code),
      })
      return true
    }
    if (!mounted.current) {
      return false
    }
    return finishEntry(entry.id, outcome.receipt, entry.groupId)
  }

  function pauseWaiting() {
    if (!entries.current.some((entry) => entry.status === 'waiting')) {
      return
    }
    entries.current = entries.current.map((entry) =>
      entry.status === 'waiting'
        ? { ...entry, status: entry.receipt ? 'unread' : entry.request ? 'unconfirmed' : 'paused' }
        : entry,
    )
    publish()
  }

  async function drain() {
    if (running.current) {
      return
    }
    running.current = true
    accessHeld.current = gate?.watchAccess() ?? always
    try {
      let next = entries.current.find((entry) => entry.status === 'waiting')
      while (next && mounted.current) {
        if (!(await process(next))) {
          if (mounted.current) {
            pauseWaiting()
          }
          break
        }
        next = entries.current.find((entry) => entry.status === 'waiting')
      }
    } finally {
      running.current = false
    }
  }

  /** Queues files picked or dropped together as one run, each checked as the kind given for it. */
  function enqueue(files: File[], kinds: (file: File) => UploadKind, groupId?: string) {
    const pickId = crypto.randomUUID()
    const added = files.map((file): QueueEntry => {
      const reason = invalidReason(file, kinds(file))
      return {
        id: crypto.randomUUID(),
        name: file.name,
        groupId,
        pickId,
        pickSize: files.length,
        file,
        status: reason ? 'not_added' : 'waiting',
        reason: reason ?? undefined,
      }
    })
    if (!added.length) {
      return
    }
    entries.current = [...entries.current, ...added]
    publish()
    void drain()
  }

  function add(files: File[], kind: UploadKind, groupId?: string) {
    enqueue(files, () => kind, groupId)
  }

  function addMixed(files: File[], groupId?: string) {
    enqueue(files, kindOf, groupId)
  }

  function retry(id: string) {
    const entry = entries.current.find((item) => item.id === id)
    if (entry?.status !== 'unconfirmed') {
      return
    }
    update(id, { status: 'waiting' })
    void drain()
  }

  function resume(id: string) {
    const entry = entries.current.find((item) => item.id === id)
    if (entry?.status !== 'paused') {
      return
    }
    update(id, { status: 'waiting' })
    void drain()
  }

  function readAgain(id: string) {
    const entry = entries.current.find((item) => item.id === id)
    if (entry?.status !== 'unread') {
      return
    }
    update(id, { status: 'waiting' })
    void drain()
  }

  function dismiss(id: string) {
    const entry = entries.current.find((item) => item.id === id)
    if (
      entry?.status !== 'not_added' &&
      entry?.status !== 'ungrouped' &&
      entry?.status !== 'paused'
    ) {
      return
    }
    remove(id)
  }

  function forgetPlaced(evidence: { id: string; group_id: string | null }[]) {
    const grouped = new Set(
      evidence.filter((item) => item.group_id !== null).map((item) => item.id),
    )
    const placed = entries.current.filter(
      (entry) => entry.status === 'ungrouped' && entry.evidenceId && grouped.has(entry.evidenceId),
    )
    if (!placed.length) {
      return
    }
    entries.current = entries.current.filter((entry) => !placed.includes(entry))
    publish()
  }

  return { items, add, addMixed, retry, resume, readAgain, dismiss, forgetPlaced }
}
