import {
  isDraftReference,
  referenceKey,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { companiesFor, referenceTo } from './model'

export type CompanyReference = NonNullable<CapturePartSpecDto['manufacturer']>['company']
export type CompanyChoice = { value: string; label: string; company: CompanyReference }

/** A picker value: an observation ID, or `draft:<id>` for a manufacturer this batch drafted. */
export function companyChoiceValue(company: CompanyReference | null) {
  if (company === null) {
    return ''
  }
  return isDraftReference(company) ? `draft:${company.draft_id}` : company.observation_id
}

/** The companies a Part can name in a role: those the batch has read, then drafted manufacturers. */
export function companyChoices(
  batch: CaptureSnapshotDto,
  role: 'manufacturer' | 'supplier',
): CompanyChoice[] {
  const drafts =
    role === 'manufacturer'
      ? (batch.catalogue_drafts ?? []).filter((item) => item.kind === 'manufacturer')
      : []
  return [
    ...companiesFor(batch, role).map((item) => ({
      value: item.id,
      label: item.label,
      company: referenceTo(item),
    })),
    ...drafts.map((item) => ({
      value: `draft:${item.draft_id}`,
      label: `${(item.value as { name: string }).name} (new)`,
      company: { draft_id: item.draft_id, kind: 'manufacturer' as const },
    })),
  ]
}

/** How the companies of a Part's own parts name it: a drafted one has only its name to go by. */
export function companyIdentity(
  batch: Pick<CaptureSnapshotDto, 'catalogue_drafts'>,
  company: CompanyReference,
): { pk: string } | { name: string | null } {
  if (!isDraftReference(company)) {
    return { pk: company.pk }
  }
  const draft = batch.catalogue_drafts?.find((item) => item.draft_id === company.draft_id)
  return { name: draft?.kind === 'manufacturer' ? draft.value.name : null }
}

/** The one company of that name, or undefined when none or several have it. */
export function companyNamed(choices: readonly CompanyChoice[], name: string | undefined) {
  const named = choices.filter(({ label }) => label === name || label === `${name} (new)`)
  const companies = new Set(named.map(({ company }) => referenceKey(company)))
  return name !== undefined && companies.size === 1 ? named.at(-1)?.company : undefined
}
