import { Type, type Static } from '@sinclair/typebox'
import { Id } from './scalars.ts'
import { object } from './capture-primitives.ts'
import { ManualStockDetails } from './manual.ts'

const choice = <const T extends readonly string[]>(values: T) =>
  Type.Union(values.map((value) => Type.Literal(value)))

export const PREPARATION_NODE_KINDS = [
  'category',
  'parameter_template',
  'category_parameter',
  'company',
  'part',
  'manufacturer_part',
  'supplier_part',
  'parameter',
  'location',
  'stock_item',
  'attachment',
  'purchase_order',
  'order_line',
] as const

/**
 * One record a preparation creates or uses. `parent_key` places it under its category, Part,
 * stock item or order; `location_key` places a stock item under its location. Both views read this list.
 */
export const PreparationNode = object({
  key: Type.String({ minLength: 1, maxLength: 160 }),
  kind: choice(PREPARATION_NODE_KINDS),
  label: Type.String({ minLength: 1, maxLength: 512 }),
  /** What else a new record carries, such as a Part's description and tags. */
  detail: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
  /** `not_ticked` is a lot of the batch this preparation leaves out; `detail` says why. */
  state: choice(['new', 'update', 'exists', 'choose', 'not_ticked'] as const),
  parent_key: Type.Union([Type.String({ minLength: 1, maxLength: 160 }), Type.Null()]),
  location_key: Type.Union([Type.String({ minLength: 1, maxLength: 160 }), Type.Null()]),
  /** The lot a stock item or its attachment comes from, for its link into Review. */
  lot_id: Type.Union([Id, Type.Null()]),
  /** The batch Part a node belongs to, for its link to the record in Review. */
  part_subject_id: Type.Union([Id, Type.Null()]),
  /** What a new stock item is added with besides its Part, quantity and location. */
  stock_details: Type.Optional(ManualStockDetails),
  /** What an update changes on an existing record, field by field; null is no value. */
  changes: Type.Optional(
    Type.Array(
      object({
        field: Type.String({ minLength: 1, maxLength: 128 }),
        before: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
        after: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
      }),
      // An existing Part gains at most 32 fills, an image and a datasheet.
      { maxItems: 60 },
    ),
  ),
})

/** Read from the stored plan; `nodes` is null for a plan version this build cannot place. */
export const PreparationTree = object({
  preparation_id: Id,
  plan_version: Type.String({ minLength: 1, maxLength: 64 }),
  nodes: Type.Union([Type.Array(PreparationNode, { maxItems: 2000 }), Type.Null()]),
  /** The nodes show every write the plan makes; approval waits until they do. */
  complete: Type.Boolean(),
})

export const preparationTreeSchemas = { PreparationNode, PreparationTree }

export type PreparationNodeDto = Static<typeof PreparationNode>
export type PreparationNodeKind = (typeof PREPARATION_NODE_KINDS)[number]
export type PreparationTreeDto = Static<typeof PreparationTree>
