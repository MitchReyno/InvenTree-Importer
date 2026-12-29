import { canonical } from '@invimport/contracts/json'
import { saidNotMade, type ClaimChain } from '#/execution/claims.service.ts'
import type { PartClaimRow, RecordClaimRow } from '#/execution/claims.repository.ts'
import type { CatalogueRecord } from './catalogue-plan.ts'
import {
  isEffectsPlan,
  type CompanyBinding,
  type EffectsPlan,
  type LocationBinding,
  type PartBinding,
} from './effects-plan.ts'
import type { OrderSpec } from './purchase-order-plan.ts'

/** A new Part or record, by the parts of it InvenTree keeps unique. */
export type NamedRecord =
  | { kind: 'part'; spec: Pick<PartBinding['spec'], 'name'> }
  | { kind: 'location'; spec: Pick<LocationBinding['spec'], 'name' | 'parent'> }
  | { kind: 'company'; spec: Pick<CompanyBinding['spec'], 'name'> }
  | { kind: 'purchase_order'; spec: OrderSpec }
  | CatalogueRecord

/**
 * What InvenTree 1.5.0 refuses a second one of: a Part by name, since the app sends no IPN or
 * revision (`part/models.py:1055`); a location or category by name under one parent; a category's
 * link by its pair; a template or company by name. Compared exactly, so any change counts as one.
 * An order is found again by its tag, whatever it holds, so nothing about one counts as a change.
 */
function claimedName(record: NamedRecord) {
  switch (record.kind) {
    case 'location':
    case 'category':
      return canonical([record.spec.name, record.spec.parent])
    case 'category_parameter':
      return canonical([record.spec.category, record.spec.template])
    case 'part':
    case 'company':
    case 'parameter_template':
    case 'manufacturer':
      return record.spec.name
    case 'purchase_order':
      return ''
  }
}

function plannedRecord(plan: EffectsPlan, id: string): NamedRecord | undefined {
  const part = plan.parts.find((item) => item.subjectId === id)
  const location = plan.locations?.find((item) => item.draftId === id)
  const company = plan.companies?.find((item) => item.draftId === id)
  const order = plan.purchaseOrder?.draftId === id ? plan.purchaseOrder : undefined
  return (
    (part && { kind: 'part', spec: part.spec }) ??
    (location && { kind: 'location', spec: location.spec }) ??
    (company && { kind: 'company', spec: company.spec }) ??
    (order && { kind: 'purchase_order', spec: order.spec }) ??
    plan.catalogue?.find((item) => item.draftId === id)
  )
}

/**
 * Whether a Part or draft now differs, in what InvenTree keeps unique, from what a round sent that
 * the operator said made nothing. If that answer was wrong, only the same name stops a second one.
 */
export function claimNameChanged(
  chain: ClaimChain<PartClaimRow> | ClaimChain<RecordClaimRow> | null,
  id: string,
  record: NamedRecord,
) {
  const rounds = chain ? saidNotMade<PartClaimRow | RecordClaimRow>(chain) : []
  return rounds.some(({ plan }) => {
    const sent = isEffectsPlan(plan) ? plannedRecord(plan, id) : undefined
    return !sent || claimedName(sent) !== claimedName(record)
  })
}
