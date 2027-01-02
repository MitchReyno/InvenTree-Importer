import type { CategoryMappingsDto } from '@invimport/contracts'
import { log } from '#/events/log.ts'
import type { PartReader } from '#/inventory/match-reads.ts'
import { fail } from './model.ts'

export type CategoryMappingsRead = (category: string) => Promise<CategoryMappingsDto>

const MAX_CONCURRENT_READS = 2

/**
 * Reads the parameter templates InvenTree maps to a category. InvenTree also lists the mappings of
 * its parents, and every mapping there is for a category it doesn't have, so only the category's
 * own are kept. A form can ask for many categories at once, so a few are read at a time, and those
 * who ask for one still waiting share its read.
 */
export function categoryMappings(
  match: Pick<PartReader, 'list' | 'targetContextId'>,
): CategoryMappingsRead {
  const waiting = new Map<string, { reading: Promise<CategoryMappingsDto>; start: () => void }>()
  let running = 0

  async function read(category: string): Promise<CategoryMappingsDto> {
    const listed = await match.list({ kind: 'list_category_parameters', category })
    if (listed.kind !== 'found') {
      // The refusal doesn't say why, so the reason is logged.
      // TODO(#1967): a page left open tries again, and logs it every time.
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

  function startNext() {
    const [next] = waiting
    if (next && running < MAX_CONCURRENT_READS) {
      waiting.delete(next[0])
      running += 1
      next[1].start()
    }
  }

  return (category) => {
    const asked = waiting.get(category)
    if (asked) {
      return asked.reading
    }

    let start = () => {}

    const turn = new Promise<void>((resolve) => {
      start = resolve
    })
    const reading = turn
      .then(() => read(category))
      .finally(() => {
        running -= 1
        startNext()
      })
    waiting.set(category, { reading, start })
    startNext()
    return reading
  }
}
