import type { CategoryMappingsDto } from '@invimport/contracts'
import { log } from '#/events/log.ts'
import type { PartReader } from '#/inventory/match-reads.ts'
import { fail } from './model.ts'

export type CategoryMappingsRead = (category: string) => Promise<CategoryMappingsDto>

/**
 * Reads the parameter templates InvenTree maps to a category. InvenTree also lists the mappings of
 * its parents, and every mapping there is for a category it doesn't have, so only the category's
 * own are kept.
 */
export function categoryMappings(
  match: Pick<PartReader, 'list' | 'targetContextId'>,
): CategoryMappingsRead {
  return async (category) => {
    const listed = await match.list({ kind: 'list_category_parameters', category })
    if (listed.kind !== 'found') {
      // The refusal doesn't say why, so the reason is logged.
      log.warn({
        event: 'category_mappings_read_failed',
        refusal_code: 'catalogue_unavailable',
        reason: listed.reason,
      })
      fail('catalogue_unavailable', 503)
    }
    return {
      target_context_id: match.targetContextId,
      category_pk: category,
      mappings: listed.rows
        .filter((row) => row.category === category)
        .map((row) => ({ pk: row.pk, template_pk: row.template })),
    }
  }
}
