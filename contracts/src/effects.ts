import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Id, IsoTime, PositivePk, Digest } from './scalars.ts'
import { RoundRef } from './round-ref.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

const text = Type.String({ minLength: 1, maxLength: 256 })
export const InventoryModel = Type.Union(
  (
    ['part', 'location', 'category', 'parameter_template', 'category_parameter', 'company'] as const
  ).map((value) => Type.Literal(value)),
)

export const mappedReference = <
  M extends 'category' | 'parameter_template' | 'category_parameter' | 'company' | 'part',
>(
  model: M,
) =>
  object({ observation_id: Id, target_context_id: Id, model: Type.Literal(model), pk: PositivePk })

/** InvenTree's Part description limit; an unset description is absent, never empty. */
export const PartDescription = Type.String({
  minLength: 1,
  maxLength: 250,
  // One line with no outer whitespace, so the target stores exactly what is confirmed.
  pattern: '^\\S(?:[^\\r\\n]*\\S)?$',
})

export const InventoryPartSpec = object({
  name: text,
  description: Type.Optional(PartDescription),
  category: mappedReference('category'),
  parameters: Type.Array(
    object({
      template: mappedReference('parameter_template'),
      category_mapping: mappedReference('category_parameter'),
      value: text,
    }),
    { maxItems: 32 },
  ),
  manufacturer: Type.Union([
    Type.Null(),
    object({ company: mappedReference('company'), mpn: text }),
  ]),
  supplier: Type.Union([Type.Null(), object({ company: mappedReference('company'), sku: text })]),
  tags: Type.Array(Type.String({ minLength: 1, maxLength: 100, pattern: '[^\\s]' }), {
    maxItems: 32,
    uniqueItems: true,
  }),
})
export const InventoryMapping = Type.Union([
  object({ kind: Type.Literal('category') }),
  object({
    kind: Type.Literal('parameter_template'),
    model_type: Type.Union([Type.Literal('part.part'), Type.Null()]),
    enabled: Type.Boolean(),
  }),
  object({
    kind: Type.Literal('category_parameter'),
    category_id: PositivePk,
    template_id: PositivePk,
  }),
  object({ kind: Type.Literal('company'), manufacturer: Type.Boolean(), supplier: Type.Boolean() }),
])
export const SupportedEffectKind = Type.Union(
  (
    [
      'create_stock',
      'create_part',
      'parameter',
      'manufacturer',
      'supplier',
      'part_attachment',
      'create_location',
      'create_company',
      'create_category',
      'create_template',
      'create_category_link',
      'create_manufacturer',
      'part_image',
      'datasheet_fill',
      'parameter_fill',
      'parameter_change',
      'add_manufacturer_part',
      'add_supplier_part',
      'manufacturer_datasheet',
      'create_order',
      'order_note',
      'create_order_line',
      'issue_order',
      'complete_order',
      'link_stock_barcode',
      'stock_tags',
      'stock_note',
      'stock_attachment',
    ] as const
  ).map((value) => Type.Literal(value)),
)
/**
 * A plan's catalogue effects (300), plus the create, link, tags, note and up to eight stock
 * attachments of each of its ten stock lines, and its purchase order's four steps and ten lines.
 */
export const MAX_SUPPORTED_EFFECTS = 434
/** Files a plan puts on one Part: cut pages, and the document they were cut from. */
export const MAX_PART_FILES = 2
/**
 * Why an effect was refused or stopped: a Part image or gaps fill whose re-read found the field
 * no longer empty, a stock line whose key or item another barcode already holds, a
 * link the operator settled without the intake barcode, a link never sent whose item was
 * deleted, a stock item that held other tags than the ones planned, an attachment left unknown
 * that InvenTree has since deleted with its stock item or Part, a Part image or parameter fill left
 * unknown that it has since deleted with its Part, or a create, upload or tags update left unknown
 * whose own record it has since deleted. A change to an existing Part stops when the parameter
 * no longer holds the reviewed value, the Part is locked, its template no longer takes the approved
 * value, the Part already has a manufacturer or supplier part of that company, the company is no
 * longer a manufacturer or supplier, or the Part is no longer purchaseable. Or the operator's
 * answer for an unknown effect: it made nothing, or its record is kept as it is. Or an item
 * InvenTree has may be the one an earlier round of a stock line made, though the operator said that
 * round made nothing. A purchase order's steps stop when several orders have its tag, or the one
 * that has it differs; when someone moved it to another status; when a lot's line differs or
 * something was received on it; when an InvenTree setting would complete it early or convert a
 * price; or when the Part is virtual. Or the operator left it as it was, its status unchanged.
 */
