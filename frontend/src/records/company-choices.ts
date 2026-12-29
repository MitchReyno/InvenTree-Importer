import {
  isDraftReference,
  referenceKey,
  supplierDraft,
  supplierDraftsInUse,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { companiesFor, referenceTo } from './model'

export type CompanyReference = NonNullable<
  CapturePartSpecDto['manufacturer'] | CapturePartSpecDto['supplier']
>['company']
export type CompanyChoice = { value: string; label: string; company: CompanyReference }

/** A picker value: an observation ID, or `draft:<id>` for a company this batch drafted. */
export function companyChoiceValue(company: CompanyReference | null) {
  if (company === null) {
    return ''
  }
  return isDraftReference(company) ? `draft:${company.draft_id}` : company.observation_id
}

/** The batch's new companies for a role, with the one already `chosen` whether or not in use. */
function draftedCompanies(
  batch: CaptureSnapshotDto,
  role: 'manufacturer' | 'supplier',
  chosen: CompanyReference | undefined,
): { name: string; company: CompanyReference }[] {
  if (role === 'manufacturer') {
    return batch.catalogue_drafts.flatMap((item) =>
      item.kind === 'manufacturer'
        ? [{ name: item.value.name, company: { draft_id: item.draft_id, kind: item.kind } }]
        : [],
    )
  }
  const inUse = supplierDraftsInUse(batch)
  const kept = chosen && isDraftReference(chosen) && supplierDraft(batch, chosen.draft_id)
  const drafts = kept && !inUse.includes(kept) ? [...inUse, kept] : inUse
  return drafts.map(({ draft_id, kind, value }) => ({
    name: value.name,
    company: { draft_id, kind },
  }))
}

/**
 * The companies a Part can name in a role: those the batch has read, then its new ones, which are
 * drafted manufacturers, or the new suppliers its settings or Parts use.
 */
export function companyChoices(
  batch: CaptureSnapshotDto,
  role: 'manufacturer' | 'supplier',
  chosen?: CompanyReference,
): CompanyChoice[] {
  return [
    ...companiesFor(batch, role).map((item) => ({
      value: item.id,
      label: item.label,
      company: referenceTo(item),
    })),
    ...draftedCompanies(batch, role, chosen).map(({ name, company }) => ({
      value: companyChoiceValue(company),
      label: `${name} (new)`,
      company,
    })),
  ]
}

/** How the companies of a Part's own parts name it: a drafted one has only its name to go by. */
export function companyIdentity(
  batch: Pick<CaptureSnapshotDto, 'catalogue_drafts' | 'reference_drafts'>,
  company: CompanyReference,
): { pk: string } | { name: string | null } {
  if (!isDraftReference(company)) {
    return { pk: company.pk }
  }
  if (company.kind === 'company') {
    return { name: supplierDraft(batch, company.draft_id)?.value.name ?? null }
  }
  const draft = batch.catalogue_drafts.find((item) => item.draft_id === company.draft_id)
  return { name: draft?.kind === 'manufacturer' ? draft.value.name : null }
}

/** The one company of that name, or undefined when none or several have it. */
export function companyNamed(choices: readonly CompanyChoice[], name: string | undefined) {
  const named = choices.filter(({ label }) => label === name || label === `${name} (new)`)
  const companies = new Set(named.map(({ company }) => referenceKey(company)))
  return name !== undefined && companies.size === 1 ? named.at(-1)?.company : undefined
}
