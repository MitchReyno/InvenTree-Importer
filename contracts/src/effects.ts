import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Id, PositivePk, Digest } from './scalars.ts'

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
      'link_stock_barcode',
      'stock_tags',
      'stock_attachment',
    ] as const
  ).map((value) => Type.Literal(value)),
)
/**
 * A `/5` plan's catalogue effects (300), plus the create, link, tags and up to eight stock
 * attachments of each of its ten stock lines.
 */
export const MAX_SUPPORTED_EFFECTS = 410
/**
 * Why an effect was refused or stopped: a Part image or gaps fill whose re-read found the field
 * no longer empty, a `/4` stock line whose key or item another barcode already holds, a `/4`
 * link the operator settled without the intake barcode, a `/4` link never sent whose item was
 * deleted, a `/5` stock item that held other tags than the ones planned, an attachment left unknown
 * that InvenTree has since deleted with its stock item or Part, a Part image or parameter fill left
 * unknown that it has since deleted with its Part, or a create, upload or tags update left unknown
 * whose own record it has since deleted. A `/5` change to an existing Part stops when the parameter
 * no longer holds the reviewed value, the Part is locked, its template no longer takes the approved
 * value, the Part already has a manufacturer or supplier part of that company, the company is no
 * longer a manufacturer or supplier, or the Part is no longer purchaseable.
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
    ] as const
  ).map((value) => Type.Literal(value)),
)
/** InvenTree's limit for a parameter's value, which a change's preview and conflict both show. */
export const PARAMETER_VALUE_MAX_CHARACTERS = 500
/** A `/5` Part waits for its new category and manufacturer, and 32 new templates and their links. */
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
  /** The choices a `/5` template is created with, whose `inputs` hold only their count and digest. */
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
  ]),
  /** InvenTree refused the latest create as invalid (400) and no record is attributed to it. */
  rejected: Type.Optional(Type.Literal(true)),
  /** The fields InvenTree's refusal of a `/5` catalogue create names, such as `units`. */
  refused_fields: Type.Optional(
    Type.Array(Type.String({ pattern: '^[a-z_]{1,64}$' }), { minItems: 1, maxItems: 8 }),
  ),
  /** Refused before sending: the field it expected to be empty was filled. Nothing was written. */
  conflict: Type.Optional(SupportedEffectConflict),
  /**
   * Unknown with no record attributed, so no check can settle it: look in InvenTree. It is never
   * sent again.
   */
  manual_inspection: Type.Optional(Type.Literal(true)),
  /** The item a `/4` conflict names: the key's owner, or the created item another barcode keys. */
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
  /** The `/4` stock line's latest key scan answered nothing provable; it may be resumed. */
  attribution_unreadable: Type.Optional(Type.Literal(true)),
  /** Never sent, and a record it was for or names is deleted, so it never will be. */
  target_deleted: Type.Optional(Type.Literal(true)),
  /**
   * Never sent, and the manufacturer part it needs was refused as a conflict, so it never will be.
   */
  dependency_conflict: Type.Optional(Type.Literal(true)),
  /**
   * Confirmed, but the Part or stock item it was written to has since been found deleted. What it
   * wrote may have gone too, or be left on no record.
   */
  parent_deleted: Type.Optional(Type.Literal(true)),
  /** The confirmed stock item a link, tags step or stock attachment belongs to, to inspect it by. */
  stock_item: Type.Optional(PositivePk),
})
export const effectsSchemas = {
  InventoryModel,
  InventoryPartSpec,
  InventoryMapping,
  SupportedEffectKind,
  SupportedEffectConflict,
  SupportedEffectPreview,
  PartOutput,
  SupportedEffectResult,
}
export type InventoryPartSpecDto = Static<typeof InventoryPartSpec>
export type InventoryMappingDto = Static<typeof InventoryMapping>
export type InventoryModelDto = Static<typeof InventoryModel>
export type SupportedEffectPreviewDto = Static<typeof SupportedEffectPreview>
export type SupportedEffectResultDto = Static<typeof SupportedEffectResult>
export type PartOutputDto = Static<typeof PartOutput>
