import { Type, type Static, type TProperties, type TSchema } from '@sinclair/typebox'
import { Digest, Id, IsoTime, PositivePk, Quantity, Revision } from './scalars.ts'
import { CaptureDefaults, CaptureQuantity, LotExclusion } from './capture.ts'
import { InventoryMapping } from './effects.ts'
import { note } from './capture-primitives.ts'
import { CATEGORY_PATH_MAX_CHARACTERS } from './catalogue.ts'
import {
  CaptureEvidenceObservation,
  EvidenceReadings,
  EvidenceRegion,
} from './evidence-observations.ts'
import {
  AmendedIdentityField,
  ExamineFactsV1,
  ExamineIdentityV2,
  ProposalStaleReason,
  ResearchIdentityV1,
} from './processing.ts'
import { SEAL_STATES, StockBatch, StockCondition, StockPackaging } from './capture-stock.ts'
import type { ValueUse } from './value-outcome.ts'
import { StepInstructionsText } from './step-instructions.ts'
import { MatchLot } from './match.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

/**
 * A session's brief: what it is given before it starts, sealed into its input. The shared
 * sections come first, then its stage's. The Match section holds the lot's Match state, or every
 * lot's for Examine, and for Examine and Research the amendments that left their identities.
 */
export const BRIEF_SHARED_SECTIONS = ['batch', 'human', 'asked', 'evidence', 'match'] as const
export const BRIEF_STAGE_SECTIONS = {
  examine: ['observations', 'lots', 'parts'],
  research: ['identity', 'observations', 'vocabulary'],
  images: ['observations', 'keep_out'],
} as const

/** The agent stages a brief is built for. */
export const BriefStage = Type.Union([
  Type.Literal('examine'),
  Type.Literal('research'),
  Type.Literal('images'),
])

export const BriefSectionName = Type.Union(
  [
    ...BRIEF_SHARED_SECTIONS,
    ...new Set(Object.values(BRIEF_STAGE_SECTIONS).flatMap((sections) => [...sections])),
  ].map((name) => Type.Literal(name)),
)

/** The fields a question may be about; the same literals as `ProcessingField`. */
const briefField = Type.Union(
  (['markings', 'identity', 'quantity', 'research', 'images'] as const).map((field) =>
    Type.Literal(field),
  ),
)
const human = { source: Type.Literal('human') }
const shortText = Type.String({ minLength: 1, maxLength: 2048 })
const longText = Type.String({ minLength: 1, maxLength: 8192 })

/** The batch, its defaults and its web policy. */
export const BriefBatchEntry = object({
  kind: Type.Literal('batch'),
  batch_id: Id,
  title: Type.String({ minLength: 1, maxLength: 256 }),
  defaults: CaptureDefaults,
  web: object({ public_pages: Type.Boolean(), prefer_datasheets: Type.Boolean() }),
})

/** One saved instruction: the batch's latest, or an evidence group's latest when it names one. */
export const BriefInstructionEntry = object({
  kind: Type.Literal('instruction'),
  instruction_id: Id,
  group_id: Type.Union([Id, Type.Null()]),
  text: note,
})

/**
 * A note the operator wrote, with what it is about: a subject, an evidence item or an evidence
 * group, or (all of them null) the whole batch.
 */
export const BriefNoteEntry = object({
  kind: Type.Literal('note'),
  ...human,
  note_id: Id,
  subject_id: Type.Union([Id, Type.Null()]),
  evidence_id: Type.Union([Id, Type.Null()]),
  group_id: Type.Union([Id, Type.Null()]),
  text: note,
  text_sha256: Digest,
  actor_id: Id,
  created_at: Type.String({ minLength: 1, maxLength: 64 }),
})

/** The batch's or its order's saved note, from the batch settings, as the operator last saved it. */
export const BriefSettingNoteEntry = object({
  kind: Type.Literal('setting_note'),
  ...human,
  scope: Type.Union([Type.Literal('batch'), Type.Literal('order')]),
  version: Revision,
  text: Type.String({ minLength: 1, maxLength: 8192 }),
  text_sha256: Digest,
  actor_id: Id,
  created_at: Type.String({ minLength: 1, maxLength: 64 }),
})

