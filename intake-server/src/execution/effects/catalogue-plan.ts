import {
  partSpecSupplierDraftId,
  type CapturePartSpecDto,
  type CatalogueDraftKind,
  type InventoryPartSpecDto,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import { companyCreateKey, logicalEffectKey, type RecordPrior } from './effects-keys.ts'
import type { CompanyBinding, EffectOperation, EffectsPlan, PartBinding } from './effects-plan.ts'

/** A record a catalogue create names: one already in InvenTree, or another draft of the plan. */
export type CatalogueRef = { pk: string } | { draftId: string }

/** What each kind of draft is created as, its text as InvenTree will store it. */
export interface CatalogueSpecs {
  category: { name: string; parent: CatalogueRef | null }
  parameter_template: {
    name: string
    units: string | null
    choices: string[]
    checkbox: boolean
  }
  category_parameter: { category: CatalogueRef; template: CatalogueRef }
  manufacturer: { name: string }
}

export type CatalogueRecord = {
  [K in CatalogueDraftKind]: { draftId: string; kind: K; spec: CatalogueSpecs[K] }
}[CatalogueDraftKind]

/** A catalogue draft the plan's Parts need: made by this run, or by the earlier run `prior` names. */
export type CatalogueBinding = CatalogueRecord & { specDigest: string; prior: RecordPrior | null }

/** The create each kind of draft becomes. */
export const CATALOGUE_CREATES = {
  category: 'create_category',
  parameter_template: 'create_template',
  category_parameter: 'create_category_link',
  manufacturer: 'create_manufacturer',
} as const satisfies Record<CatalogueDraftKind, string>
export type CatalogueCreateKind = (typeof CATALOGUE_CREATES)[CatalogueDraftKind]

export function isCatalogueCreateKind(kind: string): kind is CatalogueCreateKind {
  return (Object.values(CATALOGUE_CREATES) as string[]).includes(kind)
}

export function catalogueCreateKey(record: Pick<CatalogueRecord, 'draftId' | 'kind'>) {
  return logicalEffectKey(record.draftId, CATALOGUE_CREATES[record.kind])
}

export function catalogueSpecDigest(spec: CatalogueRecord['spec']) {
  return sha256(canonical(spec)).toString('hex')
}

/** A Part spec's or draft's reference as the plan holds it, without the observation it came from. */
export function plannedReference(
  reference: { draft_id: string } | { pk: string } | null,
): CatalogueRef | null {
  if (reference === null) {
    return null
  }
  return 'draft_id' in reference ? { draftId: reference.draft_id } : { pk: reference.pk }
}

type Catalogue = readonly CatalogueBinding[]

/** What a draft needs made before it, in the order its create names them. */
export function referencesOf(record: CatalogueRecord): CatalogueRef[] {
  if (record.kind === 'category') {
    return record.spec.parent ? [record.spec.parent] : []
  }
  return record.kind === 'category_parameter' ? [record.spec.category, record.spec.template] : []
}

/**
 * The drafts a Part is created from: its category, then each parameter's template and link, then
 * its manufacturer. A Part an earlier run made needs only its category, which its stock checks.
 */
export function partDraftIds({ spec, prior }: Pick<PartBinding, 'spec' | 'prior'>) {
  const references: ({ pk: string } | { draft_id: string })[] = prior
    ? [spec.category]
    : [
        spec.category,
        ...spec.parameters.flatMap((item) => [item.template, item.category_mapping]),
        ...(spec.manufacturer ? [spec.manufacturer.company] : []),
      ]
  return references.flatMap((reference) => ('draft_id' in reference ? [reference.draft_id] : []))
}

/** The new supplier a Part is created with. One an earlier run made has its supplier part already. */
export function partSupplierDraftId({ spec, prior }: Pick<PartBinding, 'spec' | 'prior'>) {
  return prior ? null : partSpecSupplierDraftId(spec)
}

/**
 * The drafts the Parts use, then the ones the existing Parts' changes name (`more`), each after the
 * ones it names itself: parents before children, and a template before its link. One an earlier run
 * made brings nothing with it. The plan's encoder and decoder both take this order, so a missing,
 * extra or misplaced draft is refused.
 */
export function orderedCatalogue<R extends CatalogueRecord & { prior: RecordPrior | null }>(
  parts: readonly Pick<PartBinding, 'spec' | 'prior'>[],
  drafts: ReadonlyMap<string, R>,
  more: readonly string[] = [],
): R[] {
  const ordered = new Map<string, R>()

  function add(draftId: string, below: readonly string[]) {
    if (ordered.has(draftId)) {
      return
    }
    const draft = drafts.get(draftId)
    if (!draft || below.includes(draftId)) {
      throw new Error('catalogue_draft_missing')
    }
    for (const reference of draft.prior ? [] : referencesOf(draft)) {
      if ('draftId' in reference) {
        add(reference.draftId, [...below, draftId])
      }
    }
    ordered.set(draftId, draft)
  }

  for (const draftId of [...parts.flatMap(partDraftIds), ...more]) {
    add(draftId, [])
  }
  return [...ordered.values()]
}

/** The PK a reference already has, or the create of this run that will give it one. */
export type CatalogueTarget = { pk: string } | { operationKey: string }

/** A draft an effect can name: a catalogue draft, or a new supplier, which alone has no `kind`. */
export type DraftBinding = Pick<CatalogueBinding, 'draftId' | 'prior'> & {
  kind?: CatalogueDraftKind
}

/** Every draft a plan's effects can name. */
export function planDrafts({
  catalogue = [],
  companies = [],
}: Pick<EffectsPlan, 'catalogue' | 'companies'>): DraftBinding[] {
  return [...catalogue, ...companies]
}

export function draftCreateKey({ draftId, kind }: Pick<DraftBinding, 'draftId' | 'kind'>) {
  return kind ? catalogueCreateKey({ draftId, kind }) : companyCreateKey(draftId)
}

export function catalogueTarget(
  drafts: readonly DraftBinding[],
  reference: CatalogueRef,
): CatalogueTarget {
  if ('pk' in reference) {
    return reference
  }
  const binding = drafts.find((item) => item.draftId === reference.draftId)
  if (!binding) {
    throw new Error('catalogue_draft_missing')
  }
  return binding.prior ? { pk: binding.prior.pk } : { operationKey: draftCreateKey(binding) }
}

/** The PK the create with this key gave its record, or null while it has none to use. */
export type CreatedPk = (operationKey: string) => string | null

export function referencePk(
  drafts: readonly DraftBinding[],
  reference: CatalogueRef,
  created: CreatedPk,
) {
  const target = catalogueTarget(drafts, reference)
  return 'pk' in target ? target.pk : created(target.operationKey)
}

/** Ends the name of an effect input that gives a record by the create that will make it. */
export const OPERATION_KEY_SUFFIX = '_operation_key'

/** An effect's input for one reference: `<field>` for a PK, `<field>_operation_key` for a create. */
export function referenceInput(field: string, target: CatalogueTarget): Record<string, string> {
  return 'pk' in target
    ? { [field]: target.pk }
    : { [`${field}${OPERATION_KEY_SUFFIX}`]: target.operationKey }
}

function createInput(catalogue: Catalogue, binding: CatalogueBinding): Record<string, string> {
  const input = (field: string, reference: CatalogueRef) =>
    referenceInput(field, catalogueTarget(catalogue, reference))

  switch (binding.kind) {
    case 'category': {
      const { name, parent } = binding.spec
      return { name, ...(parent ? input('parent', parent) : { parent: '' }) }
    }
    case 'parameter_template': {
      const { name, units, choices, checkbox } = binding.spec
      return {
        name,
        units: units ?? '',
        checkbox: String(checkbox),
        // The choices themselves can pass an effect input's limit; the binding holds them.
        choice_count: String(choices.length),
        choices_sha256: sha256(canonical(choices)).toString('hex'),
      }
    }
    case 'category_parameter':
      return {
        ...input('category', binding.spec.category),
        ...input('template', binding.spec.template),
      }
    case 'manufacturer':
      return { name: binding.spec.name, is_manufacturer: 'true', is_supplier: 'false' }
  }
}

function createKeys(targets: readonly CatalogueTarget[]) {
  const keys = targets.flatMap((target) => ('operationKey' in target ? target.operationKey : []))
  return [...new Set(keys)]
}

/** The creates of the drafts no earlier run made, in the plan's order. */
export function catalogueCreates(catalogue: Catalogue): EffectOperation[] {
  return catalogue
    .filter((binding) => !binding.prior)
    .map((binding) => ({
      operationKey: catalogueCreateKey(binding),
      partSubjectId: binding.draftId,
      kind: CATALOGUE_CREATES[binding.kind],
      dependencies: createKeys(
        referencesOf(binding).map((reference) => catalogueTarget(catalogue, reference)),
      ),
      input: createInput(catalogue, binding),
    }))
}

/**
 * What InvenTree keeps unique about each record, by the PKs its references resolve to: a category's
 * parent and name, a template's name in any case, a link's pair, and a company's name (created with
 * no email). Two of the plan's drafts with one key would be the same record.
 */
export function catalogueRecordKey(catalogue: Catalogue, record: CatalogueRecord) {
  const target = (reference: CatalogueRef) => canonical(catalogueTarget(catalogue, reference))

  switch (record.kind) {
    case 'category': {
      const { name, parent } = record.spec
      return canonical(['category', parent ? target(parent) : 'top', name])
    }
    case 'parameter_template':
      return canonical(['template', record.spec.name.toUpperCase()])
    case 'category_parameter':
      return canonical(['link', target(record.spec.category), target(record.spec.template)])
    case 'manufacturer':
      return companyRecordKey(record.spec.name)
  }
}

export function companyRecordKey(name: string) {
  return canonical(['company', name])
}

/** The creates of this run a new Part waits for: every record its spec names and the run makes. */
export function partCatalogueKeys(
  part: PartBinding,
  catalogue: Catalogue,
  companies: readonly CompanyBinding[],
) {
  const supplier = partSupplierDraftId(part)
  return createKeys([
    ...partDraftIds(part).map((draftId) => catalogueTarget(catalogue, { draftId })),
    ...(supplier === null ? [] : [catalogueTarget(companies, { draftId: supplier })]),
  ])
}

/**
 * The spec with each draft replaced by the record it became, or null while one has no PK. The
 * draft's identity stands in for the observation, so each reference keeps one of its own.
 */
export function resolvedPartSpec(
  spec: CapturePartSpecDto,
  contextId: string,
  pkOf: (draftId: string) => string | null,
): InventoryPartSpecDto | null {
  let unresolved = false

  const mapped = <M extends string>(
    model: M,
    reference: { draft_id: string } | { model: M; pk: string },
  ) => {
    if (!('draft_id' in reference)) {
      return reference
    }
    const made = pkOf(reference.draft_id)
    unresolved ||= made === null
    return {
      observation_id: reference.draft_id,
      target_context_id: contextId,
      model,
      pk: made ?? '',
    }
  }

  const resolved = {
    ...spec,
    category: mapped('category', spec.category),
    parameters: spec.parameters.map((item) => ({
      ...item,
      template: mapped('parameter_template', item.template),
      category_mapping: mapped('category_parameter', item.category_mapping),
    })),
    manufacturer: spec.manufacturer && {
      ...spec.manufacturer,
      company: mapped('company', spec.manufacturer.company),
    },
    supplier: spec.supplier && {
      ...spec.supplier,
      company: mapped('company', spec.supplier.company),
    },
  } as InventoryPartSpecDto
  return unresolved ? null : resolved
}
