import {
  CATALOGUE_LOOKUP_MAX_RESULTS,
  companiesAgree,
  companyWords,
  type CaptureObservationDto,
  type CatalogueLookupKindDto,
} from '@invimport/contracts'
import type { CatalogueReader } from '#/capture/catalogue.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { FoundCompany, FoundRecord } from './lookup-model.ts'

/** The read-only InvenTree readers a lookup uses: the pickers' for categories, Match's for the rest. */
export interface LookupReaders {
  catalogue: Pick<CatalogueReader, 'search' | 'record'>
  match: Pick<MatchReader, 'list' | 'company'>
}

export interface Found {
  matches: FoundRecord[]
  /** At least how many InvenTree holds; more than `matches` when they are only some. */
  total: number
}

/** What a record's observation keeps of it, or why it can't be cited. */
export type ReadRecord =
  | Pick<CaptureObservationDto, 'model' | 'label' | 'mapping' | 'path' | 'structural'>
  | 'not_found'
  | 'parent_only'

interface KindReads {
  search: (query: string) => Promise<Found>
  read: (pk: string) => Promise<ReadRecord>
}

/** The longest name an observation, and `CatalogueLookup`, keeps. */
const NAME_MAX = 256
/** Enough of a short name's matches to put those that agree with the full name first. */
const WIDER_PAGE = 100

/**
 * InvenTree's answers to a session's searches and reads, by kind. An InvenTree that can't be read
 * is an error, never an empty answer.
 */
export function inventreeLookups({ catalogue, match }: LookupReaders) {
  async function companyPage(search: string, limit: number) {
    const page = await match.list({ kind: 'list_companies', search, limit, offset: 0 })
    // Match reads longer names than a record or an answer may hold.
    if (page.kind !== 'found' || page.rows.some(({ name }) => [...name].length > NAME_MAX)) {
      throw new Error('company_search_unavailable')
    }
    const matches = page.rows.map(({ pk, name, is_manufacturer: manufacturer }): FoundCompany => ({
      pk,
      name,
      manufacturer,
    }))
    return { matches, total: page.count }
  }

  const kinds: Record<CatalogueLookupKindDto, KindReads> = {
    category: {
      async search(query) {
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
        return { matches, total: found.coverage.total }
      },
      async read(pk) {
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
          : { model: 'category', label: name, mapping: { kind: 'category' }, path, structural }
      },
    },
    company: {
      /**
       * InvenTree needs every word of a search (`SEARCH_ORDER_FILTER`, `CompanyList`,
       * company/api.py), so "National Semiconductor Corporation" misses "National Semiconductor".
       * The name without its trade and legal endings is searched too, and its matches follow,
       * those that agree with the whole name first.
       */
      async search(query) {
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
      async read(pk) {
        const found = await match.company(pk)
        if (found.kind === 'not_found') {
          return 'not_found'
        }
        if (found.kind !== 'found') {
          throw new Error('company_read_unavailable')
        }
        const { name, manufacturer, supplier } = found.value
        return {
          model: 'company',
          label: name,
          mapping: { kind: 'company', manufacturer, supplier },
        }
      },
    },
  }

  return {
    search: (kind: CatalogueLookupKindDto, query: string) => kinds[kind].search(query),
    read: (kind: CatalogueLookupKindDto, pk: string) => kinds[kind].read(pk),
  }
}