/**
 * The operator's saved instructions for this step, as the input sealed them at queue time: their
 * guidance for this step, followed after the app's own rules and the stage pack.
 */
export const BriefStepGuidanceEntry = object({
  kind: Type.Literal('step_guidance'),
  ...human,
  stage: BriefStage,
  text: StepInstructionsText,
})

/** The operator's answer to a question, with each step's prompt and the value given. */
export const BriefAnswerEntry = object({
  kind: Type.Literal('answer'),
  ...human,
  question_id: Id,
  answer_id: Id,
  subject_id: Type.Union([Id, Type.Null()]),
  actor_id: Id,
  answered_at: IsoTime,
  steps: Type.Array(
    object({
      step_id: Type.String(),
      prompt: shortText,
      value: longText,
    }),
    { minItems: 1, maxItems: 4 },
  ),
})

/**
 * An observation's reading was corrected: by the operator, or (`source: agent`) by the Examine
 * session revising its own observation. `before` is the reading it replaced, or null when the
 * correction was made before earlier readings were kept (`earlier_known` false).
 */
export const BriefCorrectionEntry = object({
  kind: Type.Literal('correction'),
  source: Type.Union([Type.Literal('human'), Type.Literal('agent')]),
  observation_id: Id,
  lot_id: Type.Union([Id, Type.Null()]),
  before: Type.Union([EvidenceReadings, Type.Null()]),
  after: EvidenceReadings,
  earlier_known: Type.Boolean(),
  actor_id: Type.Union([Id, Type.Null()]),
  corrected_at: Type.Union([IsoTime, Type.Null()]),
  revision: Type.Union([Revision, Type.Null()]),
})

/** A lot the operator edited, as it stands, with the revision that identifies this edit. */
export const BriefLotEditEntry = object({
  kind: Type.Literal('lot_edit'),
  ...human,
  /**
   * Identifies this state of the lot, `lot:<lot_id>:<digest>`, from its facts below: an entry
   * with the same id says the same thing, and any change gives a new id.
   */
  edit_id: Type.String({ minLength: 1, maxLength: 128 }),
  lot_id: Id,
  lot_revision: Revision,
  label: Type.String({ minLength: 1, maxLength: 256 }),
  quantity: CaptureQuantity,
  part_subject_id: Type.Union([Id, Type.Null()]),
  excluded: Type.Union([LotExclusion, Type.Null()]),
})

/** A question already asked about the subject, its Part or the batch, with its assumptions. */
export const BriefQuestionEntry = object({
  kind: Type.Literal('question'),
  question_id: Id,
  job_id: Id,
  subject_id: Type.Union([Id, Type.Null()]),
  fields: Type.Array(briefField, { minItems: 1, maxItems: 5 }),
  state: Type.Union([Type.Literal('open'), Type.Literal('answered'), Type.Literal('superseded')]),
  title: shortText,
  steps: Type.Array(
    object({
      id: Type.String({ minLength: 1, maxLength: 64 }),
      prompt: shortText,
      assumption: shortText,
    }),
    { minItems: 1, maxItems: 4 },
  ),
  answer_id: Type.Union([Id, Type.Null()]),
})

/** An evidence version the session may fetch, with the regions earlier stages read in it. */
export const BriefEvidenceEntry = object({
  kind: Type.Literal('evidence'),
  evidence_id: Id,
  version_id: Id,
  sha256: Digest,
  media_type: Type.String({ minLength: 1, maxLength: 128 }),
  label: Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]),
  regions: Type.Array(
    object({
      observation_id: Id,
      page: Type.Integer({ minimum: 1, maximum: 10000 }),
      region: EvidenceRegion,
      lot_id: Type.Union([Id, Type.Null()]),
    }),
    { maxItems: 1000 },
  ),
})

/** One observation with its full readings, source and confidence. */
export const BriefObservationEntry = object({
  kind: Type.Literal('observation'),
  observation: CaptureEvidenceObservation,
})

