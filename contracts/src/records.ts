import { Type, type Static, type TSchema } from '@sinclair/typebox'
import { Id, PositivePk, Quantity, Revision } from './scalars.ts'
import {
  InventoryPartSpec,
  PARAMETER_VALUE_MAX_CHARACTERS,
  PartDescription,
  mappedReference,
} from './effects.ts'
import { Confidence, SourceKind } from './value-evidence.ts'
import { SOURCE_SUMMARY_KINDS } from './sources-summary.ts'
import { object } from './capture-primitives.ts'
import type { CaptureReferenceDraftRecordDto } from './capture-intent.ts'
import { CaptureLotStockEdit } from './capture-stock.ts'
import { AskingFieldName } from './asking-fields.ts'
import { LotRound, PlannedRound, RecordRound } from './round-steps.ts'
import { CategoryCheck } from './category-check.ts'
import { keptOutputFields } from './processing.ts'
import {
  CapturePartSpec,
  CatalogueDraft,
  CatalogueDraftKindSchema,
  CatalogueDraftUpdate,
  CategoryReference,
  LinkReference,
  ManufacturerReference,
  PartCompanyReference,
  SupplierReference,
  TemplateReference,
  isDraftReference,
  referenceKey,
  sameReference,
  sameValue,
  supplierDraft,
  type CaptureCatalogueDraftRecordDto,
  type CapturePartSpecDto,
} from './capture-catalogue.ts'

const text = Type.String({ minLength: 1, maxLength: 256 })
const CompanyRole = Type.Union([Type.Literal('manufacturer'), Type.Literal('supplier')])

/** One record a batch touches; a company or template can be shared by several Parts. */
export const RecordRef = Type.Union([
  object({ kind: Type.Literal('company'), role: CompanyRole, pk: PositivePk }),
  object({ kind: Type.Literal('parameter_template'), pk: PositivePk }),
  object({ kind: Type.Literal('part'), part_subject_id: Id }),
  object({
    kind: Type.Union([Type.Literal('manufacturer_part'), Type.Literal('supplier_part')]),
    part_subject_id: Id,
  }),
  object({ kind: Type.Literal('parameter'), part_subject_id: Id, template_pk: PositivePk }),
  /** A Part's parameter whose template is a draft of this batch. */
  object({ kind: Type.Literal('parameter'), part_subject_id: Id, template_draft_id: Id }),
])

/** A parameter as a Part spec holds it, which may name drafts. */
const SpecParameter = object({
  template: TemplateReference,
  category_mapping: LinkReference,
  value: Type.String({ minLength: 1, maxLength: 256 }),
})

/** Every Part the edit was shown as reaching, so one that joined since is not changed unseen. */
const baseParts = Type.Optional(Type.Array(Id, { maxItems: 100, uniqueItems: true }))

/**
 * What a record edit does. Each carries the value it was made from as its base, and is refused
 * without one: the base is optional here so that a repeated command still gets its first answer.
 */
export const RecordOperation = Type.Union([
  object({
    op: Type.Literal('map_to_existing'),
    reference: mappedReference('company'),
    base_parts: baseParts,
  }),
  object({
    op: Type.Literal('map_template'),
    template: mappedReference('parameter_template'),
    category_mappings: Type.Array(mappedReference('category_parameter'), { maxItems: 32 }),
    exclude_parts: Type.Array(Id, { maxItems: 100, uniqueItems: true }),
    base_parts: baseParts,
  }),
  object({
    op: Type.Literal('set_category'),
    reference: CategoryReference,
    parameter_mappings: Type.Array(
      Type.Union([
        object({ template_pk: PositivePk, category_mapping: LinkReference }),
        object({ template_draft_id: Id, category_mapping: LinkReference }),
      ]),
      { maxItems: 32 },
    ),
    drop_parameters: Type.Array(PositivePk, { maxItems: 32, uniqueItems: true }),
    drop_draft_parameters: Type.Optional(Type.Array(Id, { maxItems: 32, uniqueItems: true })),
    /** The category the edit was made from. */
    base: Type.Optional(CategoryReference),
    /** Each dropped parameter as read. */
    base_dropped: Type.Optional(Type.Array(SpecParameter, { maxItems: 64 })),
  }),
  object({ op: Type.Literal('set_name'), value: text, base: Type.Optional(text) }),
  object({
    op: Type.Literal('set_tags'),
    tags: InventoryPartSpec.properties.tags,
    base: Type.Optional(InventoryPartSpec.properties.tags),
  }),
  object({
    op: Type.Literal('set_description'),
    value: Type.Union([PartDescription, Type.Null()]),
    base: Type.Optional(Type.Union([PartDescription, Type.Null()])),
  }),
  object({
    op: Type.Literal('set_parameter'),
    template: TemplateReference,
    category_mapping: LinkReference,
    value: text,
    /** The parameter the edit was made from, null when absent. */
    base: Type.Optional(Type.Union([Type.Null(), SpecParameter])),
  }),
  object({
    op: Type.Literal('remove_parameter'),
    /** The parameter as read. */
    base: Type.Optional(SpecParameter),
  }),
  object({
    op: Type.Literal('set_mpn'),
    company: ManufacturerReference,
    mpn: text,
    /** The manufacturer the edit was made from, null when none. */
    base: Type.Optional(
      Type.Union([Type.Null(), object({ company: ManufacturerReference, mpn: text })]),
    ),
  }),
  object({
    op: Type.Literal('set_sku'),
    company: SupplierReference,
    sku: text,
    /** The supplier the edit was made from, null when none. */
    base: Type.Optional(
      Type.Union([Type.Null(), object({ company: SupplierReference, sku: text })]),
    ),
  }),
])

/** A record edit: applied once to every Part that uses the record, at the batch revision. */
export const RecordChange = object({
  kind: Type.Literal('record'),
  target: RecordRef,
  operation: RecordOperation,
})

/**
 * Creates, updates or retires catalogue drafts. A create may name a record edit to apply in the
 * same revision, such as a Part choosing the draft it creates; an update sends each changed field
 * with its base; a retire sends the draft version it was read at.
 */
export const CatalogueDraftChange = Type.Union([
  object({
    kind: Type.Literal('catalogue_draft'),
    op: Type.Literal('create'),
    drafts: Type.Array(CatalogueDraft, { minItems: 1, maxItems: 33 }),
    then: Type.Optional(RecordChange),
  }),
  object({
    kind: Type.Literal('catalogue_draft'),
    op: Type.Literal('update'),
    draft_id: Id,
    update: CatalogueDraftUpdate,
  }),
  object({
    kind: Type.Literal('catalogue_draft'),
    op: Type.Literal('retire'),
    draft_id: Id,
    base: Revision,
  }),
])

