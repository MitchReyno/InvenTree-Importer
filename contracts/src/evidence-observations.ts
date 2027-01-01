import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Id, Revision } from './scalars.ts'
import { Confidence, SourceKind } from './value-evidence.ts'
import { unicodeText } from './unicode-text.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

const pixel = Type.Integer({ minimum: 0, maximum: 24000000 })
const dimension = Type.Integer({ minimum: 1, maximum: 24000000 })
const line = Type.Integer({ minimum: 1, maximum: 100000 })
const label = unicodeText(1, 256)

/**
 * Pixels are whole pixels from the top left of the page's `media_preview` render. A line range
 * cites document lines; previews carry no line metadata, so only its order is checked.
 */
export const EvidenceRegion = Type.Union([
  object({
    kind: Type.Literal('pixels'),
    x: pixel,
    y: pixel,
    width: dimension,
    height: dimension,
    source_width: dimension,
    source_height: dimension,
  }),
  object({ kind: Type.Literal('lines'), from_line: line, to_line: line }),
])

const readingProperties = {
  markings: Type.Array(label, { maxItems: 32 }),
  text: Type.Optional(unicodeText(1, 2048)),
  source_kind: Type.Optional(SourceKind),
}

/**
 * What the region shows: markings and label text. An agent's readings carry its level; the
 * operator's carry none.
 */
export const EvidenceReadings = object({
  ...readingProperties,
  confidence: Type.Optional(Confidence),
})

/** The operator's readings in an edit: what they read, with no level. */
export const OperatorEvidenceReadings = object(readingProperties)

/** An agent's readings, which must say how sure it is of them. */
export const AgentEvidenceReadings = object({ ...readingProperties, confidence: Confidence })

export const EvidenceObservationStatus = Type.Union([
  Type.Literal('active'),
  Type.Literal('suggested'),
])

export const CaptureEvidenceObservation = object({
  id: Id,
  evidence_version_id: Id,
  page: Type.Integer({ minimum: 1, maximum: 10000 }),
  region: EvidenceRegion,
  readings: EvidenceReadings,
  visible_count: Type.Union([Type.Integer({ minimum: 0, maximum: 1000000 }), Type.Null()]),
  status: EvidenceObservationStatus,
  /** A suggestion names the operator-edited observation it would revise. */
  supersedes_observation_id: Type.Union([Id, Type.Null()]),
  origin: Type.Union([Type.Literal('agent'), Type.Literal('operator')]),
  agent_session_id: Type.Union([Id, Type.Null()]),
  operator_edited: Type.Boolean(),
  revision: Revision,
  /** The lot this observation is an active member of, if any. */
  lot_id: Type.Union([Id, Type.Null()]),
  /** Lots the lead session suggested it for; the operator accepts or dismisses each. */
  suggested_lot_ids: Type.Array(Id, { maxItems: 100 }),
  /**
   * The observation that shows the same physical item, which counts once. When the one it was marked
   * with is on a deleted photo, this is the oldest of the item's observations that show.
   */
  same_item_as: Type.Optional(Id),
})

/**
 * What the operator was shown of a region when they chose to move or mark it: its lot, and the
 * regions shown as the same item, itself included.
 */
export const ShownRegion = object({
  lot_id: Type.Union([Id, Type.Null()]),
  group: Type.Array(Id, { minItems: 1, maxItems: 100, uniqueItems: true }),
})

const baseRevision = { base_revision: Revision }

/** Records a new observation, or revises the AI observation named by `observation_id`. */
export const RecordObservationArgs = object({
  ...baseRevision,
  observation_id: Type.Optional(Id),
  evidence_version_id: Id,
  page: Type.Optional(Type.Integer({ minimum: 1, maximum: 10000 })),
  region: EvidenceRegion,
  readings: AgentEvidenceReadings,
  visible_count: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000000 })),
})

/** A lot shares an existing Part, or names a new draft Part for the lead session to create. */
export const ProposedLotPart = Type.Union([object({ part_subject_id: Id }), object({ label })])

/** Why a lot is kept apart from lots that look alike, such as a different date code. */
export const SeparationReason = unicodeText(1, 512)

/**
 * Creates a draft lot, or extends the AI lot named by `lot_id`. It takes no quantity: the lot's
 * estimate is the quantity of its `examine-facts/1`.
 */
export const ProposeLotArgs = object({
  ...baseRevision,
  lot_id: Type.Optional(Id),
  label: Type.Optional(label),
  observation_ids: Type.Array(Id, { minItems: 1, maxItems: 100, uniqueItems: true }),
  part: Type.Optional(ProposedLotPart),
  separation_reason: Type.Optional(SeparationReason),
})

