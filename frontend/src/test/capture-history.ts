import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import type { CaptureSnapshotDto } from '@invimport/contracts'

type Lot = CaptureSnapshotDto['lots'][number]
type Part = CaptureSnapshotDto['parts'][number]

/** A server command or committed event that built a batch, oldest first. */
export type CaptureStep =
  | { kind: 'create'; title: string; note: string }
  | { kind: 'defaults'; defaults: CaptureSnapshotDto['defaults'] }
  | { kind: 'batch'; title: string }
  | { kind: 'add_part'; id: string; label: string }
  | { kind: 'add_lot'; id: string; label: string; partId: string | null; note: string }
  | { kind: 'lot'; id: string; label?: string; quantity?: Lot['quantity'] }
  | { kind: 'part'; id: string; choice: Part['choice'] }
  | {
      kind: 'observe'
      observation: Omit<CaptureSnapshotDto['observations'][number], 'observed_at'>
    }
  /** Outside Capture: a review, a queue or claim, a runner message, or an answer's Processing event. */
  | { kind: 'event'; what: string }

/** The batch's fixed identity, and when its first step happened. */
export type CaptureOrigin = {
  id: string
  source_id: string
  actor_id: string
  target_context_id: string
  stream_id: string
  /** Milliseconds since the epoch; each later step is one minute on. */
  start: number
}

export const events = (...what: string[]): CaptureStep[] =>
  what.map((name) => ({ kind: 'event', what: name }))

/** The server's clock at step `i`, serialised as `toISOString()` does. */
const stepAt = (origin: CaptureOrigin, i: number) =>
  new Date(origin.start + i * 60_000).toISOString()

/** A pinned ID per step, for the IDs the server makes at random. */
const stepId = (prefix: string, i: number) =>
  `${prefix}0000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`

/**
 * Replays a written history with the intake server's rules (`intake-server/src`), so every
 * derived field agrees:
 * - create: revision 1 (migration 0002:16), the batch note even when empty (`create` in
 *   `capture/capture.service.ts`), defaults unset (`snapshot`);
 * - every Capture edit: revision +1 and `updated_at` now (`applyLockedCaptureEdit`); a batch edit
 *   sets the title;
 * - add_lot and add_part: a subject at revision 1 (0002:28); add_lot writes the lot's note, its lot
 *   inherits quantity and location (`snapshot`), and the database stamps `formed_at` on insert
 *   (migration 0027:5-12);
 * - lot and part edits: the subject's revision +1 (the `lot` and `part` cases of
 *   `applyLockedCaptureEdit`, through `reviseSubject` in `capture/subjects.repository.ts`);
 * - observe: an event, not a revision (`observe`);
 * - every step commits one event, and the cursor is the stream head (`db/authority.ts:156`,
 *   `snapshot`);
 * - notes are read oldest first (`selectNotes` in `capture/batch.repository.ts`).
 */
export function captureFrom(
  origin: CaptureOrigin,
  steps: readonly CaptureStep[],
): CaptureSnapshotDto {
  const [create] = steps
  if (create?.kind !== 'create') {
    throw new Error('a history starts with create')
  }

  const note = (i: number, subjectId: string | null, text: string) => ({
    id: stepId('f', i),
    subject_id: subjectId,
    text,
    actor_id: origin.actor_id,
    created_at: stepAt(origin, i),
    producer: 'human' as const,
  })

  const bump = (value: string) => String(Number(value) + 1)

  const batch: CaptureSnapshotDto = {
    ...EMPTY_CAPTURE,
    id: origin.id,
    source_id: origin.source_id,
    title: create.title,
    revision: '1',
    archived: false,
    updated_at: stepAt(origin, 0),
    actor_id: origin.actor_id,
    target_context_id: origin.target_context_id,
    defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
    parts: [],
    lots: [],
    notes: [note(0, null, create.note)],
    observations: [],
    cursor: { stream_id: origin.stream_id, sequence: '1' },
  }
  steps.slice(1).forEach((step, index) => {
    const i = index + 1
    if (step.kind === 'create') {
      throw new Error('a batch is created once')
    }
    batch.cursor = { ...batch.cursor, sequence: bump(batch.cursor.sequence) }
    if (step.kind === 'event') {
      return
    }
    if (step.kind === 'observe') {
      batch.observations = [
        ...batch.observations,
        { ...step.observation, observed_at: stepAt(origin, i) },
      ]
      return
    }
    batch.revision = bump(batch.revision)
    batch.updated_at = stepAt(origin, i)
    if (step.kind === 'defaults') {
      batch.defaults = step.defaults
    } else if (step.kind === 'batch') {
      batch.title = step.title
    } else if (step.kind === 'add_part') {
      batch.parts = [
        ...batch.parts,
        { id: step.id, label: step.label, revision: '1', choice: { mode: 'unset' } },
      ]
    } else if (step.kind === 'add_lot') {
      batch.lots = [
        ...batch.lots,
        {
          ...OPERATOR_LOT,
          id: step.id,
          label: step.label,
          revision: '1',
          contribution_key: stepId('a', i),
          part_subject_id: step.partId,
          quantity: { mode: 'inherit' },
          location: { mode: 'inherit' },
          formed_at: stepAt(origin, i),
        },
      ]
      batch.notes = [...batch.notes, note(i, step.id, step.note)]
    } else if (step.kind === 'lot') {
      batch.lots = batch.lots.map((lot) =>
        lot.id === step.id
          ? {
              ...lot,
              label: step.label ?? lot.label,
              revision: bump(lot.revision),
              quantity: step.quantity ?? lot.quantity,
            }
          : lot,
      )
    } else if (step.kind === 'part') {
      batch.parts = batch.parts.map((part) =>
        part.id === step.id
          ? { ...part, choice: step.choice, revision: bump(part.revision) }
          : part,
      )
    }
  })
  return batch
}

/** When `what` happened in a history, for timestamps the server took then. */
export function timeOf(origin: CaptureOrigin, steps: readonly CaptureStep[], what: string) {
  const i = steps.findIndex((step) => step.kind === 'event' && step.what === what)
  if (i < 0) {
    throw new Error(`no ${what} in the history`)
  }
  return stepAt(origin, i)
}