/** Examine: a lot with its exclusion, why it is flagged to look at again and its estimate. */
export const BriefLotEntry = object({
  kind: Type.Literal('lot'),
  lot_id: Id,
  label: Type.String({ minLength: 1, maxLength: 256 }),
  origin: Type.Union([Type.Literal('agent'), Type.Literal('operator')]),
  operator_edited: Type.Boolean(),
  retired: Type.Boolean(),
  excluded: Type.Union([LotExclusion, Type.Null()]),
  reexamine: Type.Boolean(),
  /**
   * Why the lot is flagged, from the operator's edits since the lead last looked at it: an
   * observation edited, or a same-item mark set or cleared. Empty for a flag set before reasons
   * were kept.
   */
  reexamine_reasons: Type.Array(
    object({
      reason: Type.Union([Type.Literal('observation_edited'), Type.Literal('same_item_changed')]),
      observation_id: Id,
      revision: Revision,
    }),
    { maxItems: 100 },
  ),
  /** Earlier reasons left out of `reexamine_reasons`, which lists the most recent. */
  reexamine_reasons_omitted: Type.Integer({ minimum: 0 }),
  part_subject_id: Type.Union([Id, Type.Null()]),
  estimated_quantity: Type.Union([Quantity, Type.Null()]),
  quantity_basis: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
  /**
   * Cite as an `observation_set` source; an identity relying on the current one is stable. Null
   * for a lot that has never had an observation.
   */
  observation_set_version: Type.Union([Revision, Type.Null()]),
  observation_ids: Type.Array(Id, { maxItems: 100 }),
  suggested_observation_ids: Type.Array(Id, { maxItems: 1000 }),
})

/** Examine: a Part subject of the batch, which a lot may share. */
export const BriefPartEntry = object({
  kind: Type.Literal('part'),
  part_subject_id: Id,
  label: Type.String({ minLength: 1, maxLength: 256 }),
  revision: Revision,
})

/** Research: an identity the session was pinned to, by its id, with the proposal as published. */
export const BriefIdentityEntry = object({
  kind: Type.Literal('identity'),
  proposal_id: Id,
  stale: Type.Boolean(),
  proposal: Type.Union([ExamineIdentityV2, ResearchIdentityV1]),
})

/**
 * Research: the lot's current facts record (Examine's quantity, packaging, date code, condition
 * and NOS signals), by its id, with the proposal as published.
 */
export const BriefFactsEntry = object({
  kind: Type.Literal('facts'),
  proposal_id: Id,
  stale: Type.Boolean(),
  proposal: ExamineFactsV1,
})

const valueText = Type.String({ minLength: 1, maxLength: 256 })
/** Examine's packaging as Review's Keep confirms it, or as Examine gave it when Keep can't. */
const examinedPackaging = object({
  kind: valueText,
  seal: Type.Optional(
    Type.Union([...SEAL_STATES, 'unknown' as const].map((seal) => Type.Literal(seal))),
  ),
})

const uses = (list: readonly ValueUse[]) => Type.Union(list.map((use) => Type.Literal(use)))

const cleared = object({ cleared: Type.Literal(true) })
const unknownValue = object({ unknown: Type.Literal(true) })
// The four facts come only from Examine's `examine-facts/1`.
const examined = object({
  kind: Type.Literal('agent'),
  stage: Type.Literal('examine'),
  proposal_id: Id,
})

/**
 * One of a lot's four facts in force, in the record's form, with who gave it and how BI-071's rule
 * uses it: nothing is blank; the operator's value is accepted; Examine's is accepted, provisional
 * or held, or blank when its record is stale or withdrawn (D1); one it could not determine is held
 * or blank. `held` is what Capture can hold; `typed` also takes what Review's Keep can't confirm.
 * `ref` is what `relies_on.values` names.
 */
