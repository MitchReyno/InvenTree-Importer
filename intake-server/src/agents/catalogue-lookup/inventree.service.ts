import {
  CATALOGUE_LINKS_MAX_RESULTS,
  CATALOGUE_LOOKUP_MAX_RESULTS,
  TAG_LOOKUP_MAX_RESULTS,
  companiesAgree,
  companyWords,
  type CaptureObservationDto,
  type CatalogueSearchKindDto,
  type InventoryMappingDto,
  type VocabularyKindDto,
} from '@invimport/contracts'
import type { CatalogueReader } from '#/capture/catalogue.ts'
import { usableForParts } from '#/capture/part-spec.ts'
import type { ListedTemplate, PartReader } from '#/inventory/match-reads.ts'
import {
  type FoundCompany,
  type FoundLink,
  type FoundRecord,
  type FoundTag,
  type FoundTemplate,
} from './lookup-model.ts'

/**
 * The read-only InvenTree readers a lookup uses: the pickers' for categories, Match's for
 * companies and templates and for listing links, and `link` for one link by ID.
 */
export interface LookupReaders {
  catalogue: Pick<CatalogueReader, 'search' | 'record'>
  match: Pick<PartReader, 'list' | 'company' | 'templates' | 'listedTemplate' | 'linkedTemplates'>
  link: (pk: string) => Promise<{ label: string; mapping?: InventoryMappingDto } | 'not_found'>
}

export interface Found<Match = FoundRecord> {
  matches: Match[]
  /** At least how many InvenTree holds; more than `matches` when they are only some. */
  total: number
}

/** What a record's observation keeps of it. */
export type RecordFacts = Pick<
  CaptureObservationDto,
  'model' | 'pk' | 'label' | 'mapping' | 'path' | 'structural'
>

/** The record asked for, then any it can't be cited without, or why it can't be cited. */
export type ReadRecord = [RecordFacts, ...RecordFacts[]] | 'not_found' | 'parent_only' | 'unusable'

/** The longest name or units an observation, and `CatalogueLookup`, keeps. */
const NAME_MAX = 256

const tooLong = (text: string | null) => text !== null && [...text].length > NAME_MAX

const foundTemplate = (template: ListedTemplate): FoundTemplate => ({
  pk: template.pk,
  name: template.name,
  units: template.units,
  usable: usableForParts(template),
  model_type: template.model_type,
})

/**
 * One page as InvenTree gave it. A page that repeats a record has lost another, so it can't be given
 * as the whole answer. `linkedTemplates` checks its own.
 */
function unrepeated<Page extends Found<{ pk: string }>>(found: Page): Page {
  if (new Set(found.matches.map(({ pk }) => pk)).size < found.matches.length) {
    throw new Error('lookup_list_repeats_a_record')
  }
  return found
}

/** Enough of a short name's matches to put those that agree with the full name first. */
const WIDER_PAGE = 100

/**
 * InvenTree's answers to a session's searches and reads, by kind. An InvenTree that can't be read
 * is an error, never an empty answer.
 */
