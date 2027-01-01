import {
  CATALOGUE_CANDIDATE_LIMIT,
  CATALOGUE_SEARCH_PAGE_SIZE,
  validate,
  type CatalogueModelDto,
  type CatalogueRecordDto,
} from '@invimport/contracts'
import type { CatalogueClient } from '#/catalogue/types'

/** What the server says of a typed ID (`search`, intake-server/src/capture/catalogue.ts). */
function exactId(query: string, record: CatalogueRecordDto | undefined) {
  if (!/^[1-9]\d{0,18}$/.test(query) || BigInt(query) > 9223372036854775807n) {
    return { status: 'not_requested' as const }
  }
  return record ? { status: 'found' as const, record } : { status: 'not_found' as const }
}

/** InvenTree's records as the server's catalogue routes answer them, a model at a time. */
export function recordCatalogue(records: readonly CatalogueRecordDto[], targetContextId: string) {
  // Every catalogue list asks for `ordering=name` (intake-server/src/inventory/transport.ts).
  const held = [...records].sort((a, b) => a.name.localeCompare(b.name))

  /** A company is listed in each role it has, as the kind asked for. */
  function as(model: CatalogueModelDto, record: CatalogueRecordDto): CatalogueRecordDto[] {
    if (record.kind === 'manufacturer' && model === 'supplier') {
      const { supplier, ...rest } = record
      return supplier ? [{ ...rest, kind: model, manufacturer: true }] : []
    }
    if (record.kind === 'supplier' && model === 'manufacturer') {
      const { manufacturer, ...rest } = record
      return manufacturer ? [{ ...rest, kind: model, supplier: true }] : []
    }
    return record.kind === model ? [record] : []
  }

  /** The first `limit` records, and how many of them all that is. */
  const bounded = (records: readonly CatalogueRecordDto[], limit: number) => ({
    page: records.slice(0, limit),
    coverage: {
      loaded: Math.min(records.length, limit),
      total: records.length,
      truncated: records.length > limit,
    },
  })

  const text = (record: CatalogueRecordDto) =>
    `${'path' in record ? record.path : record.name} ${record.description}`.toLowerCase()

  return {
    candidates: async (_batch: string, model: CatalogueModelDto) => {
      const { page: candidates, coverage } = bounded(
        held.flatMap((record) => as(model, record)),
        CATALOGUE_CANDIDATE_LIMIT,
      )
      const answer = {
        model,
        target_context_id: targetContextId,
        candidates,
        coverage,
      }
      validate('CatalogueCandidates', answer)
      return answer
    },
    search: async (_batch: string, model: CatalogueModelDto, query: string) => {
      const words = query.toLowerCase().split(/\s+/)
      const ofModel = held.flatMap((record) => as(model, record))
      const { page: results, coverage } = bounded(
        ofModel.filter((record) => words.every((word) => text(record).includes(word))),
        CATALOGUE_SEARCH_PAGE_SIZE,
      )
      const record = ofModel.find(({ pk }) => pk === query)
      const answer = {
        model,
        target_context_id: targetContextId,
        query,
        results,
        coverage,
        exact_id: exactId(query, record),
      }
      // Refuses a query the server would too (`requireQuery`, intake-server/src/capture/catalogue.ts).
      validate('CatalogueSearch', answer)
      return answer
    },
  } as unknown as CatalogueClient
}
