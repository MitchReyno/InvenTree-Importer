import { canonical } from '@invimport/contracts/json'
import { id, pk } from '#/execution/plan.ts'
import { validCompanyPartNumber } from '#/inventory/company-part-number.ts'
import { populatedValue, validChangedValue } from '#/inventory/parameter-values.ts'
import {
  catalogueTarget,
  referenceInput,
  type CatalogueBinding,
  type CatalogueRef,
  type CatalogueTarget,
} from './catalogue-plan.ts'
import { logicalEffectKey, planRecord } from './effects-keys.ts'
import type { CompanyBinding, EffectOperation } from './effects-plan.ts'

/**
 * `/5`'s changes to an existing Part: a new value for a parameter that has one, and a manufacturer
 * or supplier part. Each holds the state Review showed. The executor reads it again just before
 * the write and records a conflict, sending nothing, when it is no longer so.
 */
export interface ParameterChange {
  kind: 'parameter_change'
  partSubjectId: string
  part: string
  template: string
  value: string
  /** The parameter row, holding exactly the value InvenTree returned. */
  expected: { row: string; data: string }
}

export interface ManufacturerPartAddition {
  kind: 'add_manufacturer_part'
  partSubjectId: string
  part: string
  /** An existing manufacturer, or one of the plan's drafts. */
  company: CatalogueRef
  mpn: string
  /** The Part has no manufacturer part of this company, whatever its number. */
  expected: { row: null }
}

export interface SupplierPartAddition {
  kind: 'add_supplier_part'
  partSubjectId: string
  part: string
  /** An existing supplier's PK, or one of the plan's new suppliers. */
  supplier: string | { draftId: string }
  sku: string
  /** The Part's manufacturer part it is of: one InvenTree has, or the one this plan adds. */
  manufacturerPart: CatalogueTarget | null
  /** The Part has no supplier part of this company, whatever its number. */
  expected: { row: null }
}

export type CompanyPartAddition = ManufacturerPartAddition | SupplierPartAddition
export type ExistingPartChange = ParameterChange | CompanyPartAddition
export type ExistingPartChangeKind = ExistingPartChange['kind']

const COMPANY_PART_KINDS = ['add_manufacturer_part', 'add_supplier_part'] as const
export type CompanyPartKind = (typeof COMPANY_PART_KINDS)[number]

export function isCompanyPartKind(kind: string): kind is CompanyPartKind {
  return (COMPANY_PART_KINDS as readonly string[]).includes(kind)
}

/** The supplier a supplier part names, as every other reference of the plan is held. */
export function supplierRef({ supplier }: Pick<SupplierPartAddition, 'supplier'>): CatalogueRef {
  return typeof supplier === 'string' ? { pk: supplier } : supplier
}

const refId = (reference: CatalogueRef) => ('pk' in reference ? reference.pk : reference.draftId)

/** No plan holds more: each is an effect, and a plan takes at most 300. */
const MAX_EXISTING_PART_CHANGES = 300

export function existingPartChangeKey(change: ExistingPartChange) {
  const { partSubjectId, part, kind } = change
  let field: string
  switch (change.kind) {
    case 'parameter_change':
      field = change.template
      break
    case 'add_manufacturer_part':
      field = refId(change.company)
      break
    case 'add_supplier_part':
      field = refId(supplierRef(change))
      break
  }
  return logicalEffectKey(partSubjectId, kind, `${part}:${field}`)
}

/** The manufacturers' drafts the additions name, which the plan's catalogue must hold. */
export function changeDraftIds(changes: readonly ExistingPartChange[]) {
  return changes.flatMap((change) =>
    change.kind === 'add_manufacturer_part' && 'draftId' in change.company
      ? [change.company.draftId]
      : [],
  )
}

/** The new suppliers the additions name, which the plan's companies must hold. */
export function changeSupplierDraftIds(changes: readonly ExistingPartChange[]) {
  return changes.flatMap((change) =>
    change.kind === 'add_supplier_part' && typeof change.supplier !== 'string'
      ? [change.supplier.draftId]
      : [],
  )
}

function dependencies(...targets: (CatalogueTarget | null)[]) {
  return targets.flatMap((target) =>
    target && 'operationKey' in target ? [target.operationKey] : [],
  )
}

/** Changes follow the gaps fills, and precede every stock line. */
export function existingPartEffects(
  changes: readonly ExistingPartChange[],
  catalogue: readonly CatalogueBinding[],
  companies: readonly CompanyBinding[] = [],
): EffectOperation[] {
  return changes.map((change) => {
    const { kind, part, partSubjectId } = change
    const effect = { operationKey: existingPartChangeKey(change), partSubjectId, kind }
    if (change.kind === 'parameter_change') {
      const { template, value, expected } = change
      const input = {
        part,
        template,
        parameter: expected.row,
        data: value,
        expected: expected.data,
      }
      return { ...effect, dependencies: [], input }
    }
    if (change.kind === 'add_manufacturer_part') {
      const company = catalogueTarget(catalogue, change.company)
      const input = { part, ...referenceInput('manufacturer', company), MPN: change.mpn }
      return { ...effect, dependencies: dependencies(company), input }
    }
    const { manufacturerPart, sku } = change
    const supplier = catalogueTarget(companies, supplierRef(change))
    const input = {
      part,
      ...referenceInput('supplier', supplier),
      SKU: sku,
      ...(manufacturerPart ? referenceInput('manufacturer_part', manufacturerPart) : {}),
    }
    return { ...effect, dependencies: dependencies(supplier, manufacturerPart), input }
  })
}

