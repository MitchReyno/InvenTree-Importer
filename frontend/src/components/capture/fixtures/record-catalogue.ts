import type { CatalogueModelDto, CatalogueRecordDto } from '@invimport/contracts'
import type { CatalogueClient } from '#/catalogue/types'

/** InvenTree's records as the server's catalogue routes answer them, a model at a time. */
export function recordCatalogue(held: readonly CatalogueRecordDto[], targetContextId: string) {
  const coverage = (records: readonly CatalogueRecordDto[]) => ({
    loaded: records.length,
    total: records.length,
    truncated: false,
  })

  const text = (record: CatalogueRecordDto) =>
    `${'path' in record ? record.path : record.name} ${record.description}`.toLowerCase()

  return {
    candidates: async (_batch: string, model: CatalogueModelDto) => {
      const candidates = held.filter(({ kind }) => kind === model)
      return { model, target_context_id: targetContextId, candidates, coverage: coverage(candidates) }
    },
    search: async (_batch: string, model: CatalogueModelDto, query: string) => {
      const words = query.toLowerCase().split(/\s+/)
      const ofModel = held.filter(({ kind }) => kind === model)
      const results = ofModel.filter((record) => words.every((word) => text(record).includes(word)))
      const record = ofModel.find(({ pk }) => pk === query)
      return {
        model,
        target_context_id: targetContextId,
        query,
        results,
        coverage: coverage(results),
        exact_id: record
          ? { status: 'found' as const, record }
          : { status: 'not_requested' as const },
      }
    },
  } as unknown as CatalogueClient
}
