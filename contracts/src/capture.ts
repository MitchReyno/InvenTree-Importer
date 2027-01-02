import { Type, type Static } from '@sinclair/typebox'
import { CaptureCreationNotice } from './batch-defaults.ts'
import { ChooseBoughtAsChange } from './bought-as.ts'
import { CATEGORY_PATH_MAX_CHARACTERS } from './catalogue.ts'
import { ImageSizes } from './media.ts'
import { RoundNeed } from './round-ref.ts'
import { CursorSequence, Digest, Id, IsoTime, PositivePk, Quantity, Revision } from './scalars.ts'
import { unicodeText } from './unicode-text.ts'
import {
  CaptureEvidenceObservation,
  OperatorEvidenceReadings,
  EvidenceRegion,
  ShownRegion,
} from './evidence-observations.ts'
import { InventoryModel, InventoryMapping, mappedReference } from './effects.ts'
import {
  CatalogueDraftChange,
  ConfirmCompanyPartChange,
  ConfirmFillChange,
  ConfirmLocationChange,
  RecordChange,
  StartPartChange,
} from './records.ts'
import {
  CaptureAssignedLocation,
  CaptureAssignedLocationChange,
  CaptureGroupLocation,
  CaptureGroupLocationChange,
} from './capture-location.ts'
import {
  CaptureRef,
  calendarDate,
  captureTags,
  inheritable,
  label,
  note,
  object,
  selection,
} from './capture-primitives.ts'
import {
  CaptureCatalogueDraftRecord,
  CapturePartSpec,
  MAX_CATALOGUE_DRAFTS,
  captureCatalogueSchemas,
} from './capture-catalogue.ts'
import { CaptureLotStockEdit, CaptureStockDetails, captureStockSchemas } from './capture-stock.ts'
import {
  CaptureBatchSettingsChange,
  CaptureReferenceDraftRecord,
  CaptureSettingNoteRecord,
  CaptureSettingsIntentRecord,
  captureIntentSchemas,
  MAX_REFERENCE_DRAFTS,
} from './capture-intent.ts'

export { CaptureRef }
export { tagKey, repeatedTag, CAPTURE_NOTE_MAX_CHARACTERS } from './capture-primitives.ts'
export * from './capture-location.ts'
export * from './capture-stock.ts'
export * from './capture-catalogue.ts'

export const CaptureQuantity = inheritable(Quantity)
export const CaptureLocation = inheritable(CaptureRef)
export const CapturePartChoice = Type.Union([
  ...selection(CaptureRef).anyOf,
  object({ mode: Type.Literal('create'), spec: CapturePartSpec }),
])
export const CaptureDefaults = object({ location: CaptureLocation })
export const CaptureContext = object({
  supplier: selection(mappedReference('company')),
  purchase_date: selection(calendarDate),
  tags: selection(captureTags),
})
export const CaptureLotContext = object({
  supplier: inheritable(mappedReference('company')),
  purchase_date: inheritable(calendarDate),
  tags: inheritable(captureTags),
})
export const CaptureContextRecord = object({
  id: Id,
  subject_id: Type.Union([Id, Type.Null()]),
  version: Revision,
  value: CaptureLotContext,
  actor_id: Id,
  created_at: Type.String(),
})
/** Why a lot is left out: one line, as the operator wrote it. */
const ExclusionReason = Type.String({
  minLength: 1,
  maxLength: 500,
  pattern: '^[^\\r\\n\\u2028\\u2029]*$',
})

/** A lot the operator left out of the batch, with why and when. */
export const LotExclusion = object({ reason: ExclusionReason, at: IsoTime })

/**
 * An edit sent from an identity question: the lot and the question's echoed basis.
 * `manufacturer_name` is the name the edit's manufacturer was worked out from, and null when the
 * operator chose the company itself.
 */
export const FieldBasis = object({
  lot_id: Id,
  basis: Digest,
  manufacturer_name: Type.Union([label, Type.Null()]),
})
export type FieldBasisDto = Static<typeof FieldBasis>

