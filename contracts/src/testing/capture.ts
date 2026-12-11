import type { CaptureSnapshotDto } from '../capture.ts'
import { CaptureSnapshot } from '../capture.ts'
import { checked, checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'
import { checkEvents, checkRaise, raised } from './steps.ts'

export type CaptureLotDto = CaptureSnapshotDto['lots'][number]

/**
 * A contribution key derived one-to-one from a lot ID, so distinct lots never share one: each hex
 * digit is complemented, except the version and variant digits the `Id` pattern fixes.
 */
function contributionKeyOf(lotId: string): string {
  return [...lotId]
    .map((char, index) =>
      char === '-' || index === 14 || index === 19 ? char : (15 - parseInt(char, 16)).toString(16),
    )
    .join('')
}

/** One active operator lot with inherited quantity and location. */
export function captureLot(overrides: Partial<CaptureLotDto> = {}): CaptureLotDto {
  const id = overrides.id ?? TEST_IDS.lot
  return checkedPart('CaptureLot', CaptureSnapshot.properties.lots.items, {
    id,
    label: 'Packet A',
    revision: '1',
    contribution_key: contributionKeyOf(id),
    part_subject_id: null,
    quantity: { mode: 'inherit' },
    location: { mode: 'inherit' },
    ...overrides,
  })
}

/**
 * `checked`, refusing subjects at the creation revision, and refusing two lots with one contribution key, which the database refuses for one
 * source (`capture_lots`' unique key in `intake-server/migrations/0002_capture.sql`).
 */
function checkedCapture(value: CaptureSnapshotDto): CaptureSnapshotDto {
  // A batch is created empty at revision 1; adding a lot or Part raises it (`capture/repository.ts`).
  if (value.revision === '1' && (value.lots.length > 0 || value.parts.length > 0)) {
    throw new Error('CaptureSnapshot refuses the built value: /revision holds subjects at creation')
  }
  const keys = value.lots.map((lot) => lot.contribution_key)
  const repeated = keys.find((key, index) => keys.indexOf(key) !== index)
  if (repeated) {
    throw new Error(
      `CaptureSnapshot refuses the built value: /lots contribution_key ${repeated} repeats`,
    )
  }
  return checked('CaptureSnapshot', value)
}

/** A Capture read the contract accepts; overrides replace whole top-level fields. */
export function captureSnapshot(overrides: Partial<CaptureSnapshotDto> = {}): CaptureSnapshotDto {
  return checkedCapture({
    id: TEST_IDS.batch,
    source_id: TEST_IDS.source,
    title: 'Test batch',
    revision: '1',
    archived: false,
    updated_at: '2026-11-02T00:00:00Z',
    actor_id: TEST_IDS.actor,
    target_context_id: TEST_IDS.targetContext,
    defaults: { quantity: { mode: 'unknown' }, location: { mode: 'clear' } },
    parts: [],
    notes: [],
    observations: [],
    lots: [],
    cursor: { stream_id: TEST_IDS.stream, sequence: '1' },
    ...overrides,
  })
}

/**
 * What one step commits on the batch's stream. The step names its events and revision raises;
 * neither is worked out from the other, because the server moves them separately:
 * - every committed event raises the stream head by one (`appendEvent`, `intake-server/src/db/authority.ts`),
 *   and the read's cursor is that head (`snapshot` in `capture/repository.ts`);
 * - a Capture edit raises the batch revision by one under one event, and several edits applied
 *   together still publish one event (`applyInOrder`, then one `publish`);
 * - `start_part` with `lot_ids` also raises each listed lot's revision under that event;
 * - an observation commits an event and leaves every revision alone (the repository's `observe`).
 */
export interface CaptureStep {
  events: number
  /** How far the batch revision rises; omit to leave it. */
  batch?: number
  /** How far each named lot's revision rises, by lot ID. */
  lots?: Readonly<Record<string, number>>
}

/**
 * The read after `step`, with `change` applied to everything but the revisions and cursor, which
 * the step owns. A lot `change` adds starts at revision 1.
 */
export function nextCapture(
  before: CaptureSnapshotDto,
  step: CaptureStep,
  change: (read: CaptureSnapshotDto) => CaptureSnapshotDto = (read) => read,
): CaptureSnapshotDto {
  const lots = step.lots ?? {}
  checkRaise(step.batch)
  Object.values(lots).forEach(checkRaise)
  checkEvents(step.events, step.batch !== undefined || Object.keys(lots).length > 0)
  const known = new Set(before.lots.map((lot) => lot.id))
  for (const id of Object.keys(lots)) {
    if (!known.has(id)) {
      throw new Error(`capture_step_unknown_lot: ${id}`)
    }
  }

  const stepped: CaptureSnapshotDto = {
    ...before,
    revision: step.batch ? raised(before.revision, step.batch) : before.revision,
    cursor: { ...before.cursor, sequence: raised(before.cursor.sequence, step.events) },
    lots: before.lots.map((lot) =>
      lots[lot.id] ? { ...lot, revision: raised(lot.revision, lots[lot.id]) } : lot,
    ),
  }
  const after = change(structuredClone(stepped))
  const steppedLots = new Map(stepped.lots.map((lot) => [lot.id, lot.revision]))
  const owned =
    after.revision === stepped.revision &&
    after.cursor.stream_id === stepped.cursor.stream_id &&
    after.cursor.sequence === stepped.cursor.sequence &&
    after.lots.every((lot) => lot.revision === (steppedLots.get(lot.id) ?? '1'))
  if (!owned) {
    throw new Error('capture_step_owns_revisions: set revisions and the cursor through the step')
  }
  return checkedCapture(after)
}