const lotValue = <F extends string, H extends TSchema, V extends TSchema>(
  field: F,
  held: H,
  typed: V,
) => {
  const slot = <T extends TSchema, R extends TSchema, U extends TSchema>(
    given: T,
    from: R,
    used: U,
  ) => object({ field: Type.Literal(field), value: given, from, used, ref: Digest })

  return Type.Union([
    slot(Type.Null(), Type.Null(), Type.Literal('blank')),
    slot(
      Type.Union([held, cleared, unknownValue]),
      object({ kind: Type.Literal('operator') }),
      Type.Literal('accepted'),
    ),
    slot(typed, examined, uses(['accepted', 'provisional', 'held', 'blank'])),
    slot(unknownValue, examined, uses(['held', 'blank'])),
  ])
}

/** One schema for each of `RELIED_VALUE_FIELDS`, in its order. */
const LOT_VALUE_SCHEMAS = [
  lotValue('quantity', Quantity, Quantity),
  lotValue('packaging', StockPackaging, examinedPackaging),
  lotValue('date_code', StockBatch, valueText),
  lotValue('condition', StockCondition, valueText),
] as const
type LotSlot = Static<(typeof LOT_VALUE_SCHEMAS)[number]>
type BlankSlot = Extract<LotSlot, { from: null }>
/**
 * A list of any slot, so the generated client's tuple is assignable to it. That client drops a
 * property whose only type is null, so a blank slot's `value` and `from` are optional here.
 */
type LotValues = (
  Exclude<LotSlot, BlankSlot> | (Omit<BlankSlot, 'value' | 'from'> & { value?: null; from?: null })
)[]

/**
 * Research: a lot's quantity, packaging, date code and condition in force, each with who gave it,
 * how it is used and the reference an output names when it uses it, in that order.
 */
export const BriefValuesEntry = object({
  kind: Type.Literal('values'),
  lot_id: Id,
  // `prefixItems`, as `Type.Tuple` writes draft-07's array `items`, which strict 2020 AJV refuses.
  values: Type.Unsafe<LotValues>({
    type: 'array',
    prefixItems: LOT_VALUE_SCHEMAS,
    items: false,
    minItems: LOT_VALUE_SCHEMAS.length,
    maxItems: LOT_VALUE_SCHEMAS.length,
  }),
})

/** Images: another lot's item seen on the same evidence, to keep out of frame. */
export const BriefKeepOutEntry = object({
  kind: Type.Literal('keep_out'),
  observation_id: Id,
  lot_id: Type.Union([Id, Type.Null()]),
  evidence_version_id: Id,
  page: Type.Integer({ minimum: 1, maximum: 10000 }),
  region: EvidenceRegion,
  markings: EvidenceReadings.properties.markings,
})

/** The catalogue models a Research session can cite from its vocabulary. */
export const VOCABULARY_KINDS = [
  'category',
  'parameter_template',
  'category_parameter',
  'company',
] as const
export const VocabularyKind = Type.Union(VOCABULARY_KINDS.map((kind) => Type.Literal(kind)))

/**
 * Research: a catalogue record the batch has observed, with the reference a proposal cites for
 * it. A category, parameter template, category mapping or company; never a Part or location.
 */
export const BriefVocabularyEntry = object({
  kind: Type.Literal('vocabulary'),
  reference: object({
    observation_id: Id,
    target_context_id: Id,
    model: VocabularyKind,
    pk: PositivePk,
  }),
  label: Type.String({ minLength: 1, maxLength: 256 }),
  mapping: Type.Optional(InventoryMapping),
  /** A category's place in InvenTree's tree, which tells apart two that share a name. */
  path: Type.Optional(Type.String({ minLength: 1, maxLength: CATEGORY_PATH_MAX_CHARACTERS })),
})

/** A lot's Match state: what it was searched with, what was found and what runs in which mode. */
export const BriefMatchEntry = object({ kind: Type.Literal('match'), match: MatchLot })

/**
 * Examine and Research: an amendment Research made to a lot's identity that went stale, so it no
 * longer counts towards it. Context for the next identity, never a source: nothing may cite it.
 */