export const CaptureEdit = object({
  expected_revision: Revision,
  /**
   * Sent from an identity question: the edit is refused as `field_question_changed`, applying
   * nothing, unless the lot's MPN or manufacturer is still asked with this basis. A name that
   * several manufacturers the batch has read could be is refused as `company_ambiguous`.
   */
  field_basis: Type.Optional(FieldBasis),
  /**
   * The change confirms what the agents proposed, as Records offered it: refused as
   * `proposal_changed`, applying nothing, unless Records still offers exactly this change.
   */
  confirms_proposed: Type.Optional(Type.Literal(true)),
  change: Type.Union([
    object({
      kind: Type.Literal('batch'),
      title: Type.Optional(label),
      archived: Type.Optional(Type.Boolean()),
    }),
    object({ kind: Type.Literal('add_part'), label }),
    object({
      kind: Type.Literal('add_lot'),
      label,
      note,
      part_subject_id: Type.Union([Id, Type.Null()]),
    }),
    object({
      kind: Type.Literal('lot'),
      id: Id,
      label: Type.Optional(label),
      part_subject_id: Type.Optional(Type.Union([Id, Type.Null()])),
      context: Type.Optional(CaptureLotContext),
      quantity: Type.Optional(CaptureQuantity),
      location: Type.Optional(CaptureLocation),
      /** The stock details it names; the lot's other details stay as they are. */
      stock: Type.Optional(CaptureLotStockEdit),
    }),
    /** Leaves a lot out of the batch with a reason, or includes it again with a null reason. */
    object({
      kind: Type.Literal('lot_exclusion'),
      lot_id: Id,
      reason: Type.Union([ExclusionReason, Type.Null()]),
    }),
    object({
      kind: Type.Literal('part'),
      id: Id,
      label: Type.Optional(label),
      choice: Type.Optional(CapturePartChoice),
      location: Type.Optional(CaptureAssignedLocationChange),
    }),
    CaptureGroupLocationChange,
    object({ kind: Type.Literal('note'), subject_id: Type.Union([Id, Type.Null()]), text: note }),
    CaptureBatchSettingsChange,
    RecordChange,
    ...CatalogueDraftChange.anyOf,
    StartPartChange,
    ConfirmFillChange,
    ConfirmCompanyPartChange,
    ConfirmLocationChange,
    ChooseBoughtAsChange,
    /** Creates a region, marked operator-edited. */
    object({
      kind: Type.Literal('observation'),
      evidence_version_id: Id,
      page: Type.Optional(Type.Integer({ minimum: 1, maximum: 10000 })),
      region: EvidenceRegion,
      readings: Type.Optional(OperatorEvidenceReadings),
      visible_count: Type.Optional(
        Type.Union([Type.Integer({ minimum: 0, maximum: 1000000 }), Type.Null()]),
      ),
      lot_id: Type.Optional(Type.Union([Id, Type.Null()])),
    }),
    /** Adjusts a region, which marks it operator-edited. Only `observation_move` moves one. */
    object({
      kind: Type.Literal('observation'),
      observation_id: Id,
      evidence_version_id: Id,
      page: Type.Optional(Type.Integer({ minimum: 1, maximum: 10000 })),
      region: EvidenceRegion,
      readings: Type.Optional(OperatorEvidenceReadings),
      visible_count: Type.Optional(
        Type.Union([Type.Integer({ minimum: 0, maximum: 1000000 }), Type.Null()]),
      ),
    }),
    /**
     * Marks an observation as the same physical item as another of its lot; null clears it. Refused
     * when either isn't as it was shown, as after a photo is deleted or restored.
     */
    object({
      kind: Type.Literal('observation_same_item'),
      observation_id: Id,
      same_as: Type.Union([Id, Type.Null()]),
      shown: ShownRegion,
      /** The other region as shown; null when the mark is cleared. */
      same_as_shown: Type.Union([ShownRegion, Type.Null()]),
    }),
    /** Moves an observation to another lot, or out of any lot, refused likewise. */
    object({
      kind: Type.Literal('observation_move'),
      observation_id: Id,
      lot_id: Type.Union([Id, Type.Null()]),
      shown: ShownRegion,
    }),
    /** Moves an observation to the lot the lead session suggested, refused likewise. */
    object({
      kind: Type.Literal('observation_suggestion'),
      observation_id: Id,
      lot_id: Id,
      decision: Type.Literal('accept'),
      shown: ShownRegion,
    }),
    /** Takes a suggested revision of an observation, named by the suggestion's own id. */
    object({
      kind: Type.Literal('observation_suggestion'),
      observation_id: Id,
      decision: Type.Literal('accept'),
    }),
    /** Dismisses either kind of suggestion; one of a lot names it. */
    object({
      kind: Type.Literal('observation_suggestion'),
      observation_id: Id,
      lot_id: Type.Optional(Id),
      decision: Type.Literal('dismiss'),
    }),
  ]),
})
export const CaptureObserve = object({
  model: InventoryModel,
  pk: PositivePk,
  /**
   * The target context a proposal named the record in, such as a location Review proposed: the
   * observation is refused once the current context is another.
   */
  target_context_id: Type.Optional(Id),
})
export const CaptureObservation = object({
  id: Id,
  model: InventoryModel,
  mapping: Type.Optional(InventoryMapping),
  pk: PositivePk,
  target_context_id: Id,
  label,
  /** A category's or location's place in InvenTree's tree when read. Kept out of `mapping`, which later reads are compared with. */
  path: Type.Optional(Type.String({ minLength: 1, maxLength: CATEGORY_PATH_MAX_CHARACTERS })),
  /** Whether a category holds only subcategories, when read; absent when not known. */
  structural: Type.Optional(Type.Boolean()),
  observed_at: Type.String(),
})
export const CaptureListQuery = object({
  q: Type.Optional(Type.String({ maxLength: 256 })),
  archived: Type.Optional(Type.Union([Type.Literal('include'), Type.Literal('exclude')])),
  offset: Type.Optional(Type.String({ pattern: '^(0|[1-9][0-9]{0,5})$' })),
})
const inboxCount = Type.Integer({ minimum: 0, maximum: 100000 })
const inboxStep = object({ jobs: inboxCount, ready: inboxCount, running: inboxCount })