/** Moves observations between AI lots. */
export const RegroupArgs = object({
  ...baseRevision,
  moves: Type.Array(object({ observation_id: Id, to_lot_id: Id }), {
    minItems: 1,
    maxItems: 100,
  }),
})

/** The current state of a row that made a lot-forming call stale or turned it into a suggestion. */
export const LotFormingConflict = object({
  kind: Type.Union([Type.Literal('observation'), Type.Literal('lot')]),
  id: Id,
  reason: Type.Union([
    Type.Literal('changed'),
    Type.Literal('operator_edited'),
    Type.Literal('retired'),
    Type.Literal('missing'),
  ]),
  revision: Type.Union([Revision, Type.Null()]),
  /** For an observation: the lot it is an active member of now. */
  lot_id: Type.Optional(Type.Union([Id, Type.Null()])),
  operator_edited: Type.Optional(Type.Boolean()),
})

export const evidenceObservationSchemas = {
  EvidenceRegion,
  EvidenceReadings,
  AgentEvidenceReadings,
  CaptureEvidenceObservation,
  RecordObservationArgs,
  ProposeLotArgs,
  RegroupArgs,
  LotFormingConflict,
}

export type EvidenceRegionDto = Static<typeof EvidenceRegion>
export type EvidenceReadingsDto = Static<typeof EvidenceReadings>
export type CaptureEvidenceObservationDto = Static<typeof CaptureEvidenceObservation>
export type ShownRegionDto = Static<typeof ShownRegion>
export type RecordObservationArgsDto = Static<typeof RecordObservationArgs>
export type ProposeLotArgsDto = Static<typeof ProposeLotArgs>
export type RegroupArgsDto = Static<typeof RegroupArgs>
export type LotFormingConflictDto = Static<typeof LotFormingConflict>

/**
 * The items a lot's observations count, each physical item once: a group marked as one item counts
 * its largest visible count. Null when no active observation of the lot has a count.
 */
export function lotItemCount(
  observations: readonly CaptureEvidenceObservationDto[],
  lotId: string,
): number | null {
  const own = observations.filter((item) => item.status === 'active' && item.lot_id === lotId)
  const ids = new Set(own.map((item) => item.id))
  const groups = new Map<string, number | null>()
  for (const item of own) {
    const root = item.same_item_as && ids.has(item.same_item_as) ? item.same_item_as : item.id
    const counted = groups.get(root) ?? null
    groups.set(
      root,
      item.visible_count === null ? counted : Math.max(counted ?? 0, item.visible_count),
    )
  }
  const counts = [...groups.values()].filter((count): count is number => count !== null)

  return counts.length ? counts.reduce((total, count) => total + count, 0) : null
}

/** What a batch shows of a region now; null when it doesn't show it. */
export function shownRegion(
  observations: readonly Pick<
    CaptureEvidenceObservationDto,
    'id' | 'status' | 'lot_id' | 'same_item_as'
  >[],
  id: string,
): ShownRegionDto | null {
  const active = observations.filter((item) => item.status === 'active')
  const region = active.find((item) => item.id === id)
  if (!region) {
    return null
  }
  const head = region.same_item_as ?? region.id
  const group = active.filter((item) => item.id === head || item.same_item_as === head)
  return { lot_id: region.lot_id, group: group.map((item) => item.id).sort() }
}

/** Whether two reads show a region in the same lot, with the same regions as one item. */
export function sameShownRegion(one: ShownRegionDto, other: ShownRegionDto) {
  return (
    one.lot_id === other.lot_id &&
    one.group.length === other.group.length &&
    one.group.every((id) => other.group.includes(id))
  )
}

/**
 * Observations that may show an item another observation of the same lot already shows: the same
 * markings, read again, and not yet marked as one item. Each cluster counts its items beyond the first.
 */
export function possibleDuplicates(observations: readonly CaptureEvidenceObservationDto[]) {
  const active = observations.filter((item) => item.status === 'active' && item.lot_id)
  const ids = new Set(active.map((item) => item.id))
  const items = new Map<string, Set<string>>()
  for (const item of active) {
    const markings = (item.readings.markings ?? [])
      .map((marking) => marking.trim().toLowerCase())
      .filter(Boolean)
      .sort()
    if (!markings.length) {
      continue
    }
    const key = `${item.lot_id}\n${markings.join('\n')}`
    const root = item.same_item_as && ids.has(item.same_item_as) ? item.same_item_as : item.id
    items.set(key, (items.get(key) ?? new Set()).add(root))
  }

  return [...items.values()].reduce((total, roots) => total + roots.size - 1, 0)
}