export const BriefDroppedAmendmentEntry = object({
  kind: Type.Literal('dropped_amendment'),
  use: Type.Literal('context_only'),
  lot_id: Id,
  proposal_id: Id,
  /** `evidence_removed` also covers an observation that left the lot. */
  stale_reason: ProposalStaleReason,
  /** What it gave the identity. */
  fields: Type.Array(AmendedIdentityField, { maxItems: 6, uniqueItems: true }),
  /** The amendment as published; null when `withheld` says why it is left out. */
  proposal: Type.Union([ResearchIdentityV1, Type.Null()]),
  /**
   * Why what it said is left out: evidence it rests on was deleted, or it couldn't be fully checked
   * whether that evidence was.
   */
  withheld: Type.Union([
    Type.Literal('evidence_deleted'),
    Type.Literal('evidence_unchecked'),
    Type.Null(),
  ]),
})

export const BriefEntry = Type.Union([
  BriefBatchEntry,
  BriefInstructionEntry,
  BriefNoteEntry,
  BriefSettingNoteEntry,
  BriefStepGuidanceEntry,
  BriefAnswerEntry,
  BriefCorrectionEntry,
  BriefLotEditEntry,
  BriefQuestionEntry,
  BriefEvidenceEntry,
  BriefObservationEntry,
  BriefLotEntry,
  BriefPartEntry,
  BriefIdentityEntry,
  BriefFactsEntry,
  BriefValuesEntry,
  BriefVocabularyEntry,
  BriefKeepOutEntry,
  BriefMatchEntry,
  BriefDroppedAmendmentEntry,
])

export const BriefSections = Type.Array(
  object({ name: BriefSectionName, count: Type.Integer({ minimum: 0, maximum: 100000 }) }),
  { minItems: 1, maxItems: 8 },
)

const briefHeader = {
  schema_version: Type.Literal('bench-intake-brief/1'),
  stage: BriefStage,
  lot_id: Type.Union([Id, Type.Null()]),
  /** The capture revision the brief was read at. */
  revision: Revision,
  sections: BriefSections,
}

/** The whole brief: its header and every entry, in section order. */
export const SessionBrief = object({
  ...briefHeader,
  entries: Type.Array(BriefEntry, { maxItems: 100000 }),
})

/** The most pages one brief may have; a brief beyond them is refused as over capacity. */
export const BRIEF_MAX_PAGES = 64

/**
 * The brief as an input seals it: its digest, and each page's digest. Pages that fit in the
 * manifest carry their entries; the rest are in the input's page store.
 */
export const SealedBrief = object({
  ...briefHeader,
  sha256: Digest,
  pages: Type.Array(
    object({
      index: Type.Integer({ minimum: 1, maximum: BRIEF_MAX_PAGES }),
      sha256: Digest,
      entry_count: Type.Integer({ minimum: 0, maximum: 100000 }),
      entries: Type.Optional(Type.Array(BriefEntry, { maxItems: 100000 })),
    }),
    { minItems: 1, maxItems: BRIEF_MAX_PAGES },
  ),
})

/** One stored page of a brief: its entries in order. */
export const BriefPage = object({
  schema_version: Type.Literal('bench-intake-brief-page/1'),
  index: Type.Integer({ minimum: 1, maximum: BRIEF_MAX_PAGES }),
  entries: Type.Array(BriefEntry, { maxItems: 100000 }),
})

/** Continues a page sequence; it names the revision's view and the page to read next. */
export const BriefPageToken = Type.String({
  minLength: 1,
  maxLength: 512,
  pattern: '^[A-Za-z0-9_-]+$',
})

/** What `read_lot` and `read_batch` return: one page of a brief. */
export const SessionBriefPage = object({
  view: Type.Union([Type.Literal('sealed'), Type.Literal('current')]),
  stage: BriefStage,
  lot_id: Type.Union([Id, Type.Null()]),
  revision: Revision,
  sha256: Digest,
  sections: BriefSections,
  page: Type.Integer({ minimum: 1, maximum: BRIEF_MAX_PAGES }),
  page_count: Type.Integer({ minimum: 1, maximum: BRIEF_MAX_PAGES }),
  entries: Type.Array(BriefEntry, { maxItems: 100000 }),
  next_page_token: Type.Union([BriefPageToken, Type.Null()]),
  /** Set when the current brief differs from the one these pages come from. */
  newer: Type.Union([object({ revision: Revision }), Type.Null()]),
})

