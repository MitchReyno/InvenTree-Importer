import type { PoolClient } from 'pg'
import { isDraftReference, type ManualIssueDto } from '@invimport/contracts'
import {
  catalogueCreateKey,
  catalogueRecordKey,
  catalogueSpecDigest,
  companyRecordKey,
  orderedCatalogue,
  partDraftIds,
  partSupplierDraftId,
  referencePk,
  referencesOf,
  type CatalogueBinding,
} from '#/execution/effects/catalogue-plan.ts'
import {
  logicalEffectKey,
  namedSuppliers,
  type CompanyBinding,
  type PartBinding,
} from '#/execution/effects/effects-plan.ts'
import {
  changeDraftIds,
  type ExistingPartChange,
} from '#/execution/effects/existing-part-changes.ts'
import { fail } from '#/capture/model.ts'
import { draftIssue, draftName, insteadOf, shortened } from './catalogue-material.ts'
import { issue } from './issue.ts'
import { claimsReader, type ClaimsReader } from '#/execution/claims.service.ts'
import { findPriorRecord, type KnownCompanies, type PriorRefusal } from './effects-plan.service.ts'
import type { ManualMaterial } from './model.ts'

interface KnownCatalogue {
  catalogue: CatalogueBinding[]
  /** The drafts an earlier run used that can't be used now; `catalogue` counts each as new. */
  refused: { binding: CatalogueBinding; code: PriorRefusal }[]
}

/** The manufacturers drafted for parts to add to existing Parts, in lot order. A supplier is not one. */
function changeDrafts({ partChanges }: Pick<ManualMaterial, 'partChanges'>) {
  return [...partChanges.values()].flatMap(({ companies }) =>
    companies.flatMap(({ role, company }) =>
      role === 'manufacturer' && 'draft_id' in company ? [company.draft_id] : [],
    ),
  )
}

/**
 * The catalogue drafts these Parts, and the existing Parts' changes, need, in creation order. One
 * an earlier run of this source created is used by its PK, and the drafts only it named aren't
 * looked up.
 */
export async function knownCatalogueBindings(
  client: PoolClient,
  source: { targetId: string; originalSourceKey: string },
  material: Pick<ManualMaterial, 'catalogue' | 'partChanges'>,
  parts: readonly PartBinding[],
  claims: ClaimsReader = claimsReader(client),
): Promise<KnownCatalogue> {
  const records = new Map(material.catalogue.map(({ record }) => [record.draftId, record]))
  const known = new Map<string, CatalogueBinding>()
  const refused: KnownCatalogue['refused'] = []
  const forChanges = changeDrafts(material)
  const waiting = [...parts.flatMap(partDraftIds), ...forChanges]
  while (waiting.length) {
    const draftId = waiting.pop()!
    if (known.has(draftId)) {
      continue
    }
    const record = records.get(draftId) ?? fail('catalogue_draft_missing', 409)
    const specDigest = catalogueSpecDigest(record.spec)
    const found = await findPriorRecord(claims, source, {
      draftId,
      operationKey: catalogueCreateKey(record),
      specDigest,
      record,
    })
    const prior = typeof found === 'string' ? null : found
    const binding: CatalogueBinding = { ...record, specDigest, prior }
    if (typeof found === 'string') {
      refused.push({ binding, code: found })
    }
    known.set(draftId, binding)
    if (!prior) {
      waiting.push(
        ...referencesOf(record).flatMap((item) => ('draftId' in item ? [item.draftId] : [])),
      )
    }
  }
  return { catalogue: orderedCatalogue(parts, known, forChanges), refused }
}

/** Of a plan's drafts, in creation order, those its new Parts and `changes` need. */
export function catalogueFor(
  catalogue: readonly CatalogueBinding[],
  parts: readonly PartBinding[],
  changes: readonly ExistingPartChange[] = [],
) {
  const drafts = new Map(catalogue.map((binding) => [binding.draftId, binding]))
  return orderedCatalogue(parts, drafts, changeDraftIds(changes))
}

/** The drafts a plan's new Parts use: the catalogue's, then the suppliers. */
export function draftsOfParts(
  catalogue: readonly CatalogueBinding[],
  companies: readonly CompanyBinding[],
  parts: readonly PartBinding[],
): (CatalogueBinding | CompanyBinding)[] {
  const suppliers = namedSuppliers(parts, [])
  return [
    ...catalogueFor(catalogue, parts),
    ...companies.filter(({ draftId }) => suppliers.has(draftId)),
  ]
}

