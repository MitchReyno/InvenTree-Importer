import type { CatalogueModelDto, CatalogueRecordDto } from '@invimport/contracts'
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

  const coverage = (records: readonly CatalogueRecordDto[]) => ({
    loaded: records.length,
    total: records.length,
    truncated: false,
  })

  const text = (record: CatalogueRecordDto) =>
    `${'path' in record ? record.path : record.name} ${record.description}`.toLowerCase()

  return {
    candidates: async (_batch: string, model: CatalogueModelDto) => {
      const candidates = held.flatMap((record) => as(model, record))
      return {
        model,
        target_context_id: targetContextId,
        candidates,
        coverage: coverage(candidates),
      }
    },
    search: async (_batch: string, model: CatalogueModelDto, query: string) => {
      const words = query.toLowerCase().split(/\s+/)
      const ofModel = held.flatMap((record) => as(model, record))
      const results = ofModel.filter((record) => words.every((word) => text(record).includes(word)))
      const record = ofModel.find(({ pk }) => pk === query)
      return {
        model,
        target_context_id: targetContextId,
        query,
        results,
        coverage: coverage(results),
        exact_id: exactId(query, record),
      }
    },
  } as unknown as CatalogueClient
}