const briefRead = {
  /** The sealed revision for the brief the session started from; omit for the current view. */
  revision: Type.Optional(Revision),
  page_token: Type.Optional(BriefPageToken),
}

/** Research and Images: read a lot of the session's brief. */
export const SessionReadLotArgs = object({ lot_id: Id, ...briefRead })

/** `read_batch`: the Examine lead pages its brief. */
export const SessionReadBriefBatchArgs = object({ ...briefRead })

/** A stage guide section's name, as the guide table stores it. */
export const GUIDE_SECTION_NAME = Type.String({ pattern: '^[a-z][a-z0-9-]{0,47}$' })

/** `read_guide`: a section of the stage's guide by name, or none to list the sections. */
export const SessionReadGuideArgs = object({
  section: Type.Optional(GUIDE_SECTION_NAME),
})

/** The most entries one `read_vocabulary` page returns. */
export const VOCABULARY_PAGE_MAX_ENTRIES = 50

/** The longest `read_vocabulary` search, matched against labels regardless of case. */
export const VOCABULARY_SEARCH_MAX_CHARACTERS = 100

/** The kinds a `read_vocabulary` search also looks for in InvenTree. Links are listed by category. */
export const CATALOGUE_SEARCH_KINDS = [
  'category',
  'parameter_template',
  'company',
] as const satisfies readonly Static<typeof VocabularyKind>[]

/** The most InvenTree records one `read_vocabulary` search returns. */
export const CATALOGUE_LOOKUP_MAX_RESULTS = 25

/** The most template links one category's listing returns; InvenTree is asked for no more. */
export const CATALOGUE_LINKS_MAX_RESULTS = 100

const foundRecord = {
  pk: PositivePk,
  name: Type.String({ minLength: 1, maxLength: 256 }),
  /** The reference to cite, when the batch holds it. */
  reference: Type.Optional(BriefVocabularyEntry.properties.reference),
}

const templateFacts = {
  units: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  /** InvenTree has it disabled or for another model, so a Part's parameter can't use it. */
  unusable: Type.Optional(Type.Literal(true)),
}

const searchedKind = <K extends VocabularyKindDto, R extends TSchema>(
  kind: K,
  result: R,
  maxItems = CATALOGUE_LOOKUP_MAX_RESULTS,
) =>
  object({
    state: Type.Literal('searched'),
    kind: Type.Literal(kind),
    results: Type.Array(result, { maxItems }),
    /** At least how many match in InvenTree; more than `results` holds means the list is partial. */
    total: Type.Integer({ minimum: 0 }),
  })

/** What a `read_vocabulary` search found in InvenTree, or why InvenTree wasn't searched. */
export const CatalogueLookup = Type.Union([
  searchedKind(
    'category',
    object({
      ...foundRecord,
      path: Type.String({ minLength: 1, maxLength: CATEGORY_PATH_MAX_CHARACTERS }),
      /** It holds only subcategories, so a Part can't go in it. */
      parent_only: Type.Optional(Type.Literal(true)),
    }),
  ),
  searchedKind(
    'company',
    object({
      ...foundRecord,
      /** InvenTree doesn't have it set up as a manufacturer. */
      not_manufacturer: Type.Optional(Type.Literal(true)),
    }),
  ),
  searchedKind('parameter_template', object({ ...foundRecord, ...templateFacts })),
  searchedKind(
    'category_parameter',
    object({
      /** The link's own ID, and its template's name. */
      ...foundRecord,
      ...templateFacts,
      template: PositivePk,
      template_reference: Type.Optional(BriefVocabularyEntry.properties.reference),
      /** The link is to a category above, so a parameter cites the template alone. */
      inherited: Type.Optional(Type.Literal(true)),
    }),
    CATALOGUE_LINKS_MAX_RESULTS,
  ),
  object({
    state: Type.Literal('not_searched'),
    reason: Type.Union([Type.Literal('unavailable'), Type.Literal('limit_reached')]),
  }),
])

