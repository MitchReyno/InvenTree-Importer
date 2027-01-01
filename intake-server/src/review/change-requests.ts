import type { DraftBinding } from '#/execution/effects/catalogue-plan.ts'
import type { ChangeReads } from './match/change-reads.service.ts'
import type { MadeByLot } from './earlier-rounds.service.ts'
import type { ManualMaterial } from './model.ts'

interface Standing {
  lotId: string
  targetPartPk: string | null
}

interface Scope {
  /** The drafts the changes name, with any an earlier run made. */
  drafts: readonly DraftBinding[]
  madeBefore: (lotId: string) => Pick<MadeByLot, 'parameter'>
  /** Whether the deployment changes existing Parts. */
  changesExistingParts: boolean
  /** The lots with a datasheet to put on their manufacturer part. */
  datasheetLots?: ReadonlySet<string>
}

/**
 * What to read for each lot's confirmed changes and gaps fills. A fill's own emptiness is already
 * read with the lot's facts, so it needs only the Part's lock and its template. A deployment that
 * can't change existing Parts reads only the fills an earlier round made, to know they are done.
 */
export function changeReads(
  { partChanges, partFills }: Pick<ManualMaterial, 'partChanges' | 'partFills'>,
  standings: readonly Standing[],
  { drafts, madeBefore, changesExistingParts, datasheetLots = new Set() }: Scope,
): Map<string, ChangeReads> {
  const reads = new Map<string, ChangeReads>()
  for (const { lotId, targetPartPk } of standings) {
    const changes = changesExistingParts ? partChanges.get(lotId) : undefined
    const part = changes?.part_pk ?? targetPartPk
    const fills = (partFills.get(lotId) ?? []).flatMap((fill) => {
      const { part_pk, template_pk: template, value } = fill
      const made = Boolean(madeBefore(lotId).parameter(part_pk, template, value))
      return part_pk === part && (changesExistingParts || made) ? [{ template, value, made }] : []
    })
    if (part === null || (!changes && !fills.length)) {
      continue
    }
    const parameters = [
      ...(changes?.parameters ?? []).map(({ template_pk: template, value, expected }) => ({
        template,
        value,
        expected: { row: expected.row_pk, data: expected.data },
      })),
      ...fills.map(({ template, value, made }) => ({
        template,
        value,
        expected: null,
        ...(made ? { made } : {}),
      })),
    ]
    const companies = (changes?.companies ?? []).map(({ role, company, name, number }) => {
      const datasheet =
        role === 'manufacturer' && datasheetLots.has(lotId) ? { datasheet: true as const } : {}
      if ('pk' in company) {
        return { role, pk: company.pk, name, number, ...datasheet }
      }
      const made = drafts.find((item) => item.draftId === company.draft_id)?.prior
      return { role, pk: made?.pk ?? null, name: null, number, ...datasheet }
    })
    reads.set(lotId, { part, parameters, companies })
  }
  return reads
}