export function inventreeLookups({ catalogue, match, link }: LookupReaders) {
  async function companyPage(search: string, limit: number) {
    const page = await match.list({ kind: 'list_companies', search, limit, offset: 0 })
    // Match reads longer names than a record or an answer may hold.
    if (page.kind !== 'found' || page.rows.some(({ name }) => tooLong(name))) {
      throw new Error('company_search_unavailable')
    }
    const matches = page.rows.map((row): FoundCompany => ({
      pk: row.pk,
      name: row.name,
      manufacturer: row.is_manufacturer,
      supplier: row.is_supplier,
    }))
    return unrepeated({ matches, total: page.count })
  }

  async function readTemplate(pk: string): Promise<RecordFacts | 'not_found' | 'unusable'> {
    const found = await match.listedTemplate(pk)
    if (found.kind === 'not_found') {
      return 'not_found'
    }
    if (found.kind !== 'found') {
      throw new Error('template_read_unavailable')
    }
    if (!usableForParts(found.value)) {
      return 'unusable'
    }
    const { name: label, enabled, model_type } = found.value
    const mapping = { kind: 'parameter_template' as const, model_type, enabled }
    return { model: 'parameter_template', pk, label, mapping }
  }

  const searches: Record<CatalogueSearchKindDto, (query: string) => Promise<Found>> = {
    async category(query) {
      const found = await catalogue.search('category', query, CATALOGUE_LOOKUP_MAX_RESULTS)
      const matches = found.results.flatMap((record) =>
        record.kind === 'category'
          ? [
              {
                pk: record.pk,
                name: record.name,
                path: record.path,
                structural: record.structural,
              },
            ]
          : [],
      )
      return unrepeated({ matches, total: found.coverage.total })
    },
    /**
     * InvenTree needs every word of a search (`SEARCH_ORDER_FILTER`, `CompanyList`,
     * company/api.py), so "National Semiconductor Corporation" misses "National Semiconductor".
     * The name without its trade and legal endings is searched too, and its matches follow,
     * those that agree with the whole name first.
     */
    async company(query) {
      const asked = await companyPage(query, CATALOGUE_LOOKUP_MAX_RESULTS)
      const shorter = companyWords(query).join(' ')
      if (!shorter || shorter === query.toLowerCase()) {
        return asked
      }
      const wider = await companyPage(shorter, WIDER_PAGE)
      const listed = new Set(asked.matches.map(({ pk }) => pk))
      const more = wider.matches.filter(({ pk }) => !listed.has(pk))

      const agrees = ({ name }: FoundCompany) => companiesAgree(name, query)

      const matches = [
        ...asked.matches,
        ...more.filter(agrees),
        ...more.filter((company) => !agrees(company)),
      ]
      return {
        matches: matches.slice(0, CATALOGUE_LOOKUP_MAX_RESULTS),
        total: Math.max(asked.total, wider.total, matches.length),
      }
    },
    async parameter_template(query) {
      const page = await match.templates(query, CATALOGUE_LOOKUP_MAX_RESULTS)
      if (
        page.kind !== 'found' ||
        page.rows.some(({ name, units }) => tooLong(name) || tooLong(units))
      ) {
        throw new Error('template_search_unavailable')
      }
      return unrepeated({ matches: page.rows.map(foundTemplate), total: page.count })
    },
  }

  const reads: Record<VocabularyKindDto, (pk: string) => Promise<ReadRecord>> = {
    async category(pk) {
      const found = await catalogue.record('category', pk)
      if (found.status === 'not_found') {
        return 'not_found'
      }
      if (found.status !== 'found' || found.record.kind !== 'category') {
        throw new Error('category_read_unavailable')
      }
      const { name, path, structural } = found.record
      return structural
        ? 'parent_only'
        : [{ model: 'category', pk, label: name, mapping: { kind: 'category' }, path, structural }]
    },
    async company(pk) {
      const found = await match.company(pk)
      if (found.kind === 'not_found') {
        return 'not_found'
      }
      if (found.kind !== 'found') {
        throw new Error('company_read_unavailable')
      }
      const { name, manufacturer, supplier } = found.value
      const mapping = { kind: 'company' as const, manufacturer, supplier }
      return [{ model: 'company', pk, label: name, mapping }]
    },
    async parameter_template(pk) {
      const template = await readTemplate(pk)
      return typeof template === 'string' ? template : [template]
    },
    /** A parameter cites a link together with its template, so both are read. */
    async category_parameter(pk) {
      const found = await link(pk)
      if (found === 'not_found') {
        return found
      }
      if (found.mapping?.kind !== 'category_parameter') {
        throw new Error('link_read_unavailable')
      }
      const template = await readTemplate(found.mapping.template_id)
      if (template === 'not_found') {
        // Deleted between the two reads, and its links with it.
        return template
      }
      return template === 'unusable'
        ? template
        : [{ model: 'category_parameter', pk, ...found }, template]
    },
  }

  /**
   * The templates InvenTree links to a category, its own links first. Asked about a category it
   * doesn't have, InvenTree lists every link there is, so the category is read after the list.
   */
  async function links(category: string): Promise<Found | 'not_found'> {
    const listed = await match.linkedTemplates(category)
    if ((await reads.category(category)) === 'not_found') {
      return 'not_found'
    }
    if (
      listed.kind !== 'found' ||
      listed.rows.length > CATALOGUE_LINKS_MAX_RESULTS ||
      listed.rows.some(({ template }) => tooLong(template.name) || tooLong(template.units))
    ) {
      throw new Error('link_list_unavailable')
    }
    const matches = listed.rows.map((row): FoundLink => ({
      pk: row.pk,
      category: row.category,
      template: foundTemplate(row.template),
      inherited: row.category !== category,
    }))
    return {
      matches: [
        ...matches.filter(({ inherited }) => !inherited),
        ...matches.filter(({ inherited }) => inherited),
      ],
      total: listed.count,
    }
  }

  /** The tags whose names hold the words, or with none InvenTree's first tags by name. */
  async function tags(query: string | null): Promise<Found<FoundTag>> {
    const page = await match.list({
      kind: 'list_tags',
      ...(query === null ? {} : { search: query }),
      limit: TAG_LOOKUP_MAX_RESULTS,
      offset: 0,
    })
    if (page.kind !== 'found' || page.rows.some(({ name }) => tooLong(name))) {
      throw new Error('tag_list_unavailable')
    }
    return unrepeated({ matches: page.rows, total: page.count })
  }

  return {
    tags,
    search: (kind: CatalogueSearchKindDto, query: string) => searches[kind](query),
    read: (kind: VocabularyKindDto, pk: string) => reads[kind](pk),
    links,
  }
}