const choice = <const T extends readonly string[]>(values: T) =>
  Type.Union(values.map((value) => Type.Literal(value)))

const count = Type.Integer({ minimum: 0, maximum: 100000 })

export const RECORD_TYPES = [
  'category',
  'company',
  'part',
  'manufacturer_part',
  'supplier_part',
  'parameter_template',
  'parameter',
  'location',
  'stock_item',
  'tag',
] as const
export const RecordType = choice(RECORD_TYPES)
/** Exists: already in InvenTree, or made there by an earlier round. Update: applied to records the batch creates. */
export const RecordState = choice(['new', 'exists', 'update', 'choose', 'unsupported'])
/**
 * One source of a value, resolved from its proposal: an evidence observation (with its region,
 * read through Capture), a photo or document version, a note, an operator's answer or reply, or a
 * web page the agent reported reading, which nothing verified.
 */
export const RecordSourceEntry = Type.Union([
  object({
    kind: Type.Literal('observation'),
    evidence_observation_id: Id,
    revision: Revision,
  }),
  object({
    kind: Type.Union([Type.Literal('photo'), Type.Literal('document')]),
    evidence_id: Id,
    version_id: Id,
  }),
  object({ kind: Type.Literal('note'), note_id: Id }),
  object({ kind: Type.Literal('answer'), inbox_item_id: Id }),
  object({
    kind: Type.Literal('web_page'),
    url: Type.String({ minLength: 1, maxLength: 2048 }),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  }),
])
const sourceEntries = Type.Array(RecordSourceEntry, { maxItems: 32 })
const sourceSummaryKind = Type.Union(SOURCE_SUMMARY_KINDS.map((kind) => Type.Literal(kind)))

/**
 * A value's sources summary, worked out by the app: how many sources and of which kinds, and
 * whether other values conflict with it. Each different value is listed once, with every stage
 * or alternative that gave it; `conflicting` counts them with the shown one.
 */
export const RecordSources = object({
  count: Type.Integer({ minimum: 0, maximum: 32 }),
  kinds: Type.Array(
    object({ kind: sourceSummaryKind, count: Type.Integer({ minimum: 1, maximum: 32 }) }),
    { maxItems: SOURCE_SUMMARY_KINDS.length },
  ),
  entries: sourceEntries,
  conflict: Type.Boolean(),
  conflicting: Type.Integer({ minimum: 0, maximum: 9 }),
  others: Type.Array(
    object({
      value: Type.String({ minLength: 1, maxLength: 256 }),
      from: Type.Array(
        object({
          /** The stage that gave it: as its own value, or as an alternative of the shown one. */
          step: choice(['examine', 'research', 'images']),
          proposal_id: Id,
          alternative: Type.Boolean(),
          confidence: Type.Optional(Confidence),
          sources: sourceEntries,
        }),
        { minItems: 1, maxItems: 8 },
      ),
    }),
    { maxItems: 8 },
  ),
})

/** What the agent said of a value: its level, the medium it read, its sources summary and why. */
const valueSaid = {
  confidence: Type.Optional(Confidence),
  source_kind: Type.Optional(SourceKind),
  sources: Type.Optional(RecordSources),
  /** The agent's own reason for the value, such as a quantity's basis. */
  stated_reason: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
}

/** Why an agent's value is provisional: each reason that applies (design D1 rule 5). */
export const RecordProvisionalReason = choice([
  'unsearched',
  'shared_draft',
  'edit_refuses',
  'low',
  'medium',
  'conflict',
  'no_sources',
])
/**
 * An MPN and its manufacturer are saved together, so one that would be used waits while the other
 * is held or unconfirmed, and one is only shown while the other is missing: the one it waits for,
 * in place of reasons of its own.
 */
const waitsOn = Type.Union([Type.Literal('mpn'), Type.Literal('manufacturer')])

/**
 * An agent value that fills its field itself, not by the operator's edit: `accepted`, or
 * `provisional` and marked unconfirmed, with why.
 */
const agentUse = {
  used: Type.Optional(choice(['accepted', 'provisional'])),
  reasons: Type.Optional(Type.Array(RecordProvisionalReason, { minItems: 1, maxItems: 7 })),
  waits_on: Type.Optional(waitsOn),
  /** Approval waits until the operator confirms or replaces the unconfirmed value. */
  blocks: Type.Optional(Type.Literal(true)),
}

/**
 * Who set a value: the operator, or the processing step whose proposal it still matches or, with
 * `used`, whose value fills the field.
 */
export const RecordOrigin = Type.Union([
  object({ kind: Type.Literal('operator') }),
  object({
    kind: Type.Literal('step'),
    step: choice(['examine', 'research', 'images']),
    proposal_id: Id,
    /** The matched value's level, medium and sources, when the step gave them. */
    ...valueSaid,
    /** Other values the step's sources gave, and why it used this one. */
    alternatives: Type.Optional(
      Type.Array(
        object({
          value: Type.String({ minLength: 1, maxLength: 256 }),
          confidence: Type.Optional(Confidence),
          source_kind: Type.Optional(SourceKind),
        }),
        { minItems: 1, maxItems: 4 },
      ),
    ),
    chosen_because: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    ...agentUse,
  }),
  /**
   * The Examine lead session's estimate, which the operator accepts or replaces; it
   * names the facts record that gave it, and is withdrawn once that record stops being current.
   */
  object({
    kind: Type.Literal('estimate'),
    step: Type.Literal('examine'),
    proposal_id: Type.Optional(Id),
    /** The facts record's level and sources for it. */
    ...valueSaid,
    ...agentUse,
  }),
  /** Examine's current facts say it could not determine the value, and why. */
  object({
    kind: Type.Literal('undetermined'),
    step: Type.Literal('examine'),
    proposal_id: Id,
    why: Type.String({ minLength: 1, maxLength: 512 }),
  }),
])
export const RecordField = object({
  name: Type.String({ minLength: 1, maxLength: 64 }),
  value: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
  origin: RecordOrigin,
})
const reasonText = Type.String({ minLength: 1, maxLength: 512 })
/** A proposed new company: the executor cannot create it, so the operator maps it to one observed. */
export const RecordProposedCompany = object({
  role: CompanyRole,
  name: text,
  reason: Type.Union([reasonText, Type.Null()]),
  /** The proposed part number or SKU, applied with the company the operator chooses. */
  number: Type.Union([text, Type.Null()]),
  likely: Type.Union([
    object({ reference: mappedReference('company'), label: text, why: reasonText }),
    Type.Null(),
  ]),
  /** The deployment can create catalogue records, so the company can be drafted as new. */
  can_create: Type.Optional(Type.Literal(true)),
})
/**
 * A proposed category, template, link or manufacturer this deployment can create: Review offers
 * to create it as a draft beside the existing choices, with the agent's reason.
 */
