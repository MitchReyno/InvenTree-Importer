import type { CatalogueRecordDto } from '@invimport/contracts'
import type { CatalogueClient } from '#/catalogue/types'

type Category = Extract<CatalogueRecordDto, { kind: 'category' }>

export function category(pk: string, path: string, structural = false): Category {
  const name = path.split('/').at(-1)!
  return { kind: 'category', pk, name, description: '', path, parent_pk: null, structural }
}

/** InvenTree's categories as the server's catalogue routes answer them. */
export function categoryCatalogue(categories: readonly Category[], targetContextId: string) {
  const answer = { model: 'category' as const, target_context_id: targetContextId }
  const coverage = { loaded: categories.length, total: categories.length, truncated: false }
  return {
    candidates: async () => ({
      ...answer,
      candidates: [...categories],
      coverage,
    }),
    search: async (_batch: string, _model: string, query: string) => {
      const words = query.toLowerCase().split(/\s+/)
      const results = categories.filter(({ path, description }) =>
        words.every((word) => `${path} ${description}`.toLowerCase().includes(word)),
      )
      const record = categories.find(({ pk }) => pk === query)
      return {
        ...answer,
        query,
        results,
        coverage: { loaded: results.length, total: results.length, truncated: false },
        exact_id: record
          ? { status: 'found' as const, record }
          : { status: 'not_requested' as const },
      }
    },
  } as unknown as CatalogueClient
}
