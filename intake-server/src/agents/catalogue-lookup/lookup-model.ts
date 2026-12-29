import type { CatalogueSearchKindDto, VocabularyKindDto } from '@invimport/contracts'
import { PART_PARAMETER_MODEL } from '#/inventory/match-reads.ts'

/** How long a session waits for one lookup. The web process never answers one past it. */
export const CATALOGUE_LOOKUP_WAIT_MS = 15_000

/** The lookups one session attempt may make: a few searches and a read for each lot of a group. */
export const CATALOGUE_LOOKUPS_PER_ATTEMPT = 60

/** Research stops adding records here, which leaves the operator room under the batch's limit. */
export const RESEARCH_OBSERVATION_CAPACITY = 80

/** It stops adding templates and links sooner, so a later lot has room for its category and maker. */
export const TEMPLATE_OBSERVATION_CAPACITY = 60

/**
 * `answered` holds a search's matches or the record saved. The rest say why there is none:
 * InvenTree has no such record, it is a category that holds only subcategories or a template no
 * Part can use, the batch has no room, InvenTree couldn't be read, or the session stopped waiting.
 */
export type CatalogueLookupState =
  | 'pending'
  | 'answered'
  | 'not_found'
  | 'parent_only'
  | 'unusable'
  | 'full'
  | 'unavailable'
  | 'expired'

/** An InvenTree category as a search found it. */
export interface FoundCategory {
  pk: string
  name: string
  path: string
  structural: boolean
}

/** An InvenTree company as a search found it. */
export interface FoundCompany {
  pk: string
  name: string
  manufacturer: boolean
}

/** An InvenTree parameter template as a search found it. */
export interface FoundTemplate {
  pk: string
  name: string
  units: string | null
  /** Enabled, and for Parts or any model. */
  usable: boolean
}

/** Whether a Part's parameter can use a template, as `assertPartSpecMappings` requires. */
export const usableForParts = (template: { enabled: boolean; model_type: string | null }) =>
  template.enabled && (template.model_type === null || template.model_type === PART_PARAMETER_MODEL)

/** A category's link to a template, as InvenTree lists it. */
export interface FoundLink {
  pk: string
  template: FoundTemplate
  /** The link is to a category above the one listed. */
  inherited: boolean
}

export type FoundRecord = FoundCategory | FoundCompany | FoundTemplate | FoundLink

/** A search by words, one record by ID, or the links of one category. */
export type CatalogueLookupRequest =
  | { model: CatalogueSearchKindDto; query: string }
  | { model: VocabularyKindDto; pk: string }
  | { model: 'category_parameter'; category: string }