export const RecordDraftOffer = object({
  field: Type.Union([
    Type.Literal('category'),
    Type.Literal('parameter'),
    Type.Literal('manufacturer'),
  ]),
  name: text,
  reason: Type.Union([reasonText, Type.Null()]),
  /** A parameter's proposed value. */
  value: Type.Optional(text),
  /** The existing template, when only its link to the Part's category is missing. */
  template: Type.Optional(mappedReference('parameter_template')),
  /** A manufacturer's proposed part number. */
  number: Type.Optional(text),
  /** What Research's searches established about a new category's name, when known. */
  category_check: Type.Optional(CategoryCheck),
})
/** A proposed value the executor cannot apply, kept with why and the agent's reason. */
export const RecordUnsupported = object({
  field: Type.String({ minLength: 1, maxLength: 64 }),
  value: text,
  why: reasonText,
  reason: Type.Union([reasonText, Type.Null()]),
  /** The nearest choice the app supports instead, when there is one. */
  nearest: Type.Optional(reasonText),
  /** What Research's searches established about a new category's name, when known. */
  category_check: Type.Optional(CategoryCheck),
})

/**
 * Starts a Part with its first spec for lots that have none, and links them to it, as one
 * operator edit: how an agent-made lot's proposed Part is confirmed.
 */
export const StartPartChange = object({
  kind: Type.Literal('start_part'),
  label: text,
  spec: CapturePartSpec,
  lot_ids: Type.Array(Id, { minItems: 1, maxItems: 100, uniqueItems: true }),
})

/** Where a confirmed fill value came from: a Research proposal, or the operator's own. */
export const FillSource = Type.Union([
  object({ kind: Type.Literal('proposal'), proposal_id: Id }),
  object({ kind: Type.Literal('operator') }),
])

export function validParameterFillValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    [...value].length <= 256 &&
    !/[\x00-\x1f\x7f]/.test(value)
  )
}

/** A parameter an existing Part already has, exactly as InvenTree returned it when it was shown. */
export const ExpectedParameter = object({
  row_pk: PositivePk,
  data: Type.String({ minLength: 1, maxLength: PARAMETER_VALUE_MAX_CHARACTERS }),
})

/**
 * Confirms, or with a null value clears, a key parameter of a lot's existing Part. Without
 * `expected` it fills an empty one on a lot decided as fill what's missing. With it, it replaces
 * the value shown, on any lot that uses that Part.
 */
export const ConfirmFillChange = object({
  kind: Type.Literal('confirm_fill'),
  lot_id: Id,
  part_pk: PositivePk,
  template_pk: PositivePk,
  value: Type.Union([text, Type.Null()]),
  source: FillSource,
  /**
   * The confirmed value the edit was made from, null when none: refused without one, or once
   * another is confirmed. Optional so a repeated command still gets its first answer.
   */
  base: Type.Optional(Type.Union([text, Type.Null()])),
  /** What the value replaces. Preparation and apply read the Part again and never rely on it. */
  expected: Type.Optional(ExpectedParameter),
})

/** InvenTree's limit for an MPN or a SKU. */
export const COMPANY_PART_NUMBER_MAX_CHARACTERS = 100

/**
 * A company part to add: a manufacturer with an MPN, or a supplier with a SKU. Either company may
 * be one of the batch's drafts, of that role's kind.
 */
export const CompanyPartChoice = object({
  company: PartCompanyReference,
  number: Type.String({ minLength: 1, maxLength: COMPANY_PART_NUMBER_MAX_CHARACTERS }),
})

/**
 * Confirms, or with a null choice clears, the manufacturer or supplier part approval may add to the
 * existing Part a lot uses. One a role: a Part that already has one of that company is refused.
 */
export const ConfirmCompanyPartChange = object({
  kind: Type.Literal('confirm_company_part'),
  lot_id: Id,
  part_pk: PositivePk,
  role: CompanyRole,
  choice: Type.Union([CompanyPartChoice, Type.Null()]),
  /**
   * The name the company was filled in from, unless the operator chose it. Refused as
   * `company_ambiguous` when several companies the batch has read in that role could have it.
   */
  company_name: Type.Optional(text),
  /** The choice the edit was made from, null when none. */
  base: Type.Optional(Type.Union([CompanyPartChoice, Type.Null()])),
})

/**
 * Confirms a location the app proposed for a lot from the existing Part's stock: refused
 * unless the lot's Match decision in force still targets that Part and proposes that location.
 */
export const ConfirmLocationChange = object({
  kind: Type.Literal('confirm_location'),
  lot_id: Id,
  part_pk: PositivePk,
  location: object({
    observation_id: Id,
    target_context_id: Id,
    model: Type.Literal('location'),
    pk: PositivePk,
  }),
})

/**
 * The capture change that confirms a proposed value, sent as the operator's own edit: a record
 * edit on a Part with a spec, a Part's first spec, or a lot's label, quantity or stock details.
 */
export const RecordConfirmChange = Type.Union([
  RecordChange,
  object({
    kind: Type.Literal('part'),
    id: Id,
    choice: object({ mode: Type.Literal('create'), spec: CapturePartSpec }),
  }),
  StartPartChange,
  object({ kind: Type.Literal('lot'), id: Id, label: text }),
  object({
    kind: Type.Literal('lot'),
    id: Id,
    quantity: object({ mode: Type.Literal('set'), value: Quantity }),
  }),
  object({
    kind: Type.Literal('lot'),
    id: Id,
    quantity: Type.Optional(object({ mode: Type.Literal('set'), value: Quantity })),
    stock: CaptureLotStockEdit,
  }),
])
/** Who proposed a value: a processing step, or the operator's own lot and batch context. */
const ProposingStep = choice(['examine', 'research', 'context'])

/**
 * How a lot's proposed value is used (design D1): `provisional` until confirmed, `held` until
 * its question is answered, `shown` and never imported. An accepted value fills its field instead.
 */
const proposedUse = {
  used: Type.Optional(choice(['provisional', 'held', 'shown'])),
  reasons: Type.Optional(Type.Array(RecordProvisionalReason, { minItems: 1, maxItems: 7 })),
  waits_on: Type.Optional(waitsOn),
  /** Approval waits until the operator confirms or replaces the unconfirmed value. */
  blocks: Type.Optional(Type.Literal(true)),
}

/** An agent's MPN or manufacturer for a lot, with how the lot uses it. */
export const RecordIdentityValue = object({
  value: text,
  step: choice(['examine', 'research']),
  proposal_id: Id,
  ...valueSaid,
  ...agentUse,
  used: choice(['accepted', 'provisional', 'held', 'shown']),
})

