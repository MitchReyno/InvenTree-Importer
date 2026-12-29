import type { CaptureSnapshotDto } from '../capture.ts'
import { CaptureSnapshot } from '../capture.ts'
import { checked, checkedArgument, checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'
import { CaptureStepInput, checkEvents, raised } from './steps.ts'

/** When the default batch was created. */
const CREATED_AT = '2026-11-02T00:00:00.000Z'

export type CaptureLotDto = CaptureSnapshotDto['lots'][number]
export type CaptureNoteDto = CaptureSnapshotDto['notes'][number]

/**
 * A note as the repository writes one. `create` and `add_lot` always write one, even with empty
 * text (`note` in `capture/capture.service.ts`); the default is the batch's creation note.
 */
export function captureNote(overrides: Partial<CaptureNoteDto> = {}): CaptureNoteDto {
  checkedArgument('CaptureNote', overrides)
  const note: CaptureNoteDto = checkedPart('CaptureNote', CaptureSnapshot.properties.notes.items, {
    id: TEST_IDS.note,
    subject_id: null,
    text: '',
    actor_id: TEST_IDS.actor,
    created_at: CREATED_AT,
    producer: 'human',
    ...overrides,
  })
  if (!isoTime(note.created_at)) {
    throw new Error(`CaptureNote refuses the built value: /created_at ${note.created_at}`)
  }
  return note
}

/**
 * The path and value of the first time field (`at` or `*_at`, at any depth) that the repository would not
 * write; it writes every one with `toISOString()` (`capture/capture.service.ts`, `capture/context.service.ts`).
 */
function unparsedTime(value: unknown, path = ''): string | undefined {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = unparsedTime(item, `${path}/${index}`)
      if (found !== undefined) {
        return found
      }
    }
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const found =
        (key === 'at' || key.endsWith('_at')) && typeof item === 'string'
          ? isoTime(item)
            ? undefined
            : `${path}/${key} ${item}`
          : unparsedTime(item, `${path}/${key}`)
      if (found !== undefined) {
        return found
      }
    }
  }
  return undefined
}

/** Whether `time` is written as the repository writes every time, with `toISOString()`. */
function isoTime(time: string): boolean {
  const at = new Date(time)
  return !Number.isNaN(at.getTime()) && at.toISOString() === time
}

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

/** What every read of a batch with no settings, drafts, observations or stock details carries. */
export const EMPTY_CAPTURE = {
  context: [],
  settings_intent: null,
  setting_notes: [],
  reference_drafts: [],
  catalogue_drafts: [],
  creation_notices: [],
  group_locations: [],
  stock: { defaults: {}, lots: [] },
  evidence_observations: [],
} satisfies Partial<CaptureSnapshotDto>

/** What every read of an untouched operator lot with no observations carries. */
export const OPERATOR_LOT = {
  retired: false,
  origin: 'operator',
  agent_session_id: null,
  operator_edited: false,
  reexamine: false,
  formed_at: CREATED_AT,
  evidence_observation_ids: [],
  observation_set_version: null,
} satisfies Partial<CaptureLotDto>

/** What a lot an agent formed carries before anyone edits it; the table requires its session. */
export const AGENT_LOT = {
  ...OPERATOR_LOT,
  origin: 'agent',
  agent_session_id: TEST_IDS.session,
} as const

/** One active operator lot with inherited quantity and location. */
export function captureLot(overrides: Partial<CaptureLotDto> = {}): CaptureLotDto {
  checkedArgument('CaptureLot', overrides)
  const id = overrides.id ?? TEST_IDS.lot
  return checkedPart('CaptureLot', CaptureSnapshot.properties.lots.items, {
    id,
    label: 'Packet A',
    revision: '1',
    // A malformed ID is left for the contract check to name.
    contribution_key: typeof id === 'string' ? contributionKeyOf(id) : '',
    part_subject_id: null,
    quantity: { mode: 'inherit' },
    location: { mode: 'inherit' },
    ...OPERATOR_LOT,
    ...overrides,
  })
}

/**
 * `checked`, refusing subjects at the creation revision, and refusing two lots with one contribution key, which the database refuses for one
 * source (`capture_lots`' unique key in `intake-server/migrations/0002_capture.sql`).
 */
export function checkedCapture(value: CaptureSnapshotDto): CaptureSnapshotDto {
  // The contract first, so a malformed field is named before the rules below read it.
  checked('CaptureSnapshot', value)
  refuseRepeatedRows(value)
  // A batch is created empty at revision 1; adding a lot or Part raises it (`capture/capture.service.ts`).
  if (value.revision === '1' && (value.lots.length > 0 || value.parts.length > 0)) {
    throw new Error('CaptureSnapshot refuses the built value: /revision holds subjects at creation')
  }
  const unparsed = unparsedTime(value)
  if (unparsed !== undefined) {
    throw new Error(`CaptureSnapshot refuses the built value: ${unparsed} is not an ISO time`)
  }
  // The repository writes every note as the batch's actor (`note` in `capture/capture.service.ts`).
  const stranger = value.notes.find((each) => each.actor_id !== value.actor_id)
  if (stranger) {
    throw new Error(`CaptureSnapshot refuses the built value: /notes ${stranger.id} actor_id`)
  }

  const keys = value.lots.map((lot) => lot.contribution_key)
  const repeated = keys.find((key, index) => keys.indexOf(key) !== index)
  if (repeated) {
    throw new Error(
      `CaptureSnapshot refuses the built value: /lots contribution_key ${repeated} repeats`,
    )
  }
  return value
}