/** The drafts as approval binds them: preparation has already named any it couldn't use. */
export async function approvedCatalogueBindings(
  ...args: Parameters<typeof knownCatalogueBindings>
) {
  const { catalogue, refused } = await knownCatalogueBindings(...args)
  return refused.length ? fail(refused[0]!.code, 409) : catalogue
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

type LotMaterial = Pick<ManualMaterial, 'effects' | 'partChanges'>

/** The first selected lot of one of these Parts, or whose existing Part's changes name the draft. */
function firstLot(
  { effects, partChanges }: LotMaterial,
  users: readonly PartBinding[],
  draftId: string,
) {
  const creates = new Set(users.map(({ subjectId }) => logicalEffectKey(subjectId, 'create_part')))
  return effects.find(
    (effect) =>
      ('part_operation_key' in effect && creates.has(effect.part_operation_key)) ||
      partChanges
        .get(effect.lot_id)
        ?.companies.some(({ company }) => 'draft_id' in company && company.draft_id === draftId),
  )?.lot_id
}

/**
 * The lot an issue about a catalogue draft names: the first whose new Part is still to be made from
 * it, or whose changes name it. A Part an earlier run made needs only its category, so its lot is
 * named only when no other uses the draft.
 */
export function lotOfDraft(
  material: LotMaterial,
  parts: readonly PartBinding[],
  catalogue: readonly CatalogueBinding[],
  draftId: string,
) {
  const users = parts.filter((part) =>
    catalogueFor(catalogue, [part]).some((binding) => binding.draftId === draftId),
  )
  const unmade = users.filter((part) => !part.prior)
  return (firstLot(material, unmade, draftId) ?? firstLot(material, users, draftId))!
}

/**
 * The same for a new supplier only Parts name. A Part an earlier run made has its supplier part
 * already.
 */
export function lotOfSupplier(
  material: LotMaterial,
  parts: readonly PartBinding[],
  draftId: string,
) {
  const users = parts.filter((part) => partSupplierDraftId(part) === draftId)
  return firstLot(material, users, draftId)
}

const PRIOR_REFUSALS: Record<PriorRefusal, string> = {
  prior_record_spec_changed: 'was changed after an earlier round used it. Change it back',
  prior_record_unconfirmed:
    'was used by an earlier round that hasn’t confirmed its record. Check it in Changes › Added',
  claim_name_changed:
    'was renamed or moved since you said a round made nothing for it. If that was wrong, InvenTree would have both. Change it back',
}

function priorRefusal(record: CatalogueBinding | CompanyBinding, code: PriorRefusal) {
  const name = draftName(record)
  const subject = `${name[0]!.toUpperCase()}${name.slice(1)}`
  return `${subject} ${PRIOR_REFUSALS[code]}, or ${insteadOf(record)}.`
}

export function priorDraftIssues(
  material: LotMaterial,
  parts: readonly PartBinding[],
  { catalogue, refused }: KnownCatalogue,
) {
  return refused.map(({ binding, code }) =>
    draftIssue(
      code,
      priorRefusal(binding, code),
      binding,
      lotOfDraft(material, parts, catalogue, binding.draftId),
    ),
  )
}

/**
 * The same for new suppliers only Parts name, each on the first selected lot that needs it. The
 * batch's own supplier goes with every lot, so its refusal is left to the whole request.
 */
export function priorSupplierIssues(
  material: LotMaterial,
  parts: readonly PartBinding[],
  refused: KnownCompanies['refused'],
) {
  return refused
    .filter(({ binding }) => binding.onlyForParts)
    .map(({ binding, code }) =>
      issue(code, priorRefusal(binding, code), lotOfSupplier(material, parts, binding.draftId)),
    )
}

/**
 * The new templates a designated server's writer can't create. A draft `found` already has an issue
 * for, such as one InvenTree has since been given, needs no second one.
 */
export function staffTemplateIssues(
  material: LotMaterial,
  parts: readonly PartBinding[],
  catalogue: readonly CatalogueBinding[],
  found: readonly ManualIssueDto[],
) {
  const named = new Set(found.map((issue) => issue.catalogue?.draft_id))
  return catalogue
    .filter(
      ({ kind, prior, draftId }) => kind === 'parameter_template' && !prior && !named.has(draftId),
    )
    .map((binding) =>
      draftIssue(
        'template_needs_staff',
        `InvenTree only lets staff create a parameter, so Bench Intake can’t create ${draftName(binding)}. Create it in InvenTree, then use that one instead of the draft.`,
        binding,
        lotOfDraft(material, parts, catalogue, binding.draftId),
      ),
    )
}

/**
 * New drafts that would be one record in InvenTree: Capture compares them as typed, and two can
 * become one when their text is cleaned or when a draft one of them names has been created.
 */
export function repeatedDraftIssues(
  material: LotMaterial,
  parts: readonly PartBinding[],
  { catalogue, refused }: KnownCatalogue,
  suppliers: KnownCompanies,
) {
  // InvenTree may have what an earlier round made, so the check of its records finds that one. A
  // refused draft has its own issue.
  const held = new Set([...refused, ...suppliers.refused].map(({ binding }) => binding.draftId))

  const isNew = ({ draftId, prior }: CatalogueBinding | CompanyBinding) =>
    !prior && !held.has(draftId)

  const seen = new Set<string>()
  const repeatedSuppliers = suppliers.companies.filter(isNew).flatMap(({ spec: { name } }) => {
    const key = companyRecordKey(name)
    if (!seen.has(key)) {
      seen.add(key)
      return []
    }
    return [
      issue(
        'supplier_draft_repeated',
        `This batch adds the supplier “${shortened(name)}” twice, and InvenTree would refuse the second. Choose one of them for both in Records.`,
      ),
    ]
  })
  const supplierKeys = new Set(seen)
  const drafts = catalogue.filter(isNew).flatMap((binding) => {
    const key = catalogueRecordKey(catalogue, binding)
    if (!seen.has(key)) {
      seen.add(key)
      return []
    }
    return [
      draftIssue(
        'catalogue_draft_repeated',
        // A Part can't take a new supplier as its manufacturer, so one draft can't serve both.
        supplierKeys.has(key)
          ? `This batch adds ${draftName(binding)} as a new supplier too, and InvenTree would refuse the second. Create it there as both, then use that one in place of each.`
          : `This batch drafts ${draftName(binding)} twice, and InvenTree would refuse the second. Use one draft for both.`,
        binding,
        lotOfDraft(material, parts, catalogue, binding.draftId),
      ),
    ]
  })
  return [...repeatedSuppliers, ...drafts]
}
