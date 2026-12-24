import type { PoolClient } from 'pg'
import { isDraftReference } from '@invimport/contracts'
import {
  catalogueCreateKey,
  catalogueRecordKey,
  catalogueSpecDigest,
  companyRecordKey,
  orderedCatalogue,
  partDraftIds,
  referencePk,
  referencesOf,
  type CatalogueBinding,
} from '#/execution/effects/catalogue-plan.ts'
import type { PartBinding } from '#/execution/effects/effects-plan.ts'
import { storedText } from '#/inventory/stored-text.ts'
import { fail } from '#/capture/model.ts'
import { draftIssue, draftName } from './catalogue-material.ts'
import { priorRecord } from './effects-plan.service.ts'
import type { ManualMaterial } from './model.ts'

/**
 * The catalogue drafts these Parts need, in creation order. One an earlier run of this source
 * created is used by its PK, and the drafts only it named aren't looked up.
 */
export async function knownCatalogueBindings(
  client: PoolClient,
  source: { targetId: string; originalSourceKey: string },
  material: Pick<ManualMaterial, 'catalogue'>,
  parts: readonly PartBinding[],
): Promise<CatalogueBinding[]> {
  const records = new Map(material.catalogue.map(({ record }) => [record.draftId, record]))
  const known = new Map<string, CatalogueBinding>()
  const waiting = parts.flatMap(partDraftIds)
  while (waiting.length) {
    const draftId = waiting.pop()!
    if (known.has(draftId)) {
      continue
    }
    const record = records.get(draftId) ?? fail('catalogue_draft_missing', 409)
    const specDigest = catalogueSpecDigest(record.spec)
    const prior = await priorRecord(client, source, {
      draftId,
      operationKey: catalogueCreateKey(record),
      specDigest,
    })
    known.set(draftId, { ...record, specDigest, prior })
    if (!prior) {
      waiting.push(
        ...referencesOf(record).flatMap((item) => ('draftId' in item ? [item.draftId] : [])),
      )
    }
  }
  return orderedCatalogue(parts, known)
}

/** The PK of the category an earlier run put this Part in. */
export function partCategoryPk(
  { spec }: Pick<PartBinding, 'spec'>,
  catalogue: readonly CatalogueBinding[],
) {
  const pk = isDraftReference(spec.category)
    ? referencePk(catalogue, { draftId: spec.category.draft_id }, () => null)
    : spec.category.pk
  return pk ?? fail('prior_record_unconfirmed', 409)
}

/** The first selected lot that uses each draft, which its preparation issues name. */
export function lotOfDraft(material: Pick<ManualMaterial, 'catalogue'>, draftId: string) {
  return material.catalogue.find(({ record }) => record.draftId === draftId)!.lotIds[0]!
}

/**
 * New drafts that would be one record in InvenTree: Capture compares them as typed, and two can
 * become one when their text is cleaned or when a draft one of them names has been created.
 */
export function repeatedDraftIssues(
  material: Pick<ManualMaterial, 'catalogue' | 'companies'>,
  catalogue: readonly CatalogueBinding[],
) {
  const seen = new Set(
    material.companies.map((company) => companyRecordKey(storedText(company.spec.name))),
  )
  return catalogue
    .filter((binding) => !binding.prior)
    .flatMap((binding) => {
      const key = catalogueRecordKey(catalogue, binding)
      if (!seen.has(key)) {
        seen.add(key)
        return []
      }
      return [
        draftIssue(
          'catalogue_draft_repeated',
          `This batch drafts ${draftName(binding)} twice, and InvenTree would refuse the second. Use one draft for both.`,
          binding,
          lotOfDraft(material, binding.draftId),
        ),
      ]
    })
}
