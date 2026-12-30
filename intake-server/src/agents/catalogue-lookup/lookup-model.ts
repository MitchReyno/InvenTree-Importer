import type { CatalogueSearchKindDto, VocabularyKindDto } from '@invimport/contracts'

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
  supplier: boolean
}

/** An InvenTree parameter template as a search found it. */
export interface FoundTemplate {
  pk: string
  name: string
  units: string | null
  /** Enabled, and for Parts or any model. */
  usable: boolean
  /** The model it is for; null for any. */
  model_type: string | null
}

/** A category's link to a template, as InvenTree lists it. */
export interface FoundLink {
  pk: string
  /** The category it is of, which is above the one listed when inherited. */
  category: string
  template: FoundTemplate
  /** The link is to a category above the one listed. */
  inherited: boolean
}

/** An InvenTree tag as a search found it. */
export interface FoundTag {
  pk: string
  name: string
}

export type FoundRecord = FoundCategory | FoundCompany | FoundTemplate | FoundLink

/** What a lookup asks for: a catalogue record, or a tag, which no batch keeps. */
export type CatalogueLookupModel = VocabularyKindDto | 'tag'

/** A search by words, one record by ID, or the links of one category. */
export type CatalogueLookupRequest =
  | { model: CatalogueSearchKindDto; query: string }
  | { model: VocabularyKindDto; pk: string }
  | { model: 'category_parameter'; category: string }

/** Or tags, every one with no words. */
export type LookupRequest = CatalogueLookupRequest | { model: 'tag'; query: string | null }