/**
 * A Capture read the contract accepts; overrides replace whole top-level fields. By default it is
 * the read `create` returns for an empty batch with no creation defaults: revision 1, the creation
 * event, its note, and both defaults unset (`snapshot` in `capture/capture.service.ts`).
 */
// TODO(#791): a `notes` override can drop the creation note the repository always writes.
export function captureSnapshot(overrides: Partial<CaptureSnapshotDto> = {}): CaptureSnapshotDto {
  checkedArgument('CaptureSnapshot', overrides)
  // The creation note takes the batch's time, so a bad time is named as the batch's own.
  return checkedCapture({
    id: TEST_IDS.batch,
    source_id: TEST_IDS.source,
    title: 'Test batch',
    revision: '1',
    archived: false,
    updated_at: CREATED_AT,
    actor_id: TEST_IDS.actor,
    target_context_id: TEST_IDS.targetContext,
    defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
    parts: [],
    // One transaction writes the batch and its creation note, both at its `now()`.
    notes: [
      // Left to the snapshot's check, so a bad override is named as the batch's own field.
      {
        id: TEST_IDS.note,
        subject_id: null,
        text: '',
        actor_id: overrides.actor_id ?? TEST_IDS.actor,
        created_at: overrides.updated_at ?? CREATED_AT,
        producer: 'human',
      },
    ],
    observations: [],
    lots: [],
    ...EMPTY_CAPTURE,
    cursor: { stream_id: TEST_IDS.stream, sequence: '1' },
    ...overrides,
  })
}

/** Note and observation IDs are primary keys (`migrations/0002_capture.sql`), so a read lists each once. */
function refuseRepeatedRows(read: CaptureSnapshotDto): void {
  for (const field of ['notes', 'observations'] as const) {
    const ids = (read[field] as readonly { id: string }[]).map((row) => row.id)
    const repeated = ids.find((id, index) => ids.indexOf(id) !== index)
    if (repeated) {
      throw new Error(
        `CaptureSnapshot refuses the built value: /${field} ${repeated} is listed twice`,
      )
    }
  }
}

/** `value` as JSON with sorted keys, so a value rebuilt in another order is equal; arrays keep order. */
function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_key: string, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return item
    }
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  })
}

/**
 * The read without the counters a step raises (the batch's, each lot's and Part's revision and
 * the cursor) or inventory observations, which raise no revision: what only a revisioned edit
 * changes. An evidence observation's revision stays, as its edit raises the batch
 * (`capture/evidence-observations.service.ts`).
 */
function contentOf(read: CaptureSnapshotDto): string {
  const { revision: _batch, cursor: _cursor, observations: _observations, ...rest } = read

  const unrevisioned = <T extends { revision: string }>({ revision: _own, ...subject }: T) =>
    subject

  return sortedJson({
    ...rest,
    lots: read.lots.map(unrevisioned),
    parts: read.parts.map(unrevisioned),
  })
}

/**
 * What one step commits on the batch's stream. The step names its events and revision raises;
 * neither is worked out from the other, because the server moves them separately:
 * - every committed event raises the stream head by one (`appendEvent`, `intake-server/src/db/authority.ts`),
 *   and the read's cursor is that head (`snapshot` in `capture/capture.service.ts`);
 * - a Capture edit raises the batch revision by one under one event, and several edits applied
 *   together still publish one event (`applyInOrder`, then one `publish`);
 * - `start_part` with `lot_ids` also raises each listed lot's revision under that event, and a
 *   `part` edit raises the Part's revision (the repository's `lot` and `part` cases);
 * - an observation commits an event and leaves every revision alone (the repository's `observe`).
 */
export interface CaptureStep {
  events: number
  /** How far the batch revision rises; omit to leave it. */
  batch?: number
  /** How far each named lot's revision rises, by lot ID. */
  lots?: Readonly<Record<string, number>>
  /** How far each named Part's revision rises, by Part subject ID. */
  parts?: Readonly<Record<string, number>>
}

/**
 * The read after `step`, with `change` applied to everything but the revisions and cursor, which
 * the step owns. A lot or Part `change` adds starts at revision 1.
 */