/**
 * A value a stage proposed for a record, shown with its stage and source until the
 * operator confirms it. `proposed`: the record has no value of its own for the field yet;
 * `suggestion`: the operator's value stands and differs.
 */
export const RecordProposedValue = object({
  field: choice([
    'name',
    'description',
    'category',
    'mpn',
    'parameter',
    'label',
    'quantity',
    'batch',
    'stock_tags',
    'packaging',
    'condition',
    'stock_notes',
    'approximate',
    'tag',
  ]),
  /** A parameter's template. */
  template_pk: Type.Optional(PositivePk),
  /** The field as Records names it, such as a parameter's template. */
  label: text,
  value: text,
  /** What the step wrote, when the value maps it, such as a free-text condition. */
  original: Type.Optional(text),
  /** The stage that owns the field, or `context` for the operator's own lot and batch context. */
  step: ProposingStep,
  /** Every source a value combines, first `step`, when there are several. */
  steps: Type.Optional(Type.Array(ProposingStep, { minItems: 2, maxItems: 3, uniqueItems: true })),
  /** Set when the value is the lot's merged identity, as Match merged Research's amendments. */
  via: Type.Optional(Type.Literal('match')),
  /** The step's proposal; absent for context, which is no proposal. */
  proposal_id: Type.Optional(Id),
  /** An agent's level, medium and sources summary; context and combined values carry none. */
  ...valueSaid,
  /** The manufacturer an MPN is proposed with: the stage that gave it, its level and sources. */
  manufacturer: Type.Optional(
    object({ value: text, step: ProposingStep, ...valueSaid, ...proposedUse }),
  ),
  state: choice(['proposed', 'suggestion']),
  /** The change that confirms it alone; null when it can't be, with why in `blocked`. */
  confirm: Type.Union([RecordConfirmChange, Type.Null()]),
  blocked: Type.Optional(reasonText),
  /** What Research's searches established about a suggested Part tag, when known. */
  tag_check: Type.Optional(CategoryCheck),
  /** Confirming it differs from the lot's merged identity, so Match searches again. */
  identity_correction: Type.Optional(Type.Literal(true)),
  ...proposedUse,
})

/** What one approval can add to an existing Part a lot adds stock to or fills. */
export const RecordFill = object({
  kind: choice(['part_image', 'datasheet', 'parameter']),
  label: text,
  /**
   * `ready`: confirmed, so approval applies it. `confirmed_unavailable`: confirmed, but this
   * deployment can't apply it yet. Otherwise it waits for the operator.
   */
  state: choice([
    'ready',
    'confirmed_unavailable',
    'needs_confirmation',
    'needs_file',
    'needs_recheck',
  ]),
  detail: reasonText,
  /** A parameter fill: the lot it is confirmed for, the Part and the template Match found missing. */
  lot_id: Type.Optional(Id),
  part_pk: Type.Optional(PositivePk),
  template_pk: Type.Optional(PositivePk),
  /** Research's value for the template, when it proposed one, with its level and sources. */
  proposed: Type.Optional(object({ value: text, proposal_id: Id, ...valueSaid })),
  /** The operator's confirmed value. */
  confirmed: Type.Optional(object({ value: text, source: FillSource })),
  /**
   * The last round to plan this for the Part, from the fill's own lot, or for an image or datasheet
   * from any lot that uses the Part, and what it did.
   */
  last_planned: Type.Optional(PlannedRound),
  /**
   * Set when no lot it could go with can be approved again: the round that has the lot. Of several
   * lots, one a round may still give back speaks for all, so an added one means every lot is.
   */
  claimed_by: Type.Optional(LotRound),
})

/**
 * A change to what the existing Part a lot uses already holds: a new value for a parameter it
 * has one for, or a manufacturer or supplier part to add. What InvenTree holds is read on request.
 */
export const RecordPartChange = object({
  kind: choice(['parameter', 'manufacturer_part', 'supplier_part']),
  label: text,
  /** `confirmed_unavailable`: confirmed, but this deployment can't apply it yet. */
  state: choice(['ready', 'confirmed_unavailable', 'needs_confirmation']),
  detail: reasonText,
  lot_id: Id,
  part_pk: PositivePk,
  template_pk: Type.Optional(PositivePk),
  /** Research's value or MPN, and for an MPN its company, by name. */
  proposed: Type.Optional(
    object({ value: text, proposal_id: Id, company: Type.Optional(text), ...valueSaid }),
  ),
  /** The operator's confirmed value, and the one it replaces. */
  confirmed: Type.Optional(
    object({ value: text, source: FillSource, expected: ExpectedParameter }),
  ),
  /** The company part the operator chose to add. */
  chosen: Type.Optional(CompanyPartChoice),
  /** The last round of the lot to plan this for its Part, and what it did. */
  last_planned: Type.Optional(PlannedRound),
  /** Set when the lot can't be approved again: the round that has it. */
  claimed_by: Type.Optional(LotRound),
})