/**
 * `read_vocabulary`: the batch's catalogue records, optionally of one kind and matching a search,
 * a page at a time. A page token continues the same kind and search. The first page of a search for
 * a kind of `CATALOGUE_SEARCH_KINDS` also searches InvenTree, and `pk`, sent with its kind alone,
 * reads that one record into the batch, a link with its template. `category`, sent with the kind
 * `category_parameter` alone, lists the templates InvenTree links to it.
 */
export const SessionReadVocabularyArgs = object({
  kind: Type.Optional(VocabularyKind),
  search: Type.Optional(Type.String({ minLength: 1, maxLength: VOCABULARY_SEARCH_MAX_CHARACTERS })),
  page_token: Type.Optional(BriefPageToken),
  pk: Type.Optional(PositivePk),
  category: Type.Optional(PositivePk),
})

/** The most tags one `read_tags` call returns; InvenTree is asked for no more. */
export const TAG_LOOKUP_MAX_RESULTS = 100

/** `read_tags`: the tags InvenTree has whose names hold the search, or every tag with none. */
export const SessionReadTagsArgs = object({
  search: Type.Optional(Type.String({ minLength: 1, maxLength: VOCABULARY_SEARCH_MAX_CHARACTERS })),
})

/** The tags InvenTree has, by name, or why it wasn't searched. */
export const TagLookup = Type.Union([
  object({
    state: Type.Literal('searched'),
    names: Type.Array(Type.String({ minLength: 1, maxLength: 256 }), {
      maxItems: TAG_LOOKUP_MAX_RESULTS,
    }),
    /** How many match in InvenTree; more than `names` holds means the list is partial. */
    total: Type.Integer({ minimum: 0 }),
  }),
  object({
    state: Type.Literal('not_searched'),
    reason: Type.Union([Type.Literal('unavailable'), Type.Literal('limit_reached')]),
  }),
])

export const briefSchemas = {
  SessionBrief,
  SealedBrief,
  BriefPage,
  SessionBriefPage,
  SessionReadLotArgs,
  SessionReadBriefBatchArgs,
  SessionReadGuideArgs,
  SessionReadVocabularyArgs,
  CatalogueLookup,
  SessionReadTagsArgs,
  TagLookup,
}

export type BriefStageDto = Static<typeof BriefStage>
export type BriefSectionNameDto = Static<typeof BriefSectionName>
export type BriefEntryDto = Static<typeof BriefEntry>
export type BriefQuestionEntryDto = Static<typeof BriefQuestionEntry>
export type BriefAnswerEntryDto = Static<typeof BriefAnswerEntry>
export type BriefValuesEntryDto = Static<typeof BriefValuesEntry>
export type SessionBriefDto = Static<typeof SessionBrief>
export type SealedBriefDto = Static<typeof SealedBrief>
export type BriefPageDto = Static<typeof BriefPage>
export type SessionBriefPageDto = Static<typeof SessionBriefPage>
export type SessionReadLotArgsDto = Static<typeof SessionReadLotArgs>
export type SessionReadGuideArgsDto = Static<typeof SessionReadGuideArgs>
export type SessionReadVocabularyArgsDto = Static<typeof SessionReadVocabularyArgs>
export type BriefVocabularyEntryDto = Static<typeof BriefVocabularyEntry>
export type SessionReadTagsArgsDto = Static<typeof SessionReadTagsArgs>
export type TagLookupDto = Static<typeof TagLookup>
export type CatalogueLookupDto = Static<typeof CatalogueLookup>
export type CatalogueSearchKindDto = (typeof CATALOGUE_SEARCH_KINDS)[number]
export type VocabularyKindDto = Static<typeof VocabularyKind>
export type SessionReadBriefBatchArgsDto = Static<typeof SessionReadBriefBatchArgs>
