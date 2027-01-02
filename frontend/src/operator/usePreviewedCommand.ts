import { useCallback, useEffect, useRef, useState } from 'react'
import type { FieldValues, UseFormWatch } from 'react-hook-form'
import type {
  CaptureSnapshotDto,
  OperatorImpactDto,
  OperatorOutcomeDto,
} from '@invimport/contracts'
import { isLaterRead } from '#/capture/later-read'
import { same } from '#/capture/replan'
import { useWriteGate } from '#/context'
import { WritesBlocked } from '#/lifecycle/write-gate'
import { classifyFailure, failureMessage } from './command-failure'
import { useRetainedCommand } from './useRetainedCommand'

/** How many newer batches one press previews before asking the operator to press again. */
const REREADS = 3

interface Preview<I> {
  input: I
  impact: OperatorImpactDto
  /** The batch it was previewed on, whose revision an apply sends. */
  batch: CaptureSnapshotDto
  /** Says the last apply was refused, until the next. */
  refused: string
  /** What changed since they began. */
  changed: string
  /** It came with either, so the form stays open until the operator deals with it. */
  noted: boolean
}

/** A preview of a command, or its apply with what the preview said it does. */
export type Sent =
  | { expected_revision: string; preview: true }
  | { expected_revision: string; preview: false; previewed: OperatorImpactDto }

interface Options<I, T extends FieldValues> {
  batch: CaptureSnapshotDto
  /** The batch the draft was begun on. */
  opened: CaptureSnapshotDto
  read: () => Promise<CaptureSnapshotDto>
  send: (input: I, sent: Sent, key: string) => Promise<OperatorOutcomeDto>
  /** The lots and Parts an input names. */
  names: (input: I) => string[]
  /** What the draft lacks on a batch, which stops its preview; empty when nothing. */
  missing?: (batch: CaptureSnapshotDto) => string
  watch: UseFormWatch<T>
}

const newest = (read: CaptureSnapshotDto | null, batch: CaptureSnapshotDto) =>
  read && read.id === batch.id && isLaterRead(read, batch) ? read : batch

/** Refusals of an apply that no longer does what its preview said. */
const MOVED_ON = new Set(['revision_conflict', 'impact_changed', 'region_changed'])

/** A newer read may be previewed instead. */
function isOutdated(error: unknown) {
  const { kind, code } = classifyFailure(error)
  return kind === 'conflict' || code === 'region_changed'
}

/** Why a preview failed, which saved nothing whether or not it was answered. */
function unpreviewed(error: unknown) {
  const failure = classifyFailure(error)
  if (failure.kind === 'conflict') {
    return 'The batch keeps changing. Try again.'
  }
  return failure.kind === 'uncertain'
    ? 'The change could not be previewed. Try again.'
    : failureMessage(failure)
}

/** The named lots and Parts that are not as they were, by label. */
function changedSince(opened: CaptureSnapshotDto, now: CaptureSnapshotDto, ids: string[]) {
  const find = ({ lots, parts }: CaptureSnapshotDto, id: string) =>
    lots.find((lot) => lot.id === id) ?? parts.find((part) => part.id === id)

  // Everything of its own counts: a note or an observation can change and leave its lot's revision.
  const facts = (read: CaptureSnapshotDto, id: string) => [
    find(read, id),
    read.notes.filter((note) => note.subject_id === id),
    read.context.filter((record) => record.subject_id === id),
    read.stock.lots.filter((stock) => stock.lot_id === id),
    read.evidence_observations.filter((observation) => observation.lot_id === id),
  ]

  return ids
    .filter((id) => !same(facts(opened, id), facts(now, id)))
    .map((id) => find(now, id)?.label ?? find(opened, id)?.label ?? id)
}

/**
 * A change the operator previews, then applies at exactly the revision previewed. When the batch has
 * moved on it is previewed again on the newer one, and applied only once they have seen that.
 */