/** Where the app proposes a lot's stock goes, and why, until the operator confirms it. */
export const RecordLocationProposal = object({
  pk: PositivePk,
  /** The target context Match read it in; confirming in another is refused. */
  target_context_id: Id,
  /** Each lot it is proposed for, with the existing Part whose stock is there. */
  reasons: Type.Array(object({ lot_id: Id, reason: reasonText, part_pk: PositivePk }), {
    minItems: 1,
    maxItems: 100,
  }),
  /** The batch's observation of it, when Capture already holds one. */
  observation_id: Type.Union([Id, Type.Null()]),
})
/** The target record a record already is, so its current values can be read beside the batch's. */
export const RecordMapped = object({
  model: choice(['part', 'company', 'category', 'parameter_template', 'location']),
  pk: PositivePk,
})
/** A step's output that a record's values come from, which its session kept from an earlier one. */
export const RecordKeptOutput = object({
  proposal_id: Id,
  step: choice(['research', 'images']),
  lot_id: Id,
  /** The session job whose history holds both outputs. */
  job_id: Id,
  ...keptOutputFields,
  kept_from: Id,
})
export const MAX_RECORD_KEPT_OUTPUTS = 100
export const BatchRecord = object({
  /** Stable within the projection, e.g. `company:supplier:12`. */
  key: Type.String({ minLength: 1, maxLength: 256 }),
  type: RecordType,
  label: text,
  state: RecordState,
  /** The record edit target; null when the record is edited elsewhere or not at all. */
  target: Type.Union([RecordRef, Type.Null()]),
  fields: Type.Array(RecordField, { maxItems: 40 }),
  part_ids: Type.Array(Id, { maxItems: 100 }),
  lot_ids: Type.Array(Id, { maxItems: 100 }),
  decision: Type.Union([
    Type.Null(),
    object({
      code: choice([
        'part_choice_required',
        'location_required',
        'location_conflict',
        'location_draft_parent_invalid',
        'quantity_required',
        'location_groups_unavailable',
        'company_proposed_new',
        'field_unanswered',
        'value_unconfirmed',
      ]),
      detail: Type.String({ minLength: 1, maxLength: 512 }),
    }),
  ]),
  proposed: Type.Optional(RecordProposedCompany),
  unsupported: Type.Optional(Type.Array(RecordUnsupported, { maxItems: 40 })),
  /** Proposed catalogue records Review can create as drafts for this Part. */
  draft_offers: Type.Optional(Type.Array(RecordDraftOffer, { minItems: 1, maxItems: 34 })),
  /** The batch's catalogue draft this record is. */
  catalogue_draft: Type.Optional(object({ draft_id: Id, kind: CatalogueDraftKindSchema })),
  /** The new supplier of the batch's settings this record is. */
  supplier_draft: Type.Optional(object({ draft_id: Id })),
  /** On a draft: this deployment can't create catalogue records yet, so nothing is created. */
  catalogue_unapplied: Type.Optional(Type.Literal(true)),
  /** Present when Capture maps the record to one in the target. */
  mapped: Type.Optional(RecordMapped),
  /** On a new record: the round that made it, or may have. */
  made_by: Type.Optional(RecordRound),
  /**
   * A lot's fields with a question, each shown as a line under its row: a plain question, or
   * one whose value holds Research and Images, or approval.
   */
  asked: Type.Optional(
    Type.Array(
      object({
        field: AskingFieldName,
        line: choice(['question', 'holds_stages', 'holds_approval']),
      }),
      { minItems: 1, maxItems: 6 },
    ),
  ),
  /**
   * On a lot's stock item: the agents' MPN and manufacturer, each as the lot uses it. They
   * fill its Part, not the stock item, and one can stand here before the Part has a pair to show.
   */
  identity: Type.Optional(
    object({
      mpn: Type.Optional(RecordIdentityValue),
      manufacturer: Type.Optional(RecordIdentityValue),
    }),
  ),
  /** Values proposed for the record until the operator confirms them. */
  proposed_values: Type.Optional(Type.Array(RecordProposedValue, { minItems: 1, maxItems: 64 })),
  /** The outputs its values come from that were kept from an earlier one. */
  kept_outputs: Type.Optional(
    Type.Array(RecordKeptOutput, { minItems: 1, maxItems: MAX_RECORD_KEPT_OUTPUTS }),
  ),
  /** Confirms every proposed (not suggested) value in one edit. */
  confirm_all: Type.Optional(RecordConfirmChange),
  /**
   * On a stock item: this deployment adds stock without its stock details, so saving them here
   * doesn't yet change what is added to InvenTree.
   */
  stock_details_unapplied: Type.Optional(Type.Literal(true)),
  /** The Match decision of the lots taking an existing Part. */
  match_target: Type.Optional(
    object({
      decision: choice(['add_stock', 'fill_gaps']),
      part_pk: PositivePk,
      name: text,
      /** The lots decided so. Only these can change the Part; the record's others say nothing yet. */
      lot_ids: Type.Array(Id, { minItems: 1, maxItems: 100, uniqueItems: true }),
    }),
  ),
  /** What one approval can add to that existing Part. */
  fills: Type.Optional(Type.Array(RecordFill, { minItems: 1, maxItems: 40 })),
  /** What one approval can change on it, or add beside what it holds; at most what a plan holds. */
  part_changes: Type.Optional(Type.Array(RecordPartChange, { minItems: 1, maxItems: 300 })),
  /** This deployment can't change an existing Part yet, so nothing here can be confirmed. */
  part_changes_unapplied: Type.Optional(Type.Literal(true)),
  /**
   * On a Part that still needs its datasheet, when Research found no file for any of its lots: an
   * address the operator can fetch, and the newest copy already fetched from it.
   */
  datasheet_fetch: Type.Optional(
    object({
      lot_id: Id,
      url: Type.String({ minLength: 1, maxLength: 2048 }),
      copy: Type.Optional(
        object({
          evidence_id: Id,
          state: choice(['preparing', 'usable', 'unusable']),
          /** InvenTree would refuse the whole file, so pages must be cut from it. Omitted otherwise. */
          too_large: Type.Optional(Type.Literal(true)),
        }),
      ),
    }),
  ),
  location_proposal: Type.Optional(RecordLocationProposal),
  /** The nearest existing Part its step chose not to reuse, and why. */
  reuse: Type.Optional(
    object({
      reference: mappedReference('part'),
      label: text,
      reason: Type.String({ minLength: 1, maxLength: 2048 }),
    }),
  ),
  /** Why the step chose the Part's category, and the other choice it considered. */
  category_reason: Type.Optional(
    object({
      reason: Type.Union([Type.String({ minLength: 1, maxLength: 2048 }), Type.Null()]),
      alternative: Type.Union([
        object({
          name: text,
          reason: Type.Union([Type.String({ minLength: 1, maxLength: 2048 }), Type.Null()]),
        }),
        Type.Null(),
      ]),
    }),
  ),
  /** A new Part's category templates its step found no value for, with why. */
  required_missing: Type.Optional(
    Type.Array(
      object({
        template_pk: PositivePk,
        name: text,
        reason: Type.Union([Type.String({ minLength: 1, maxLength: 2048 }), Type.Null()]),
      }),
      { maxItems: 32 },
    ),
  ),
})
/** Every record a batch touches, read from capture state; it never changes a stored row. */
export const BatchRecords = object({
  batch_id: Id,
  revision: Revision,
  counts: Type.Array(object({ type: RecordType, new: count, existing: count, decide: count }), {
    maxItems: RECORD_TYPES.length,
  }),
  // At most 100 subjects. A Part yields 35 records of its own (itself, its manufacturer and
  // supplier parts, 32 parameters) and up to 67 shared ones (32 templates, 32 tags, a category,
  // two companies): 102 × 100 = 10,200. A lot yields a stock item and at most one location.
  records: Type.Array(BatchRecord, { maxItems: 12000 }),
})

/** At most this many mapped records are read from the target in one request. */
export const MAX_EXISTING_RECORDS = 50

/** Bounded set of batch record keys whose current target values are requested at a known revision. */
export const RecordExistingLookupRequest = object({
  revision: Revision,
  keys: Type.Array(Type.String({ minLength: 1, maxLength: 256 }), {
    minItems: 1,
    maxItems: MAX_EXISTING_RECORDS,
    uniqueItems: true,
  }),
})

