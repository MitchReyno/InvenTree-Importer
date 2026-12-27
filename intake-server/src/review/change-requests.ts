import type { CatalogueBinding } from '#/execution/effects/catalogue-plan.ts'
import type { ChangeReads } from './match/change-reads.service.ts'
import { NOTHING_MADE, type MadeByLot } from './earlier-rounds.service.ts'
import type { ManualMaterial } from './model.ts'

interface Standing {
  lotId: string
  targetPartPk: string | null
}

/**
 * What to read for each lot's confirmed changes and gaps fills. A fill's own emptiness is already
 * read with the lot's facts, so it needs only the Part's lock and its template.
 */
export function changeReads(
  { partChanges, partFills }: Pick<ManualMaterial, 'partChanges' | 'partFills'>,
  standings: readonly Standing[],
  catalogue: readonly CatalogueBinding[],
  madeBefore: (lotId: string) => Pick<MadeByLot, 'parameter'> = () => NOTHING_MADE,
): Map<string, ChangeReads> {
  const reads = new Map<string, ChangeReads>()
  for (const { lotId, targetPartPk } of standings) {
    const changes = partChanges.get(lotId)
    const part = changes?.part_pk ?? targetPartPk
    const fills = (partFills.get(lotId) ?? []).filter((fill) => fill.part_pk === part)
    if (part === null || (!changes && !fills.length)) {
      continue
    }
    const parameters = [
      ...(changes?.parameters ?? []).map(({ template_pk: template, value, expected }) => ({
        template,
        value,
        expected: { row: expected.row_pk, data: expected.data },
      })),
      ...fills.map(({ template_pk: template, value }) => ({
        template,
        value,
        expected: null,
        ...(madeBefore(lotId).parameter(part, template, value) ? { made: true } : {}),
      })),
    ]
    const companies = (changes?.companies ?? []).map(({ role, company, name, number }) => {
      if ('pk' in company) {
        return { role, pk: company.pk, name, number }
      }
      const made = catalogue.find((item) => item.draftId === company.draft_id)?.prior
      return { role, pk: made?.pk ?? null, name: null, number }
    })
    reads.set(lotId, { part, parameters, companies })
  }
  return reads
}