export const SupportedEffectConflict = Type.Union(
  (
    [
      'image_present',
      'datasheet_present',
      'parameter_present',
      'parameter_filled',
      'parameter_missing',
      'attribution_key_taken',
      'attribution_conflict',
      'attribution_key_unlinked',
      'link_not_attributed',
      'attachment_parent_missing',
      'link_item_missing',
      'part_missing',
      'own_record_missing',
      'tags_conflict',
      'existing_value_changed',
      'part_locked',
      'parameter_value_refused',
      'manufacturer_part_present',
      'supplier_part_present',
      'company_role_missing',
      'part_not_purchaseable',
      'create_not_made',
      'record_kept_as_found',
      'earlier_stock_found',
      'order_not_unique',
      'order_differs',
      'order_status_changed',
      'order_line_differs',
      'order_line_received',
      'order_settings_changed',
      'order_left_as_is',
      'part_virtual',
    ] as const
  ).map((value) => Type.Literal(value)),
)
/** InvenTree's limit for a parameter's value, which a change's preview and conflict both show. */
export const PARAMETER_VALUE_MAX_CHARACTERS = 500
/** A Part waits for its new category and manufacturer, and 32 new templates and their links. */
const MAX_EFFECT_DEPENDENCIES = 66
export const SupportedEffectPreview = object({
  operation_key: Id,
  /** The Part subject, or the draft a new location, company or catalogue record comes from. */
  part_subject_id: Id,
  kind: SupportedEffectKind,
  label: text,
  dependencies: Type.Array(Id, { maxItems: MAX_EFFECT_DEPENDENCIES, uniqueItems: true }),
  inputs: Type.Record(
    Type.String({ maxLength: 64 }),
    Type.String({ maxLength: PARAMETER_VALUE_MAX_CHARACTERS }),
    { maxProperties: 16 },
  ),
  /** The choices a template is created with, whose `inputs` hold only their count and digest. */
  choices: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 100 }), { minItems: 1, maxItems: 48 }),
  ),
})
export const PartOutput = object({
  label: text,
  operation_key: Id,
  part_subject_id: Id,
  spec_sha256: Digest,
  certainty: Type.Union([Type.Literal('none'), Type.Literal('unknown'), Type.Literal('confirmed')]),
  remote_pks: Type.Array(PositivePk, { uniqueItems: true }),
  /** Later work may use the Part: confirmed, not inspected as missing or changed, not deleted. */
  usable: Type.Boolean(),
  /** InvenTree told this run that the Part was deleted; it is never created again. */
  deleted: Type.Optional(Type.Literal(true)),
  verification: Type.Union([
    Type.Null(),
    Type.Literal('matches'),
    Type.Literal('missing_or_changed'),
    Type.Literal('unavailable'),
  ]),
})
/** The most stock items one "nothing was made" answer looks through, shows or rules out. */
export const MAX_MATCHING_STOCK = 100
/** Stock equal to what a lost create sent, which the operator says is or isn't the one. */
export const MatchingStock = object({
  pk: PositivePk,
  quantity: Type.String({ maxLength: 64 }),
  location_pk: Type.Union([Type.Null(), PositivePk]),
  batch: Type.String({ maxLength: 256 }),
  /** When InvenTree says it was created: its own text, in its own zone, which it doesn't name. */
  inventree_created: Type.String({ maxLength: 64 }),
})
/** What the latest check of an unknown effect's record found, when it didn't match. */
export const EffectRecordCheck = object({
  remote_pk: PositivePk,
  /**
   * `differs`: the effect's own kind of record, on its own Part or item, with other values.
   * `elsewhere`: on another. `older`: stock made before the create was sent.
   */
  found: Type.Union(
    (['differs', 'elsewhere', 'older', 'missing', 'unreadable'] as const).map((value) =>
      Type.Literal(value),
    ),
  ),
  /** The sent fields it holds other values for, by InvenTree's names. */
  fields: Type.Array(Type.String({ pattern: '^[A-Za-z_]{1,64}$' }), { maxItems: 8 }),
  /** The operator may keep it as it is, which settles the effect. */
  keepable: Type.Boolean(),
})
/** What an unknown effect's operator can answer, given only while nothing is still being sent. */
export const EffectAnswers = object({
  /** The record is lost: it may have been made, but nothing names it. */
  lost: Type.Union([
    Type.Null(),
    object({
      /** When "nothing was made" is accepted, and whether it is by now. */
      not_made_from: IsoTime,
      not_made_ready: Type.Boolean(),
      /** Stock that contradicts the latest "nothing was made". */
      matching_stock: Type.Array(MatchingStock, { maxItems: MAX_MATCHING_STOCK }),
      /** That answer's look through InvenTree's stock didn't finish, so it settled nothing. */
      stock_unread: Type.Boolean(),
    }),
  ]),
  check: Type.Union([Type.Null(), EffectRecordCheck]),
})
/** What the operator can say of a step no round can send. */
export const HandAnswer = Type.Union([Type.Literal('done'), Type.Literal('nothing_to_do')])
/** What they said of one. It says nothing of what this app sent. */
export const HandRecord = object({ answer: HandAnswer, answered_at: IsoTime })
/** A record in InvenTree that a step goes on. */
export const StepRecord = object({
  /** InvenTree's own name for the kind of record. */
  model: Type.Union(
    (['part', 'stockitem', 'manufacturerpart', 'purchaseorder'] as const).map((value) =>
      Type.Literal(value),
    ),
  ),
  pk: PositivePk,
  /** A round of the batch last found it deleted, or the Part that takes it along. */
  deleted: Type.Optional(Type.Literal(true)),
})
export const SupportedEffectResult = object({
  ...SupportedEffectPreview.properties,
  certainty: Type.Union([Type.Literal('none'), Type.Literal('unknown'), Type.Literal('confirmed')]),
  remote_pks: Type.Array(PositivePk, { uniqueItems: true }),
  verification: Type.Union([
    Type.Null(),
    Type.Literal('matches'),
    Type.Literal('missing_or_changed'),
    Type.Literal('unavailable'),
  ]),
  recovery_action: Type.Union([
    Type.Null(),
    Type.Literal('resume_effect'),
    Type.Literal('verify_effect'),
    Type.Literal('resend_link'),
    Type.Literal('settle_without_link'),
    Type.Literal('resend_tags'),
    Type.Literal('resend_receive'),
    Type.Literal('settle_not_received'),
    Type.Literal('resend_order_action'),
    Type.Literal('leave_order_as_is'),
  ]),
  /**
   * InvenTree refused the write's values (400) and stored nothing. It is never sent again. An
   * update, link or tags step still names the record it was sent to in `remote_pks`.
   */
  rejected: Type.Optional(Type.Literal(true)),
  /** The fields InvenTree's refusal names, such as `units`. */
  refused_fields: Type.Optional(
    Type.Array(Type.String({ pattern: '^[a-z_]{1,64}$' }), { minItems: 1, maxItems: 8 }),
  ),
  /** Refused before sending: the field it expected to be empty was filled. Nothing was written. */
  conflict: Type.Optional(SupportedEffectConflict),
  /** When that conflict was recorded, for one that is the operator's own answer. */
  effect_answered_at: Type.Optional(IsoTime),
  /** What the operator can answer for an unknown effect nothing else can settle. */
  effect_answers: Type.Optional(EffectAnswers),
  /** The item a conflict names: the key's owner, or the created item another barcode keys. */
  key_owner: Type.Optional(PositivePk),
  /**
   * What a refused change to an existing Part found there: the parameter's value now, or the MPN or
   * SKU of the company part it already has. Null when InvenTree holds no number.
   */
  existing_record: Type.Optional(
    object({
      pk: PositivePk,
      value: Type.Union([Type.String({ maxLength: PARAMETER_VALUE_MAX_CHARACTERS }), Type.Null()]),
    }),
  ),
  /** The stock line's latest key scan answered nothing provable; it may be resumed. */
  attribution_unreadable: Type.Optional(Type.Literal(true)),
  /** Never sent, and a record it was for or names is deleted, so it never will be. */
  target_deleted: Type.Optional(Type.Literal(true)),
  /** With `target_deleted`: the create of its round it waits for, when that is what a record is gone for. */
  deleted_need: Type.Optional(Id),
  /** Never sent, and a create it needs made nothing or was kept as found, so it never will be. */
  not_sent_because: Type.Optional(
    Type.Union([Type.Literal('not_made'), Type.Literal('kept_as_found')]),
  ),
  /**
   * Confirmed, but the Part or stock item it was written to has since been found deleted. What it
   * wrote may have gone too, or be left on no record.
   */
  parent_deleted: Type.Optional(Type.Literal(true)),
  /** With `parent_deleted`: the Part its record was moved to, when that is the one deleted. */
  moved_to_part: Type.Optional(PositivePk),
  /** The confirmed stock item a link, tags step or stock attachment belongs to, to inspect it by. */
  stock_item: Type.Optional(PositivePk),
  /** This round never made it, and a lot that needs it can be prepared and approved again. */
  may_prepare_again: Type.Optional(Type.Literal(true)),
  /**
   * This round never made it, and nobody has anything left to do about it: no lot wants it any
   * more, it needed a record the operator kept, or each lot that wants it is excluded, or went into a
   * later round without it or into one that asks for it itself.
   */
  needs_nobody: Type.Optional(Type.Literal(true)),
  /**
   * The batch's lots that still want what this step was for. Always sent for one this round never
   * made, or whose record the operator kept or left as it was, and empty when no lot is known to.
   * With `may_prepare_again`, only those that could take it into another round, excluded ones too.
   * An order's step, or a supplier part with a made-up number, lists every lot it could be for.
   */
  wanted_by: Type.Optional(Type.Array(Id, { maxItems: 100, uniqueItems: true })),
  /**
   * The record in InvenTree this step goes on, once no round can send it, or only one of a lot that
   * is excluded. Left out while that isn't known, and for a step that makes a record of its own.
   */
  goes_on: Type.Optional(StepRecord),
  /** What the operator can say of this step now: it was done in InvenTree, or needs nothing done. */
  hand_answers: Type.Optional(Type.Array(HandAnswer, { minItems: 1, maxItems: 2 })),
  /** What they said of it, while that counts. The step is still one this round never made. */
  hand_record: Type.Optional(HandRecord),
  /** This round never made it, and this later one was approved to. */
  prepared_again: Type.Optional(RoundRef),
})
export const effectsSchemas = {
  InventoryModel,
  InventoryPartSpec,
  InventoryMapping,
  SupportedEffectKind,
  SupportedEffectConflict,
  SupportedEffectPreview,
  PartOutput,
  MatchingStock,
  EffectRecordCheck,
  EffectAnswers,
  HandAnswer,
  HandRecord,
  StepRecord,
  SupportedEffectResult,
}
export type InventoryPartSpecDto = Static<typeof InventoryPartSpec>
export type InventoryMappingDto = Static<typeof InventoryMapping>
export type InventoryModelDto = Static<typeof InventoryModel>
export type SupportedEffectPreviewDto = Static<typeof SupportedEffectPreview>
export type HandAnswerDto = Static<typeof HandAnswer>
export type HandRecordDto = Static<typeof HandRecord>
export type StepRecordDto = Static<typeof StepRecord>
export type SupportedEffectResultDto = Static<typeof SupportedEffectResult>
export type PartOutputDto = Static<typeof PartOutput>
export type MatchingStockDto = Static<typeof MatchingStock>
export type EffectRecordCheckDto = Static<typeof EffectRecordCheck>
export type EffectAnswersDto = Static<typeof EffectAnswers>
