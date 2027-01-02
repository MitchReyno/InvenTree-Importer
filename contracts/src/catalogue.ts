import { Type, type Static } from '@sinclair/typebox'
import { Id, PositivePk } from './scalars.ts'
import { label, object } from './capture-primitives.ts'

/**
 * Bounded read-only catalogue projections for searchable reference pickers. A result is an
 * observation of what the configured target returned, never a selection or an inventory record
 * retained by the application; selecting one still uses the observation command.
 */
export const CATALOGUE_QUERY_MAX_CHARACTERS = 100
export const CATALOGUE_SEARCH_PAGE_SIZE = 50
export const CATALOGUE_CANDIDATE_LIMIT = 500

/** InvenTree shortens a longer path itself (`constructPathString`, InvenTree/helpers.py). */
export const CATEGORY_PATH_MAX_CHARACTERS = 250

export const CatalogueModel = Type.Union([
  Type.Literal('location'),
  Type.Literal('supplier'),
  Type.Literal('category'),
  Type.Literal('manufacturer'),
  Type.Literal('parameter_template'),
  Type.Literal('part'),
])
export const CatalogueQuery = object({
  q: Type.String({
    minLength: 1,
    maxLength: CATALOGUE_QUERY_MAX_CHARACTERS,
    pattern: '^[^\\u0000-\\u001f\\u007f]*$',
  }),
})

const description = Type.String({ maxLength: 2048 })
export const CatalogueLocation = object({
  kind: Type.Literal('location'),
  pk: PositivePk,
  name: label,
  description,
  /** Upstream hierarchy path, shown to distinguish similarly named locations. */
  path: Type.String({ maxLength: 2048 }),
  parent_pk: Type.Union([PositivePk, Type.Null()]),
  structural: Type.Boolean(),
})
export const CatalogueSupplier = object({
  kind: Type.Literal('supplier'),
  pk: PositivePk,
  name: label,
  description,
  manufacturer: Type.Boolean(),
})
export const CatalogueManufacturer = object({
  kind: Type.Literal('manufacturer'),
  pk: PositivePk,
  name: label,
  description,
  supplier: Type.Boolean(),
})
/** A template a Part's parameter can use: enabled, and for Parts or every model. */
export const CatalogueParameterTemplate = object({
  kind: Type.Literal('parameter_template'),
  pk: PositivePk,
  name: label,
  description,
  /** Empty for a template without units. */
  units: Type.String({ maxLength: 2048 }),
})
export const CataloguePart = object({
  kind: Type.Literal('part'),
  pk: PositivePk,
  name: label,
  description,
  /** Empty for a Part without one. */
  ipn: Type.String({ maxLength: 2048 }),
  active: Type.Boolean(),
  /** One that InvenTree keeps no stock of. */
  virtual: Type.Boolean(),
})
export const CatalogueCategory = object({
  kind: Type.Literal('category'),
  pk: PositivePk,
  name: label,
  description,
  /** Upstream hierarchy path, which tells apart categories that share a name. */
  path: Type.String({ minLength: 1, maxLength: CATEGORY_PATH_MAX_CHARACTERS }),
  parent_pk: Type.Union([PositivePk, Type.Null()]),
  /** Holds only subcategories, so InvenTree refuses a Part in it. */
  structural: Type.Boolean(),
})
export const CatalogueRecord = Type.Union([
  CatalogueLocation,
  CatalogueSupplier,
  CatalogueCategory,
  CatalogueManufacturer,
  CatalogueParameterTemplate,
  CataloguePart,
])

/** `loaded` records were read out of `total` reported by the target; truncated means partial. */
export const CatalogueCoverage = object({
  loaded: Type.Integer({ minimum: 0 }),
  total: Type.Integer({ minimum: 0 }),
  truncated: Type.Boolean(),
})

export const CatalogueSearch = object({
  model: CatalogueModel,
  target_context_id: Id,
  query: CatalogueQuery.properties.q,
  results: Type.Array(CatalogueRecord, { maxItems: CATALOGUE_SEARCH_PAGE_SIZE }),
  coverage: CatalogueCoverage,
  /** Exact numeric-ID lookup is separate from text search and never fuzzy-substitutes. */
  exact_id: Type.Union([
    object({ status: Type.Literal('not_requested') }),
    object({ status: Type.Literal('not_found') }),
    object({ status: Type.Literal('found'), record: CatalogueRecord }),
  ]),
})

export const CatalogueCandidates = object({
  model: CatalogueModel,
  target_context_id: Id,
  candidates: Type.Array(CatalogueRecord, { maxItems: CATALOGUE_CANDIDATE_LIMIT }),
  coverage: CatalogueCoverage,
})

/** More mappings than this in one category, its parents' included, are unavailable. */
export const CATEGORY_MAPPINGS_MAX = 100

/**
 * The parameter templates InvenTree maps to one category. A Part in it can't use a mapping of a
 * parent category, so those are left out.
 */
export const CategoryMappings = object({
  target_context_id: Id,
  category_pk: PositivePk,
  mappings: Type.Array(object({ pk: PositivePk, template_pk: PositivePk }), {
    maxItems: CATEGORY_MAPPINGS_MAX,
  }),
})

export const catalogueSchemas = {
  CatalogueModel,
  CatalogueQuery,
  CatalogueLocation,
  CatalogueSupplier,
  CatalogueCategory,
  CatalogueManufacturer,
  CatalogueParameterTemplate,
  CataloguePart,
  CatalogueRecord,
  CatalogueCoverage,
  CatalogueSearch,
  CatalogueCandidates,
  CategoryMappings,
}

export type CatalogueModelDto = Static<typeof CatalogueModel>
export type CatalogueRecordDto = Static<typeof CatalogueRecord>
export type CatalogueSearchDto = Static<typeof CatalogueSearch>
export type CatalogueCandidatesDto = Static<typeof CatalogueCandidates>
export type CategoryMappingsDto = Static<typeof CategoryMappings>
export type CatalogueCoverageDto = Static<typeof CatalogueCoverage>