/** Each mapped record's current values in the target, read on request; nothing is stored. */
export const RecordExistingValues = object({
  target_context_id: Id,
  records: Type.Array(
    Type.Union([
      object({
        key: Type.String({ minLength: 1, maxLength: 256 }),
        status: Type.Literal('found'),
        fields: Type.Array(
          object({
            name: Type.String({ minLength: 1, maxLength: 64 }),
            value: Type.Union([Type.String({ maxLength: 512 }), Type.Null()]),
          }),
          { maxItems: 8 },
        ),
      }),
      object({
        key: Type.String({ minLength: 1, maxLength: 256 }),
        status: Type.Union([Type.Literal('not_found'), Type.Literal('unavailable')]),
      }),
    ]),
    { maxItems: MAX_EXISTING_RECORDS },
  ),
  /** More records were mapped than one request reads. */
  truncated: Type.Boolean(),
})

/** A complete list, or as much of one as InvenTree gave; null when it gave none. */
const heldRows = <T extends TSchema>(row: T) =>
  Type.Union([
    object({ rows: Type.Array(row, { maxItems: 100 }), complete: Type.Boolean() }),
    Type.Null(),
  ])

const heldNumber = object({
  row_pk: PositivePk,
  company_pk: PositivePk,
  company: Type.String({ maxLength: 2048 }),
  number: Type.Union([Type.String({ maxLength: 2048 }), Type.Null()]),
})

/**
 * What an existing Part of the batch holds in the target, read on request; nothing is stored. A
 * list that isn't `complete` shows some rows, and proves nothing about what the Part lacks.
 */
export const ExistingPartHoldings = object({
  target_context_id: Id,
  part_pk: PositivePk,
  status: choice(['found', 'not_found', 'unavailable']),
  /** InvenTree refuses a change to a locked Part's parameters. */
  locked: Type.Boolean(),
  /** InvenTree refuses company parts, and their lists, unless true. Null when it wasn't read. */
  purchaseable: Type.Union([Type.Boolean(), Type.Null()]),
  parameters: heldRows(
    object({
      row_pk: PositivePk,
      template_pk: PositivePk,
      name: Type.Union([Type.String({ maxLength: 2048 }), Type.Null()]),
      data: Type.String({ maxLength: 2048 }),
    }),
  ),
  manufacturer_parts: heldRows(heldNumber),
  supplier_parts: heldRows(heldNumber),
})

export const recordSchemas = {
  RecordRef,
  RecordOperation,
  RecordChange,
  CatalogueDraftChange,
  RecordType,
  RecordState,
  RecordOrigin,
  RecordField,
  RecordConfirmChange,
  RecordProposedValue,
  RecordSources,
  RecordDraftOffer,
  RecordKeptOutput,
  BatchRecord,
  BatchRecords,
  RecordMapped,
  RecordExistingLookupRequest,
  RecordExistingValues,
  ExistingPartHoldings,
}

export type RecordRefDto = Static<typeof RecordRef>
export type RecordOperationDto = Static<typeof RecordOperation>
export type RecordChangeDto = Static<typeof RecordChange>
export type CatalogueDraftChangeDto = Static<typeof CatalogueDraftChange>
export type RecordTypeDto = Static<typeof RecordType>
export type RecordExistingLookupRequestDto = Static<typeof RecordExistingLookupRequest>
export type RecordStateDto = Static<typeof RecordState>
export type RecordOriginDto = Static<typeof RecordOrigin>
export type RecordFieldDto = Static<typeof RecordField>
export type ConfirmFillChangeDto = Static<typeof ConfirmFillChange>
export type ExpectedParameterDto = Static<typeof ExpectedParameter>
export type CompanyPartChoiceDto = Static<typeof CompanyPartChoice>
export type ConfirmCompanyPartChangeDto = Static<typeof ConfirmCompanyPartChange>
export type ConfirmLocationChangeDto = Static<typeof ConfirmLocationChange>
export type FillSourceDto = Static<typeof FillSource>
export type RecordConfirmChangeDto = Static<typeof RecordConfirmChange>
export type RecordProposedValueDto = Static<typeof RecordProposedValue>
export type RecordSourcesDto = Static<typeof RecordSources>
export type RecordSourceEntryDto = Static<typeof RecordSourceEntry>
export type RecordKeptOutputDto = Static<typeof RecordKeptOutput>
export type BatchRecordDto = Static<typeof BatchRecord>
export type RecordDraftOfferDto = Static<typeof RecordDraftOffer>
export type BatchRecordsDto = Static<typeof BatchRecords>
export type RecordMappedDto = Static<typeof RecordMapped>
export type RecordExistingValuesDto = Static<typeof RecordExistingValues>
export type ExistingPartHoldingsDto = Static<typeof ExistingPartHoldings>

/** A refusal; `partId` names the Part that caused it, when there is one. */
export class RecordEditError extends Error {
  readonly code: string
  readonly partId: string | undefined

  constructor(code: string, partId?: string) {
    super(code)
    this.code = code
    this.partId = partId
  }
}

type Reference = { observation_id: string; target_context_id: string; model: string; pk: string }
type Observation = {
  id: string
  model: string
  pk: string
  target_context_id: string
  mapping?: { kind: string; [key: string]: unknown }
}
/** The parts of a capture snapshot a record edit reads. */
export interface RecordSnapshot {
  parts: readonly { id: string; choice: { mode: string; spec?: CapturePartSpecDto } }[]
  lots: readonly { id: string; part_subject_id: string | null; retired: boolean }[]
  observations: readonly Observation[]
  catalogue_drafts: readonly CaptureCatalogueDraftRecordDto[]
  reference_drafts: readonly CaptureReferenceDraftRecordDto[]
}

export interface RecordScope {
  partIds: string[]
  /** Active lots of those Parts. */
  lotIds: string[]
}

function specOf(snapshot: RecordSnapshot, partId: string) {
  const part = snapshot.parts.find((item) => item.id === partId)
  if (!part) {
    throw new RecordEditError('record_not_found')
  }
  if (part.choice.mode !== 'create' || !part.choice.spec) {
    throw new RecordEditError('record_part_has_no_spec', partId)
  }
  return part.choice.spec
}

function specs(snapshot: RecordSnapshot) {
  return snapshot.parts.flatMap((part) =>
    part.choice.mode === 'create' && part.choice.spec
      ? [{ id: part.id, spec: part.choice.spec }]
      : [],
  )
}

function lotsOf(snapshot: RecordSnapshot, partIds: readonly string[]) {
  return snapshot.lots
    .filter((lot) => !lot.retired && lot.part_subject_id && partIds.includes(lot.part_subject_id))
    .map((lot) => lot.id)
}

/** The InvenTree PK a reference names, or undefined for a draft. */
export function pkOf(reference: Reference | { draft_id: string }) {
  return 'pk' in reference ? reference.pk : undefined
}