export function nextCapture(
  before: CaptureSnapshotDto,
  step: CaptureStep,
  change: (read: CaptureSnapshotDto) => CaptureSnapshotDto = (read) => read,
): CaptureSnapshotDto {
  // Every value the caller supplies is checked before anything is derived from it.
  // The whole of `checkedCapture`, before the callback could hide a bad baseline from the result's check.
  checkedCapture(before)
  checkedPart('CaptureStep', CaptureStepInput, step)
  const lots = step.lots ?? {}
  const parts = step.parts ?? {}
  checkEvents(
    step.events,
    step.batch !== undefined || Object.keys(lots).length > 0 || Object.keys(parts).length > 0,
  )

  const unknown = (kind: string, raises: Record<string, number>, ids: string[]) => {
    const missing = Object.keys(raises).find((id) => !ids.includes(id))
    if (missing) {
      throw new Error(`capture_step_unknown_${kind}: ${missing}`)
    }
  }

  unknown(
    'lot',
    lots,
    before.lots.map((lot) => lot.id),
  )
  unknown(
    'part',
    parts,
    before.parts.map((part) => part.id),
  )

  const stepped: CaptureSnapshotDto = {
    ...before,
    revision: step.batch ? raised(before.revision, step.batch) : before.revision,
    cursor: { ...before.cursor, sequence: raised(before.cursor.sequence, step.events) },
    lots: before.lots.map((lot) =>
      lots[lot.id] ? { ...lot, revision: raised(lot.revision, lots[lot.id]) } : lot,
    ),
    parts: before.parts.map((part) =>
      parts[part.id] ? { ...part, revision: raised(part.revision, parts[part.id]) } : part,
    ),
  }
  const after = checked('CaptureSnapshot', change(structuredClone(stepped)))

  const kept = (
    was: { id: string; revision: string }[],
    now: { id: string; revision: string }[],
  ) => {
    const revisions = new Map(was.map((each) => [each.id, each.revision]))
    return now.every((each) => each.revision === (revisions.get(each.id) ?? '1'))
  }

  // TODO(#751): a lot edit such as a rename also needs that lot's raise.
  const owned =
    after.revision === stepped.revision &&
    after.cursor.stream_id === stepped.cursor.stream_id &&
    after.cursor.sequence === stepped.cursor.sequence &&
    kept(stepped.lots, after.lots) &&
    kept(stepped.parts, after.parts)
  if (!owned) {
    throw new Error('capture_step_owns_revisions: set revisions and the cursor through the step')
  }
  // Every edit to the batch's content raises its revision under an event; an observation moves
  // only the cursor (`capture/capture.service.ts`).
  if (!step.batch && contentOf(after) !== contentOf(before)) {
    throw new Error('capture_step_edit_unraised: an edit to the batch needs a batch raise')
  }
  // Each inventory observation appends its own `capture_observation` (`observe`), and an edit
  // publishes its own event besides; an evidence observation is an edit (`capture/evidence-observations.service.ts`,
  // then `locked.finish`).
  // Notes and inventory observations are rows the database never updates or deletes
  // (`capture_note_immutable` and `capture_observation_immutable` in `migrations/0002_capture.sql`).
  for (const field of ['notes', 'observations'] as const) {
    const rows: readonly { id: string }[] = after[field]
    const now = new Map(rows.map((row) => [row.id, sortedJson(row)]))
    const rewritten = (before[field] as readonly { id: string }[]).find(
      (row) => now.get(row.id) !== sortedJson(row),
    )
    if (rewritten) {
      throw new Error(`capture_step_row_rewritten: /${field} ${rewritten.id} is kept unchanged`)
    }
  }
  const seen = new Set(before.observations.map((each) => each.id))
  const added = after.observations.filter((each) => !seen.has(each.id)).length
  // TODO(#749): a bulk Match answer keeps observations without an event each.
  // TODO(#756): a lot or Part raise is an edit too, and needs a batch raise.
  const edited = Boolean(step.batch) || contentOf(after) !== contentOf(before)
  const needed = added + (edited ? 1 : 0)
  if (step.events < needed) {
    throw new Error(`capture_step_observation_unpublished: the step needs ${needed} events`)
  }
  // A note shares its transaction's `now()` with that transaction's `updated_at` (`note` and the
  // revision update in `capture/capture.service.ts`). A one-event step is one transaction; over several,
  // each note falls between the two reads.
  const earlier = new Set(before.notes.map((each) => each.id))

  // The repository writes every time with `toISOString()`.
  const unparsed = unparsedTime(before) ?? unparsedTime(after)
  if (unparsed !== undefined) {
    throw new Error(`capture_step_note_time: ${unparsed} is not an ISO time`)
  }
  const misdated = after.notes.find(
    (each) =>
      !earlier.has(each.id) &&
      (step.events === 1
        ? each.created_at !== after.updated_at
        : Date.parse(each.created_at) < Date.parse(before.updated_at) ||
          Date.parse(each.created_at) > Date.parse(after.updated_at)),
  )
  if (misdated) {
    throw new Error(`capture_step_note_time: note ${misdated.id} is not dated within the step`)
  }
  return checkedCapture(after)
}
