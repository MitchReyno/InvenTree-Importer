import {
  companiesNamed,
  isDraftReference,
  supplierDraft,
  supplierDrafts,
  type CaptureObservationDto,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { companiesFor, referenceTo, type Observed } from './model'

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

/** The company a picker's value stands for: one just `read`, which `choices` may not hold yet. */
export function companyChosen(
  choices: readonly CompanyChoice[],
  value: string,
  read?: CaptureObservationDto,
): CompanyReference | null {
  return read
    ? referenceTo(read as Observed<'company'>)
    : (choices.find((item) => item.value === value)?.company ?? null)
}

/** A read company as a picker lists it: two can share a name. */
export const observedCompanyLabel = ({ label, pk }: { label: string; pk: string }) =>
  `${label} (#${pk})`

/** The batch's new companies for a role. */
function draftedCompanies(
  batch: CaptureSnapshotDto,
  role: 'manufacturer' | 'supplier',
): { name: string; company: CompanyReference }[] {
  if (role === 'manufacturer') {
    return batch.catalogue_drafts.flatMap((item) =>
      item.kind === 'manufacturer'
        ? [{ name: item.value.name, company: { draft_id: item.draft_id, kind: item.kind } }]
        : [],
    )
  }
  return supplierDrafts(batch).map(({ draft_id, kind, value }) => ({
    name: value.name,
    company: { draft_id, kind },
  }))
}

/**
 * The companies a Part can name in a role: those the batch has read, then its new ones, which are
 * drafted manufacturers or suppliers.
 */
export function companyChoices(
  batch: CaptureSnapshotDto,
  role: 'manufacturer' | 'supplier',
): CompanyChoice[] {
  return [
    ...companiesFor(batch, role).map((item) => ({
      value: item.id,
      label: observedCompanyLabel(item),
      company: referenceTo(item),
    })),
    ...draftedCompanies(batch, role).map(({ name, company }) => ({
      value: companyChoiceValue(company),
      // TODO(#1627): two new companies of one name look the same.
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

/** The companies a Part can name in a role that have a name, in any case, as the server finds them. */
export function companiesOfName(
  batch: CaptureSnapshotDto,
  role: 'manufacturer' | 'supplier',
  name: string,
): CompanyReference[] {
  const read = companiesFor(batch, role)
  const key = name.trim().toLowerCase()
  return [
    ...companiesNamed(batch, role, name).flatMap(({ pk }) => {
      const latest = read.findLast((item) => item.pk === pk)
      return latest ? [referenceTo(latest)] : []
    }),
    ...draftedCompanies(batch, role)
      .filter((item) => item.name.trim().toLowerCase() === key)
      .map(({ company }) => company),
  ]
}
