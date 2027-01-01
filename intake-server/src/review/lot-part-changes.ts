import { isDraftReference, supplierDraft, type CaptureSnapshotDto } from '@invimport/contracts'
import type { CompanyPartChoiceOf } from '#/capture/existing-part-choices.service.ts'
import type { ParameterConfirmation } from '#/records/fills.service.ts'
import type { LotPartChanges } from './existing-part-choices.ts'

/** What the operator confirmed for the existing Part a lot uses now, or undefined for nothing. */
export function lotPartChanges(
  snapshot: Pick<
    CaptureSnapshotDto,
    'lots' | 'parts' | 'observations' | 'catalogue_drafts' | 'reference_drafts'
  >,
  lotId: string,
  confirmed: readonly ParameterConfirmation[],
  chosen: readonly CompanyPartChoiceOf[],
): LotPartChanges | undefined {
  const lot = snapshot.lots.find((item) => item.id === lotId)
  const choice = snapshot.parts.find((item) => item.id === lot?.part_subject_id)?.choice
  if (choice?.mode !== 'set') {
    return undefined
  }
  const part = choice.value.pk
  const parameters = confirmed
    .flatMap(({ lot_id, part_pk, template_pk, value, expected }) =>
      lot_id === lotId && part_pk === part && expected ? [{ template_pk, value, expected }] : [],
    )
    .sort((left, right) => left.template_pk.localeCompare(right.template_pk))
  const companies = chosen
    .filter((item) => item.lotId === lotId && item.partPk === part)
    .map(({ role, choice: { company, number } }): LotPartChanges['companies'][number] => {
      if (isDraftReference(company)) {
        const draft = snapshot.catalogue_drafts.find((item) => item.draft_id === company.draft_id)
        const maker = draft?.kind === 'manufacturer' ? draft : undefined
        const name = (maker ?? supplierDraft(snapshot, company.draft_id))?.value.name ?? ''
        return { role, company: { draft_id: company.draft_id }, name, number }
      }
      const observed = snapshot.observations.find((item) => item.id === company.observation_id)
      return { role, company: { pk: company.pk }, name: observed?.label ?? '', number }
    })
  return parameters.length || companies.length
    ? { part_pk: part, parameters, companies }
    : undefined
}
