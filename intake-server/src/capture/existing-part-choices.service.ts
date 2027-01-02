import type { PoolClient } from 'pg'
import {
  isDraftReference,
  referenceKey,
  type CaptureSnapshotDto,
  type CompanyPartChoiceDto,
  type ConfirmCompanyPartChangeDto,
} from '@invimport/contracts'
import { validCompanyPartNumber } from '#/inventory/company-part-number.ts'
import { readCatalogueDrafts } from './catalogue-drafts.service.ts'
import { fail } from './model.ts'
import { readReferenceDrafts } from './settings-intent.service.ts'
import {
  insertCompanyPartConfirmation,
  selectLatestCompanyPartConfirmations,
  selectLotTargets,
} from './existing-part-choices.repository.ts'
import { selectObservations } from './observations.repository.ts'

type CompanyRole = ConfirmCompanyPartChangeDto['role']

export interface CompanyPartChoiceOf {
  lotId: string
  partPk: string
  role: CompanyRole
  choice: CompanyPartChoiceDto
}

type LastCompanyPartChoice = Omit<CompanyPartChoiceOf, 'choice'> & {
  choice: CompanyPartChoiceDto | null
}

/** The Part each lot uses now, by lot: one InvenTree has, or null for a new one. */
export async function partsInUse(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
): Promise<Map<string, string | null>> {
  const { rows } = await selectLotTargets(client, batchId, lotIds)
  return new Map(rows.map((row) => [row.lot_id, row.part_pk]))
}

/** The existing Part each lot uses now, by lot. */
export async function lotTargets(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
): Promise<Map<string, string>> {
  const parts = await partsInUse(client, batchId, lotIds)
  return new Map([...parts].flatMap(([lot, pk]) => (pk === null ? [] : [[lot, pk] as const])))
}

/** The same from a snapshot already read. */
export function snapshotTargets(
  { lots, parts }: Pick<CaptureSnapshotDto, 'lots' | 'parts'>,
  lotIds: readonly string[],
): Map<string, string> {
  return new Map(
    lots.flatMap((lot) => {
      const choice = parts.find((part) => part.id === lot.part_subject_id)?.choice
      return lotIds.includes(lot.id) && choice?.mode === 'set' ? [[lot.id, choice.value.pk]] : []
    }),
  )
}

/** Refuses a change to a Part the lot doesn't use now, such as one a page still shows. */
export async function requireLotTarget(
  client: PoolClient,
  batchId: string,
  change: { lot_id: string; part_pk: string },
) {
  const targets = await lotTargets(client, batchId, [change.lot_id])
  if (targets.get(change.lot_id) !== change.part_pk) {
    fail('existing_part_not_used', 409)
  }
  return targets
}

/**
 * The last company part each lot chose for each Part and role, whatever Part it uses now, in lot and
 * role order. Null once cleared, or once the drafted company it named is retired.
 */
export async function lastCompanyPartChoices(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
): Promise<LastCompanyPartChoice[]> {
  const { rows } = await selectLatestCompanyPartConfirmations(client, batchId, lotIds)
  const drafts = new Set(
    [
      ...(rows.some((row) => row.draft_id !== null)
        ? await readCatalogueDrafts(client, batchId)
        : []),
      ...(rows.some((row) => row.supplier_draft_id !== null)
        ? await readReferenceDrafts(client, batchId)
        : []),
    ].map((draft) => draft.draft_id),
  )
  return rows.map((row) => {
    const of = { lotId: row.lot_id, partPk: row.part_pk, role: row.role }
    const draftId = row.draft_id ?? row.supplier_draft_id
    const retired = draftId !== null && !drafts.has(draftId)
    if (row.number === null || retired) {
      return { ...of, choice: null }
    }
    const company: CompanyPartChoiceDto['company'] =
      draftId === null
        ? {
            observation_id: row.observation_id!,
            target_context_id: row.target_context_id!,
            model: 'company',
            pk: row.company_pk!,
          }
        : { draft_id: draftId, kind: row.draft_id === null ? 'company' : 'manufacturer' }
    return { ...of, choice: { company, number: row.number } }
  })
}