export function usePreviewedCommand<I, T extends FieldValues>({
  batch,
  opened,
  read,
  send,
  names,
  missing,
  watch,
}: Options<I, T>) {
  const [preview, setPreview] = useState<Preview<I> | null>(null)
  const [problem, setProblem] = useState('')
  const [previewing, setPreviewing] = useState(false)
  const [latest, setLatest] = useState<CaptureSnapshotDto | null>(null)
  const draft = useRef(0)
  const noted = useRef(false)
  const gate = useWriteGate()
  const command = useRetainedCommand(({ input, impact, batch: on }: Preview<I>, key: string) =>
    send(input, { expected_revision: on.revision, preview: false, previewed: impact }, key),
  )

  const present = useCallback((value: Preview<I> | null) => {
    noted.current = Boolean(value?.noted)
    setPreview(value)
  }, [])

  /** Ends the preview shown or under way, whose answer is then nothing to the draft. */
  const leave = useCallback(() => {
    draft.current += 1
    present(null)
    setPreviewing(false)
  }, [present])

  // Any edit makes the preview stale. A field array changes without a native change event.
  useEffect(() => {
    const subscription = watch(leave)
    return () => {
      subscription.unsubscribe()
      draft.current += 1
    }
  }, [watch, leave])

  /** `accessHeld` covers the whole press: nothing is sent by itself once access has lapsed. */
  async function previewOn(
    input: I,
    first: () => Promise<CaptureSnapshotDto>,
    accessHeld = gate?.watchAccess(),
    refused = '',
  ) {
    // A draft edited, discarded or closed meanwhile is told nothing of this one.
    const asked = draft.current

    const left = () => asked !== draft.current

    setPreviewing(true)
    setProblem('')
    try {
      let on = await first()
      for (let reread = 0; !left(); reread += 1) {
        if (accessHeld?.() === false) {
          throw new WritesBlocked('no_access')
        }
        setLatest(on)
        const lacking = missing?.(on)
        if (lacking) {
          present(null)
          setProblem(`${refused}${lacking}`)
          return
        }
        try {
          const sent = { expected_revision: on.revision, preview: true as const }
          const { impact } = await send(input, sent, crypto.randomUUID())
          if (!left()) {
            const changed = changedSince(opened, on, names(input))
            const since = changed.length ? `Changed since you began: ${changed.join(', ')}.` : ''
            const noted = Boolean(refused || since)
            present({ input, impact, batch: on, refused, changed: since, noted })
          }
          return
        } catch (error) {
          if (!isOutdated(error) || reread === REREADS) {
            throw error
          }
        }
        if (!left()) {
          on = await read()
        }
      }
    } catch (error) {
      if (!left()) {
        present(null)
        noted.current = refused !== ''
        setProblem(`${refused}${unpreviewed(error)}`)
      }
    } finally {
      if (!left()) {
        setPreviewing(false)
      }
    }
  }

  async function settle(shown: Preview<I>, press: () => Promise<OperatorOutcomeDto | null>) {
    const accessHeld = gate?.watchAccess()
    // This send's outcome is its own: lost, it may have been applied.
    present({ ...shown, refused: '' })
    const result = await press()
    if (!result && MOVED_ON.has(command.failureNow()?.code ?? '')) {
      command.discard()
      await previewOn(
        shown.input,
        read,
        accessHeld,
        'The batch changed, so nothing was applied. Check what the change does now, then apply it. ',
      )
    }
    return result
  }

  return {
    preview,
    /** What the operator should know before applying what is shown. */
    note: preview ? `${preview.refused}${preview.changed}`.trim() : '',
    problem,
    previewing,
    /** The newest batch known here, which the page may not show yet. */
    newest: newest(latest, batch),
    command,
    show: (input: I) => previewOn(input, async () => newest(latest, batch)),
    fail: setProblem,
    /** Whether something waits for the operator: an unconfirmed send, or word that nothing was applied. */
    waits: () => command.hasPendingIntent() || noted.current,
    clear() {
      leave()
      setProblem('')
    },
    /** Gives up an unconfirmed send. It may have been saved, so its preview no longer holds. */
    giveUp() {
      command.discard()
      present(null)
    },
    apply: async () => (preview ? settle(preview, () => command.submit(preview)) : null),
    retry: async () => (preview ? settle(preview, command.retry) : null),
  }
}