/** The key of the parameter a record ref names: its template's PK or draft identity. */
function parameterTarget(target: RecordRefDto & { kind: 'parameter' }) {
  return 'template_pk' in target ? `pk:${target.template_pk}` : `draft:${target.template_draft_id}`
}

/** The Parts a record belongs to, before any operation narrows it. */
export function recordScope(snapshot: RecordSnapshot, target: RecordRefDto): RecordScope {
  let partIds: string[]
  if (target.kind === 'company') {
    partIds = specs(snapshot)
      .filter(({ spec }) => {
        const company = spec[target.role]?.company
        return company !== undefined && pkOf(company) === target.pk
      })
      .map(({ id }) => id)
  } else if (target.kind === 'parameter_template') {
    partIds = specs(snapshot)
      .filter(({ spec }) => spec.parameters.some((item) => pkOf(item.template) === target.pk))
      .map(({ id }) => id)
  } else {
    specOf(snapshot, target.part_subject_id)
    partIds = [target.part_subject_id]
  }
  return { partIds, lotIds: lotsOf(snapshot, partIds) }
}

function observed(snapshot: RecordSnapshot, reference: Reference) {
  const found = snapshot.observations.find((item) => item.id === reference.observation_id)
  if (
    !found ||
    found.model !== reference.model ||
    found.pk !== reference.pk ||
    found.target_context_id !== reference.target_context_id ||
    found.mapping?.kind !== reference.model
  ) {
    throw new RecordEditError('mapping_observation_invalid')
  }
  return found.mapping
}

function requireRole(
  snapshot: RecordSnapshot,
  company: Reference,
  role: 'manufacturer' | 'supplier',
) {
  if (observed(snapshot, company)[role] !== true) {
    throw new RecordEditError('company_role_incompatible')
  }
}

/** The observed category mapping for `category` and `template` among `mappings`, if any. */
function mappingFor<R extends Reference>(
  snapshot: RecordSnapshot,
  mappings: readonly R[],
  category: string,
  template: string,
): R | undefined {
  // TODO(#1964): takes the read each mapping names, even if a later one shows another pair.
  return mappings.find((mapping) => {
    const value = observed(snapshot, mapping)
    return value.category_id === category && value.template_id === template
  })
}

type CategoryRef = CapturePartSpecDto['category']
type SpecParameterDto = CapturePartSpecDto['parameters'][number]

function draftOf(snapshot: RecordSnapshot, draftId: string) {
  return snapshot.catalogue_drafts.find((draft) => draft.draft_id === draftId)
}

/**
 * Whether a parameter's link pairs its template with the Part's category: an observed mapping for
 * existing records, or a link draft naming the same two.
 */
function requireLink(
  snapshot: RecordSnapshot,
  category: CategoryRef,
  parameter: Pick<SpecParameterDto, 'template' | 'category_mapping'>,
  partId: string,
) {
  const mapping = parameter.category_mapping
  if (isDraftReference(mapping)) {
    const link = draftOf(snapshot, mapping.draft_id)
    if (link?.kind !== 'category_parameter') {
      throw new RecordEditError('catalogue_draft_reference_invalid', partId)
    }
    if (
      !sameReference(link.value.category, category) ||
      !sameReference(link.value.template, parameter.template)
    ) {
      throw new RecordEditError('parameter_category_incompatible', partId)
    }
    return
  }
  const categoryPk = pkOf(category)
  const templatePk = pkOf(parameter.template)
  if (
    categoryPk === undefined ||
    templatePk === undefined ||
    !mappingFor(snapshot, [mapping], categoryPk, templatePk)
  ) {
    throw new RecordEditError('parameter_category_incompatible', partId)
  }
}

/** A draft an edit names must be one of this batch's, of that kind. */
function requireDraft(
  snapshot: RecordSnapshot,
  reference: Reference | { draft_id: string; kind: string },
) {
  if ('draft_id' in reference && draftOf(snapshot, reference.draft_id)?.kind !== reference.kind) {
    throw new RecordEditError('catalogue_draft_reference_invalid')
  }
}

/**
 * Refuses an edit that would replace a value its maker didn't see: every record edit passes the
 * value it was made from here. One that sets what is already saved replaces nothing, so any base
 * does; an absent value is null.
 */
function requireBase(
  { base, current, next }: { base: unknown; current: unknown; next?: unknown },
  partId: string,
) {
  if (base === undefined) {
    throw new RecordEditError('record_base_missing', partId)
  }
  const saved = current ?? null
  if (!sameValue(base, saved) && !(next !== undefined && sameValue(next, saved))) {
    throw new RecordEditError('record_field_changed', partId)
  }
}

/** Refuses an edit across Parts that would change one it wasn't shown as reaching. */
function requireBaseParts(basePartIds: readonly string[] | undefined, partId: string) {
  const base = basePartIds?.includes(partId) ? partId : null
  requireBase({ base: basePartIds && base, current: partId }, partId)
}

export function parameterNamesDraft(parameter: SpecParameterDto) {
  return isDraftReference(parameter.template) || isDraftReference(parameter.category_mapping)
}

function withDescription(spec: CapturePartSpecDto, value: string | null): CapturePartSpecDto {
  // An unset description is absent, so existing specs and their digests stay byte-identical.
  const { description: _previous, ...rest } = spec
  return value === null ? rest : { ...rest, description: value }
}

export interface RecordEditResult extends RecordScope {
  /** The rewritten spec of every Part the edit changes, in snapshot order. */
  specs: Map<string, CapturePartSpecDto>
}

type SetCategory = Extract<RecordOperationDto, { op: 'set_category' }>

/** The parameters a Part keeps in a new category, each mapped or dropped as the edit says. */
function recategorised(
  snapshot: RecordSnapshot,
  spec: CapturePartSpecDto,
  operation: SetCategory,
  partId: string,
) {
  const dropped = new Set([
    ...operation.drop_parameters.map((pk) => `pk:${pk}`),
    ...(operation.drop_draft_parameters ?? []).map((id) => `draft:${id}`),
  ])
  const parameters: SpecParameterDto[] = []
  for (const item of spec.parameters) {
    const key = referenceKey(item.template)
    if (dropped.has(key)) {
      const read = operation.base_dropped?.find((entry) => referenceKey(entry.template) === key)
      requireBase({ base: operation.base_dropped && (read ?? null), current: item }, partId)
      continue
    }
    const mapped = operation.parameter_mappings.find((entry) =>
      'template_pk' in entry
        ? key === `pk:${entry.template_pk}`
        : key === `draft:${entry.template_draft_id}`,
    )
    if (!mapped) {
      throw new RecordEditError('parameter_mapping_required', partId)
    }
    const next = { ...item, category_mapping: mapped.category_mapping }
    requireLink(snapshot, operation.reference, next, partId)
    parameters.push(next)
  }
  return parameters
}