/**
 * The company parts the operator chose to add to the existing Part each lot uses now (`targets`),
 * in lot and role order. A choice for a Part the lot no longer uses is kept but doesn't count.
 */
export async function companyPartChoices(
  client: PoolClient,
  batchId: string,
  targets: ReadonlyMap<string, string>,
): Promise<CompanyPartChoiceOf[]> {
  if (!targets.size) {
    return []
  }
  const last = await lastCompanyPartChoices(client, batchId, [...targets.keys()])
  return last.flatMap(({ choice, ...of }) =>
    choice && targets.get(of.lotId) === of.partPk ? [{ ...of, choice }] : [],
  )
}

/** Whether two choices name one company and number, whichever observation each read it from. */
function sameChoice(left: CompanyPartChoiceDto | null, right: CompanyPartChoiceDto | null) {
  if (left === null || right === null) {
    return left === right
  }
  return left.number === right.number && referenceKey(left.company) === referenceKey(right.company)
}

interface ChoiceOwner {
  batchId: string
  actorId: string
  targetContextId: string
}

/** Refuses a company the batch hasn't observed in that role, and a draft it doesn't have. */
async function requireCompany(
  client: PoolClient,
  owner: ChoiceOwner,
  role: CompanyRole,
  company: CompanyPartChoiceDto['company'],
) {
  if (isDraftReference(company)) {
    const kind = role === 'manufacturer' ? 'manufacturer' : 'company'
    const drafts = await (role === 'manufacturer' ? readCatalogueDrafts : readReferenceDrafts)(
      client,
      owner.batchId,
    )
    const known = drafts.some((item) => item.draft_id === company.draft_id && item.kind === kind)
    if (company.kind !== kind || !known) {
      fail('company_draft_unavailable', 409)
    }
    return
  }
  const observed = (await selectObservations(client, owner.batchId)).find(
    (item) => item.id === company.observation_id,
  )
  const mapping = observed?.mapping as { kind?: string; [role: string]: unknown } | null | undefined
  if (
    observed?.model !== 'company' ||
    observed.pk !== company.pk ||
    observed.target_context_id !== owner.targetContextId ||
    company.target_context_id !== owner.targetContextId ||
    mapping?.kind !== 'company'
  ) {
    fail('mapping_observation_invalid')
  }
  if (mapping[role] !== true) {
    fail('company_role_incompatible')
  }
}

/** Confirms or clears the manufacturer or supplier part to add to the existing Part a lot uses. */
export async function confirmCompanyPart(
  client: PoolClient,
  owner: ChoiceOwner,
  change: ConfirmCompanyPartChangeDto,
  revision: string,
) {
  const { choice, role } = change
  const targets = await requireLotTarget(client, owner.batchId, change)
  if (choice) {
    if (!validCompanyPartNumber(choice.number)) {
      fail('invalid_company_part_number', 422)
    }
    await requireCompany(client, owner, role, choice.company)
  }
  if (change.base === undefined) {
    fail('record_base_missing', 422)
  }
  const saved =
    (await companyPartChoices(client, owner.batchId, targets)).find((item) => item.role === role)
      ?.choice ?? null
  if (!sameChoice(change.base, saved) && !sameChoice(choice, saved)) {
    fail('record_field_changed', 409)
  }
  const company = choice?.company
  await insertCompanyPartConfirmation(client, {
    batchId: owner.batchId,
    lotId: change.lot_id,
    partPk: change.part_pk,
    role,
    observationId: company && !isDraftReference(company) ? company.observation_id : null,
    draftId:
      company && isDraftReference(company) && role === 'manufacturer' ? company.draft_id : null,
    supplierDraftId:
      company && isDraftReference(company) && role === 'supplier' ? company.draft_id : null,
    number: choice?.number ?? null,
    revision,
    actorId: owner.actorId,
  })
}