function invalid(): never {
  throw new Error('invalid_existing_part_change')
}

function decodeTarget(value: unknown): CatalogueTarget {
  if (value && typeof value === 'object' && 'pk' in value) {
    pk(planRecord(value, ['pk']).pk)
  } else {
    id(planRecord(value, ['operationKey']).operationKey)
  }
  return value as CatalogueTarget
}

const FIELDS = {
  parameter_change: ['template', 'value'],
  add_manufacturer_part: ['company', 'mpn'],
  add_supplier_part: ['supplier', 'sku', 'manufacturerPart'],
} as const satisfies Record<ExistingPartChangeKind, readonly string[]>

function decodeChange(item: unknown): ExistingPartChange {
  const kind = (item as { kind?: unknown } | null)?.kind
  if (typeof kind !== 'string' || !Object.hasOwn(FIELDS, kind)) {
    invalid()
  }
  const value = planRecord(item, [
    'kind',
    'partSubjectId',
    'part',
    'expected',
    ...FIELDS[kind as ExistingPartChangeKind],
  ])
  id(value.partSubjectId)
  pk(value.part)
  if (kind === 'parameter_change') {
    pk(value.template)
    const expected = planRecord(value.expected, ['row', 'data'])
    pk(expected.row)
    const changes = validChangedValue(value.value) && value.value !== expected.data
    if (!changes || !populatedValue(expected.data)) {
      invalid()
    }
    return value as unknown as ParameterChange
  }
  if (canonical(value.expected) !== canonical({ row: null })) {
    invalid()
  }
  if (kind === 'add_manufacturer_part') {
    const company = value.company as object | null
    if (company && 'pk' in company) {
      pk(planRecord(company, ['pk']).pk)
    } else {
      id(planRecord(company, ['draftId']).draftId)
    }
    return validCompanyPartNumber(value.mpn) ? (value as unknown as ExistingPartChange) : invalid()
  }
  if (typeof value.supplier === 'string') {
    pk(value.supplier)
  } else {
    id(planRecord(value.supplier, ['draftId']).draftId)
  }
  if (value.manufacturerPart !== null) {
    decodeTarget(value.manufacturerPart)
  }
  return validCompanyPartNumber(value.sku) ? (value as unknown as ExistingPartChange) : invalid()
}

interface ChangeContext {
  operations: readonly { part: string | null }[]
  gapsFills: readonly { kind: string; part: string; template?: string }[]
  catalogue: readonly CatalogueBinding[]
  companies: readonly CompanyBinding[]
}

/** The one field a change writes; two of the plan's changes never share one. */
function changedField(
  change: ExistingPartChange,
  { catalogue, companies }: Pick<ChangeContext, 'catalogue' | 'companies'>,
) {
  switch (change.kind) {
    case 'parameter_change':
      return `${change.part}:parameter:${change.template}`
    case 'add_manufacturer_part':
      return `${change.part}:manufacturer:${canonical(catalogueTarget(catalogue, change.company))}`
    case 'add_supplier_part':
      return `${change.part}:supplier:${canonical(catalogueTarget(companies, supplierRef(change)))}`
  }
}

/** The shape alone, so the plan's catalogue can be checked against the drafts these name. */
export function decodeExistingPartChanges(value: unknown): ExistingPartChange[] {
  if (!Array.isArray(value) || value.length > MAX_EXISTING_PART_CHANGES) {
    throw new Error('invalid_effects_scope')
  }
  return value.map(decodeChange)
}

/**
 * Refuses a change to a Part no stock line uses, a field two of the plan's writes share, and a
 * supplier part of a manufacturer part the plan doesn't add to the same Part before it.
 */
export function checkExistingPartChanges(
  changes: readonly ExistingPartChange[],
  { operations, gapsFills, catalogue, companies }: ChangeContext,
) {
  const fields = new Set(
    gapsFills
      .filter((fill) => fill.kind === 'parameter')
      .map((fill) => `${fill.part}:parameter:${fill.template}`),
  )
  const added = new Map<string, string>()
  for (const change of changes) {
    if (!operations.some((operation) => operation.part === change.part)) {
      throw new Error('unselected_existing_part_change')
    }
    const field = changedField(change, { catalogue, companies })
    if (fields.has(field)) {
      throw new Error('duplicate_existing_part_change')
    }
    fields.add(field)
    if (change.kind === 'add_manufacturer_part') {
      const { company } = change
      const draft =
        'draftId' in company && catalogue.find((item) => item.draftId === company.draftId)
      if (draft && draft.kind !== 'manufacturer') {
        throw new Error('catalogue_reference_invalid')
      }
      added.set(existingPartChangeKey(change), change.part)
    }
    if (change.kind === 'add_supplier_part') {
      const [key] = dependencies(change.manufacturerPart)
      if (key !== undefined && added.get(key) !== change.part) {
        throw new Error('manufacturer_part_output_missing')
      }
    }
  }
}
