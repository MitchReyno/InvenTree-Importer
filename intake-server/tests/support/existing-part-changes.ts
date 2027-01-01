import {
  orderedCatalogue,
  type CatalogueBinding,
  type CatalogueRecord,
} from '#/execution/effects/catalogue-plan.ts'
import {
  changeDraftIds,
  existingPartChangeKey,
  type ExistingPartChange,
  type ManufacturerPartAddition,
  type ParameterChange,
  type SupplierPartAddition,
} from '#/execution/effects/existing-part-changes.ts'
import type { RecordPrior } from '#/execution/effects/effects-plan.ts'
import {
  buildRealServerPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { DRAFTS, draftBindings } from './catalogue-plan.ts'
import { EXISTING_PART, id, SCOPE, SOURCE } from './effects-run-plan.ts'

/** The Part's own subject, whose stock line every change below needs. */
const TARGET = { partSubjectId: id(405), part: EXISTING_PART } as const

export function parameterChange(fields: Partial<ParameterChange> = {}): ParameterChange {
  return {
    ...TARGET,
    kind: 'parameter_change',
    template: '201',
    value: '4.7 kΩ',
    expected: { row: '5501', data: '10 kΩ' },
    ...fields,
  }
}

export function manufacturerPartAddition(
  fields: Partial<ManufacturerPartAddition> = {},
): ManufacturerPartAddition {
  return {
    ...TARGET,
    kind: 'add_manufacturer_part',
    company: { pk: '71' },
    mpn: 'MPN-1',
    expected: { row: null },
    ...fields,
  }
}

export function supplierPartAddition(
  fields: Partial<SupplierPartAddition> = {},
): SupplierPartAddition {
  return {
    ...TARGET,
    kind: 'add_supplier_part',
    supplier: '72',
    sku: 'SKU-1',
    manufacturerPart: null,
    expected: { row: null },
    ...fields,
  }
}

/** A supplier part of the manufacturer part `addition` adds. */
export function suppliedBy(
  addition: ManufacturerPartAddition,
  fields: Partial<SupplierPartAddition> = {},
) {
  const { partSubjectId, part } = addition
  const manufacturerPart = { operationKey: existingPartChangeKey(addition) }
  return supplierPartAddition({ partSubjectId, part, manufacturerPart, ...fields })
}

/** The drafts `changes` name, from `DRAFTS`; `priors` gives those an earlier run made. */
export function changesCatalogue(
  changes: readonly ExistingPartChange[],
  priors: { acme?: RecordPrior } = {},
): CatalogueBinding[] {
  return orderedCatalogue<CatalogueBinding & CatalogueRecord>(
    [],
    draftBindings({ priors }),
    changeDraftIds(changes),
  )
}

/** Every kind of change: a new value, and both company parts, the manufacturer a draft. */
export function everyChange(): ExistingPartChange[] {
  const maker = manufacturerPartAddition({ company: { draftId: DRAFTS.acme.draftId } })
  return [parameterChange(), maker, suppliedBy(maker)]
}

/**
 * What builds a `/5` plan of `changes` to a Part already in InvenTree, and one stock line on it.
 */
export function changesPlanInput(
  changes: readonly ExistingPartChange[] = everyChange(),
  fields: Partial<StageEffectsPlanInput> & { priors?: { acme?: RecordPrior } } = {},
): StageEffectsPlanInput {
  const { priors, ...rest } = fields
  return {
    ...SCOPE,
    parts: [],
    partAttachments: [],
    locations: [],
    companies: [],
    catalogue: changesCatalogue(changes, priors),
    operations: [
      {
        operationKey: id(103),
        contributionKey: id(203),
        part: EXISTING_PART,
        partOperationKey: null,
        location: null,
        locationOperationKey: null,
        quantity: '2.5',
        barcode: contributionBarcode(SOURCE, id(203)),
      },
    ],
    evidence: [],
    attachments: [],
    partImages: [],
    gapsFills: [],
    existingPartChanges: [...changes],
    ...rest,
  }
}

export function changesPlan(...input: Parameters<typeof changesPlanInput>) {
  return buildRealServerPlan(changesPlanInput(...input), 'owned-fake-effects/5')
}