export const InboxWorkflow = object({
  lots: Type.Integer({ minimum: 0 }),
  ready: Type.Integer({ minimum: 0 }),
  needs_review: Type.Integer({ minimum: 0 }),
  blocked: Type.Integer({ minimum: 0 }),
  approved: Type.Integer({ minimum: 0 }),
  open_questions: Type.Integer({ minimum: 0 }),
  active_jobs: Type.Integer({ minimum: 0 }),
  latest_round: Type.Union([
    Type.Null(),
    object({
      run_id: Id,
      round_number: Revision,
      state: Type.String({ maxLength: 64 }),
      confirmed_stock: Type.Integer({ minimum: 0 }),
      /** What the round needs of the operator; absent when it needs nobody. */
      round_need: Type.Optional(RoundNeed),
    }),
  ]),
  thumbnail: Type.Union([
    Type.Null(),
    object({
      preview_id: Id,
      label,
      width: Type.Integer({ minimum: 1 }),
      height: Type.Integer({ minimum: 1 }),
      sizes: ImageSizes,
    }),
  ]),
  /** Each step's current jobs, for the batch's stage line; absent before any job exists. */
  steps: Type.Optional(
    object({
      examine: inboxStep,
      research: inboxStep,
      images: inboxStep,
    }),
  ),
  /** The batch's evidence files by what they hold. */
  evidence: Type.Optional(object({ photos: inboxCount, documents: inboxCount, other: inboxCount })),
  /** Observations a lot may count twice (`possibleDuplicates`). */
  possible_duplicates: inboxCount,
})
export const CaptureSummary = object({
  id: Id,
  source_id: Id,
  title: label,
  revision: Revision,
  archived: Type.Boolean(),
  updated_at: Type.String(),
})
export const InboxList = object({
  batches: Type.Array(
    object({
      ...CaptureSummary.properties,
      /** Null when the batch's saved records can't be read. */
      workflow: Type.Union([InboxWorkflow, Type.Null()]),
    }),
  ),
  truncated: Type.Boolean(),
})
export const CaptureList = object({
  batches: Type.Array(CaptureSummary),
  truncated: Type.Boolean(),
})
export const CaptureSnapshot = object({
  ...CaptureSummary.properties,
  actor_id: Id,
  target_context_id: Id,
  defaults: CaptureDefaults,
  context: Type.Array(CaptureContextRecord, { maxItems: 101 }),
  /** Null until batch settings are saved; `effectiveSettingsIntent` reads it as the empty intent. */
  settings_intent: Type.Union([CaptureSettingsIntentRecord, Type.Null()]),
  setting_notes: Type.Array(CaptureSettingNoteRecord, { maxItems: 2 }),
  reference_drafts: Type.Array(CaptureReferenceDraftRecord, { maxItems: MAX_REFERENCE_DRAFTS }),
  /** Active catalogue drafts in draft-identity order. */
  catalogue_drafts: Type.Array(CaptureCatalogueDraftRecord, { maxItems: MAX_CATALOGUE_DRAFTS }),
  /** App-level defaults this batch could not copy at creation. */
  creation_notices: Type.Array(CaptureCreationNotice, { maxItems: 2 }),
  parts: Type.Array(
    object({
      id: Id,
      label,
      revision: Revision,
      choice: CapturePartChoice,
      /** An application default for the Part's lots, never an InvenTree Part field. */
      location: Type.Optional(CaptureAssignedLocation),
    }),
  ),
  group_locations: Type.Array(CaptureGroupLocation, { maxItems: 256 }),
  lots: Type.Array(
    object({
      id: Id,
      label,
      revision: Revision,
      contribution_key: Id,
      part_subject_id: Type.Union([Id, Type.Null()]),
      quantity: CaptureQuantity,
      location: CaptureLocation,
      /** Server-projected: split or merged before approval; kept as history. */
      retired: Type.Boolean(),
      /** Who created the lot: the operator, or the Examine lead session named here. */
      origin: Type.Union([Type.Literal('operator'), Type.Literal('agent')]),
      agent_session_id: Type.Union([Id, Type.Null()]),
      /** The operator has changed a lead session's lot; the lead session then only suggests. */
      operator_edited: Type.Boolean(),
      /** The operator corrected a reading this lot used; the lead session has not looked again. */
      reexamine: Type.Boolean(),
      /** Left out of the batch by the operator; included lots omit it. */
      excluded: Type.Optional(LotExclusion),
      /** When the lot was formed. */
      formed_at: IsoTime,
      /** The lead session's estimate and its basis; never a counted quantity. */
      estimated_quantity: Type.Optional(Quantity),
      quantity_basis: Type.Optional(unicodeText(1, 512)),
      evidence_observation_ids: Type.Array(Id, { maxItems: 100 }),
      /** Null until the lot's first observation joins it. */
      observation_set_version: Type.Union([Revision, Type.Null()]),
    }),
  ),
  /** Stock detail selections; empty when the batch has none. */
  stock: CaptureStockDetails,
  /** Items seen in regions of evidence. */
  evidence_observations: Type.Array(CaptureEvidenceObservation, { maxItems: 1000 }),
  notes: Type.Array(
    object({
      id: Id,
      subject_id: Type.Union([Id, Type.Null()]),
      text: note,
      actor_id: Id,
      created_at: Type.String(),
      producer: Type.Literal('human'),
    }),
  ),
  observations: Type.Array(CaptureObservation),
  cursor: object({ stream_id: Id, sequence: CursorSequence }),
})
export type CaptureListQueryDto = Static<typeof CaptureListQuery>
export type CaptureListDto = Static<typeof CaptureList>
export type InboxWorkflowDto = Static<typeof InboxWorkflow>
export type InboxListDto = Static<typeof InboxList>

export const captureSchemas = {
  ...captureIntentSchemas,
  ...captureStockSchemas,
  ...captureCatalogueSchemas,
  CaptureListQuery,
  InboxWorkflow,
  InboxList,
  CaptureRef,
  CaptureQuantity,
  CaptureLocation,
  CaptureAssignedLocation,
  CaptureAssignedLocationChange,
  CaptureGroupLocation,
  CapturePartChoice,
  CaptureDefaults,
  CaptureContext,
  CaptureLotContext,
  CaptureContextRecord,
  CaptureEdit,
  CaptureObserve,
  CaptureObservation,
  CaptureSummary,
  CaptureList,
  CaptureSnapshot,
}
export type CaptureEditDto = Static<typeof CaptureEdit>
export type CaptureSnapshotDto = Static<typeof CaptureSnapshot>
export type CaptureObservationDto = Static<typeof CaptureObservation>
export type CaptureObserveDto = Static<typeof CaptureObserve>

export type CaptureContextDto = Static<typeof CaptureContext>
export type CaptureLotContextDto = Static<typeof CaptureLotContext>
export type CaptureContextRecordDto = Static<typeof CaptureContextRecord>