/** Applies a record edit to the snapshot's Part specs; the server re-validates each result. */
export function applyRecordChange(
  snapshot: RecordSnapshot,
  change: RecordChangeDto,
): RecordEditResult {
  const { target, operation } = change
  const scope = recordScope(snapshot, target)
  if (!scope.partIds.length) {
    throw new RecordEditError('record_not_found')
  }

  const invalid = () => new RecordEditError('record_operation_invalid')

  const next = new Map<string, CapturePartSpecDto>()

  for (const partId of scope.partIds) {
    const spec = specOf(snapshot, partId)
    switch (operation.op) {
      case 'map_to_existing': {
        if (target.kind !== 'company') {
          throw invalid()
        }
        requireRole(snapshot, operation.reference, target.role)
        requireBaseParts(operation.base_parts, partId)
        next.set(partId, {
          ...spec,
          [target.role]: { ...spec[target.role]!, company: operation.reference },
        })
        break
      }
      case 'map_template': {
        if (target.kind !== 'parameter_template') {
          throw invalid()
        }
        if (operation.exclude_parts.includes(partId)) {
          break
        }
        requireBaseParts(operation.base_parts, partId)
        // Leaving a draft link needs the parameter as read, which a mapping across Parts can't
        // carry, so a Part whose parameter uses one must be left out.
        const own = spec.parameters.find((item) => pkOf(item.template) === target.pk)
        if (own && parameterNamesDraft(own)) {
          throw new RecordEditError('record_base_missing', partId)
        }
        const template = operation.template
        if (
          template.pk !== target.pk &&
          spec.parameters.some((item) => pkOf(item.template) === template.pk)
        ) {
          throw new RecordEditError('duplicate_parameter_mapping', partId)
        }
        const categoryPk = pkOf(spec.category)
        const mapping =
          categoryPk === undefined
            ? undefined
            : mappingFor(snapshot, operation.category_mappings, categoryPk, template.pk)
        if (!mapping) {
          throw new RecordEditError('parameter_category_incompatible', partId)
        }
        next.set(partId, {
          ...spec,
          parameters: spec.parameters.map((item) =>
            pkOf(item.template) === target.pk
              ? { ...item, template, category_mapping: mapping }
              : item,
          ),
        })
        break
      }
      case 'set_category': {
        if (target.kind !== 'part') {
          throw invalid()
        }
        const reference = operation.reference
        requireDraft(snapshot, reference)
        if (!('draft_id' in reference)) {
          observed(snapshot, reference)
        }
        requireBase({ base: operation.base, current: spec.category, next: reference }, partId)
        const parameters = recategorised(snapshot, spec, operation, partId)
        next.set(partId, { ...spec, category: reference, parameters })
        break
      }
      case 'set_name': {
        if (target.kind !== 'part') {
          throw invalid()
        }
        requireBase({ base: operation.base, current: spec.name, next: operation.value }, partId)
        next.set(partId, { ...spec, name: operation.value })
        break
      }
      case 'set_tags': {
        if (target.kind !== 'part') {
          throw invalid()
        }
        requireBase({ base: operation.base, current: spec.tags, next: operation.tags }, partId)
        next.set(partId, { ...spec, tags: operation.tags })
        break
      }
      case 'set_description': {
        if (target.kind !== 'part') {
          throw invalid()
        }
        requireBase(
          { base: operation.base, current: spec.description, next: operation.value },
          partId,
        )
        next.set(partId, withDescription(spec, operation.value))
        break
      }
      case 'set_parameter': {
        // A parameter keeps its template; mapping a template is `map_template`.
        if (target.kind !== 'parameter') {
          throw invalid()
        }
        const key = parameterTarget(target)
        if (referenceKey(operation.template) !== key) {
          throw invalid()
        }
        requireDraft(snapshot, operation.template)
        requireDraft(snapshot, operation.category_mapping)
        const parameter = {
          template: operation.template,
          category_mapping: operation.category_mapping,
          value: operation.value,
        }
        requireLink(snapshot, spec.category, parameter, partId)
        const existing = spec.parameters.find((item) => referenceKey(item.template) === key)
        requireBase({ base: operation.base, current: existing, next: parameter }, partId)
        next.set(partId, {
          ...spec,
          parameters: existing
            ? spec.parameters.map((item) =>
                referenceKey(item.template) === key ? parameter : item,
              )
            : [...spec.parameters, parameter],
        })
        break
      }
      case 'remove_parameter': {
        if (target.kind !== 'parameter') {
          throw invalid()
        }
        const key = parameterTarget(target)
        const existing = spec.parameters.find((item) => referenceKey(item.template) === key)
        if (!existing) {
          throw new RecordEditError('record_not_found')
        }
        requireBase({ base: operation.base, current: existing }, partId)
        next.set(partId, {
          ...spec,
          parameters: spec.parameters.filter((item) => referenceKey(item.template) !== key),
        })
        break
      }
      case 'set_mpn': {
        if (target.kind !== 'manufacturer_part') {
          throw invalid()
        }
        const company = operation.company
        requireDraft(snapshot, company)
        if (!('draft_id' in company)) {
          requireRole(snapshot, company, 'manufacturer')
        }
        const manufacturer = { company, mpn: operation.mpn }
        requireBase(
          { base: operation.base, current: spec.manufacturer, next: manufacturer },
          partId,
        )
        next.set(partId, { ...spec, manufacturer })
        break
      }
      case 'set_sku': {
        if (target.kind !== 'supplier_part') {
          throw invalid()
        }
        const company = operation.company
        if (!('draft_id' in company)) {
          requireRole(snapshot, company, 'supplier')
        } else if (!supplierDraft(snapshot, company.draft_id)) {
          throw new RecordEditError('supplier_draft_missing')
        }
        const supplier = { company, sku: operation.sku }
        requireBase({ base: operation.base, current: spec.supplier, next: supplier }, partId)
        next.set(partId, { ...spec, supplier })
        break
      }
    }
  }

  const partIds = [...next.keys()]
  if (!partIds.length) {
    // Every Part was excluded, so nothing would change.
    throw new RecordEditError('record_scope_empty')
  }
  return { specs: next, partIds, lotIds: lotsOf(snapshot, partIds) }
}

/** The confirmed, usable crop versions across the lots supplying one Part image. */
export function partImageChoice(versions: readonly string[]): 'missing' | 'ready' | 'conflict' {
  const count = new Set(versions).size
  if (!count) {
    return 'missing'
  }
  return count === 1 ? 'ready' : 'conflict'
}
